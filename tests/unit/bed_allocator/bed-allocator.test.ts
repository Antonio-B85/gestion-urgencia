import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryAuditLogger } from '../../../src/audit/index.js';
import {
  type AsignacionRemota,
  BedAllocator,
  BedClientError,
  type BedClientErrorKind,
  type ClienteCamas,
  type MetricasIntento,
} from '../../../src/bed_allocator/index.js';
import { BoxManager } from '../../../src/box_manager/index.js';
import { loadBoxesConfig, ManualClock, type Paciente } from '../../../src/domain/index.js';
import { loadQueuePolicy, QueueEngine } from '../../../src/queue_engine/index.js';
import { HybridStateRepository, StateSnapshotSchema } from '../../../src/storage/index.js';
import { fecha, pacienteEnAtencion, pacienteTriado } from '../../helpers/pacientes.js';
import { createTempDir, INPUT_DIR, removeDir } from '../../helpers/paths.js';

const METRICAS_OK: MetricasIntento = {
  intentos: 1,
  reintentos: 0,
  timeouts: 0,
  fallos_503: 0,
  errores_red: 0,
};
const METRICAS_CAIDA: MetricasIntento = {
  intentos: 3,
  reintentos: 2,
  timeouts: 1,
  fallos_503: 2,
  errores_red: 0,
};

type Respuesta = { box: string } | { kind: BedClientErrorKind; codigo?: string; status?: number };

/** Cliente de camas falso: responde según un guion y registra el orden de llamadas. */
class ClienteFalso implements ClienteCamas {
  readonly llamadas: { paciente_id: string; clave: string }[] = [];
  readonly #guion: Respuesta[];
  readonly #antes: (() => Promise<void>) | undefined;

  constructor(guion: Respuesta[], antes?: () => Promise<void>) {
    this.#guion = guion;
    this.#antes = antes;
  }

  async asignar(pacienteId: string, clave: string): Promise<AsignacionRemota> {
    this.llamadas.push({ paciente_id: pacienteId, clave });
    await this.#antes?.();
    const respuesta = this.#guion.shift() ?? { box: 'BOX-1' };
    if ('box' in respuesta) {
      return { box: respuesta.box, metricas: METRICAS_OK };
    }
    throw new BedClientError('falla simulada', {
      kind: respuesta.kind,
      metricas: respuesta.kind === 'HTTP_4XX' ? METRICAS_OK : METRICAS_CAIDA,
      ...(respuesta.codigo === undefined ? {} : { codigo: respuesta.codigo }),
      ...(respuesta.status === undefined ? {} : { status: respuesta.status }),
    });
  }
}

interface Sistema {
  readonly repo: HybridStateRepository;
  readonly audit: InMemoryAuditLogger;
  readonly cola: QueueEngine;
  readonly allocator: BedAllocator;
}

describe('BedAllocator', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('bed-allocator');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  async function crear(cliente: ClienteCamas, pacientes: Paciente[]): Promise<Sistema> {
    const clock = new ManualClock(fecha('2026-12-16T10:00'));
    const repo = new HybridStateRepository({ dataDir: dir, clock });
    const audit = new InMemoryAuditLogger(clock);
    const policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
    const config = await loadBoxesConfig({ inputDir: INPUT_DIR });
    const cola = new QueueEngine({ repo, audit, clock, policy, operatorId: 'test' });
    const boxes = new BoxManager({ repo, audit, clock, queue: cola, config, operatorId: 'test' });
    await boxes.sincronizarInventario();
    pacientes.forEach((paciente) => {
      repo.savePaciente(paciente);
    });
    const allocator = new BedAllocator({
      repo,
      audit,
      clock,
      cliente,
      boxes,
      cola,
      operatorId: 'test',
    });
    return { repo, audit, cola, allocator };
  }

  const triado = (id = 'PAC-1'): Paciente => pacienteTriado(id, 'C3', '2026-12-16T09:00');

  it('éxito: BOX_SOLICITADO → BOX_ASIGNADO y el box queda ocupado', async () => {
    const cliente = new ClienteFalso([{ box: 'BOX-3' }]);
    const s = await crear(cliente, [triado()]);
    const resultado = await s.allocator.solicitarBox('PAC-1');
    expect(resultado).toMatchObject({ resultado: 'asignado', box: 'BOX-3', event_id: 'ASG-PAC-1' });
    expect(cliente.llamadas).toEqual([{ paciente_id: 'PAC-1', clave: 'CAMA-PAC-1' }]);
    expect(s.repo.getPaciente('PAC-1')).toMatchObject({ estado: 'en_atencion', box: 'BOX-3' });
    expect(s.repo.getBox('BOX-3')).toMatchObject({ estado: 'ocupado', paciente_id: 'PAC-1' });
    const acciones = (await s.audit.query()).map((e) => e.action);
    expect(acciones).toEqual(['BOX_SOLICITADO', 'BOX_ASIGNADO']);
    expect(s.allocator.getMetricas()).toMatchObject({
      solicitudes: 1,
      intentos: 1,
      asignaciones: 1,
    });
  });

  it('persiste pendiente_de_box antes de invocar la red (CA4)', async () => {
    let estadoEnDisco: unknown;
    const ref: { repo?: HybridStateRepository } = {};
    const cliente = new ClienteFalso([{ box: 'BOX-1' }], async () => {
      const raw = await readFile(ref.repo?.filePath ?? '', 'utf8');
      const snapshot = StateSnapshotSchema.parse(JSON.parse(raw));
      estadoEnDisco = snapshot.pacientes.find((p) => p.paciente_id === 'PAC-1')?.estado;
    });
    const s = await crear(cliente, [triado()]);
    ref.repo = s.repo;
    await s.allocator.solicitarBox('PAC-1');
    expect(estadoEnDisco).toBe('pendiente_de_box');
  });

  it('contingencia R6: sigue pendiente_de_box en MAIN_QUEUE con alerta y métricas', async () => {
    const cliente = new ClienteFalso([{ kind: 'HTTP_503' }]);
    const s = await crear(cliente, [
      pacienteTriado('PAC-0', 'C2', '2026-12-16T09:55'),
      triado(),
      pacienteTriado('PAC-2', 'C4', '2026-12-16T08:00'),
    ]);
    const antes = s.cola.getCola().map((e) => e.paciente_id);
    const resultado = await s.allocator.solicitarBox('PAC-1');
    expect(resultado).toMatchObject({ resultado: 'contingencia', motivo: 'HTTP_503' });
    expect(s.repo.getPaciente('PAC-1')?.estado).toBe('pendiente_de_box');
    expect(s.cola.getCola().map((e) => e.paciente_id)).toEqual(antes);
    const [fallo] = await s.audit.query({ action: 'BOX_FALLIDO' });
    expect(fallo?.details).toMatchObject({ assigned: false, new_state: 'pendiente_de_box' });
    expect(fallo?.details.notes).toMatch(/^R6_CONTINGENCIA: .*3 intentos.*timeouts=1, 503=2/);
    expect(s.allocator.getMetricas()).toMatchObject({
      contingencias: 1,
      intentos: 3,
      reintentos: 2,
      timeouts: 1,
      fallos_503: 2,
    });
    const disco = StateSnapshotSchema.parse(JSON.parse(await readFile(s.repo.filePath, 'utf8')));
    expect(disco.pacientes.find((p) => p.paciente_id === 'PAC-1')?.estado).toBe('pendiente_de_box');
  });

  it('un 4xx revierte a en_espera sin alerta R6', async () => {
    const cliente = new ClienteFalso([{ kind: 'HTTP_4XX', codigo: 'SIN_BOX_LIBRE', status: 409 }]);
    const s = await crear(cliente, [triado()]);
    const resultado = await s.allocator.solicitarBox('PAC-1');
    expect(resultado).toMatchObject({ resultado: 'rechazado', reason: 'SIN_BOX_LIBRE' });
    expect(s.repo.getPaciente('PAC-1')?.estado).toBe('en_espera');
    expect(await s.audit.query({ action: 'BOX_FALLIDO' })).toEqual([]);
    expect(await s.audit.query({ action: 'BOX_RECHAZADO' })).toHaveLength(1);
  });

  it('box ocupado localmente por otro: gana camas, BOX_CONFLICTO y snapshot válido', async () => {
    const cliente = new ClienteFalso([{ box: 'BOX-3' }]);
    const ocupante = { ...pacienteEnAtencion('PAC-0', 'C2', '2026-12-16T09:00'), box: 'BOX-3' };
    const s = await crear(cliente, [ocupante, triado()]);
    s.repo.saveBox({
      box_id: 'BOX-3',
      estado: 'ocupado',
      paciente_id: 'PAC-0',
      ocupado_desde: '2026-12-16T09:00:00.000Z',
    });
    const resultado = await s.allocator.solicitarBox('PAC-1');
    expect(resultado.resultado).toBe('asignado');
    expect(s.repo.getBox('BOX-3')).toMatchObject({ paciente_id: 'PAC-1' });
    const [conflicto] = await s.audit.query({ action: 'BOX_CONFLICTO' });
    expect(conflicto?.details.notes).toMatch(/^BOX_OCUPADO: BOX-3 ocupado por PAC-0/);
    expect(StateSnapshotSchema.safeParse(s.repo.toSnapshot()).success).toBe(true);
  });

  it('box remoto fuera del inventario: rechazado y el paciente sigue pendiente', async () => {
    const cliente = new ClienteFalso([{ box: 'BOX-99' }]);
    const s = await crear(cliente, [triado()]);
    const resultado = await s.allocator.solicitarBox('PAC-1');
    expect(resultado).toMatchObject({ resultado: 'rechazado', reason: 'BOX_INEXISTENTE' });
    expect(s.repo.getPaciente('PAC-1')?.estado).toBe('pendiente_de_box');
  });

  it('paciente inexistente o en atención: rechazado sin llamar a la red', async () => {
    const cliente = new ClienteFalso([]);
    const s = await crear(cliente, [pacienteEnAtencion('PAC-9', 'C3', '2026-12-16T09:00')]);
    expect(await s.allocator.solicitarBox('PAC-X')).toMatchObject({
      resultado: 'rechazado',
      reason: 'PACIENTE_INEXISTENTE',
    });
    expect(await s.allocator.solicitarBox('PAC-9')).toMatchObject({
      resultado: 'rechazado',
      reason: 'ATENCION_DUPLICADA',
    });
    expect(cliente.llamadas).toEqual([]);
    await expect(s.allocator.solicitarBox('')).rejects.toThrow();
  });

  it('candado por paciente: dos solicitudes simultáneas, un solo envío efectivo', async () => {
    const cliente = new ClienteFalso([{ box: 'BOX-2' }, { box: 'BOX-5' }], async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const s = await crear(cliente, [triado()]);
    const [a, b] = await Promise.all([
      s.allocator.solicitarBox('PAC-1'),
      s.allocator.solicitarBox('PAC-1'),
    ]);
    expect(cliente.llamadas).toHaveLength(1);
    expect(a).toMatchObject({ resultado: 'asignado', box: 'BOX-2' });
    expect(b).toMatchObject({ resultado: 'rechazado', reason: 'ATENCION_DUPLICADA' });
    expect(s.repo.listBoxes().filter((box) => box.paciente_id === 'PAC-1')).toHaveLength(1);
  });

  it('reprocesarPendientes sigue el orden R3 de QueueEngine y se detiene ante contingencia', async () => {
    const pendientes = [
      pacienteTriado('PAC-A', 'C3', '2026-12-16T09:00', 'pendiente_de_box'),
      pacienteTriado('PAC-B', 'C2', '2026-12-16T09:50', 'pendiente_de_box'),
      pacienteTriado('PAC-C', 'C3', '2026-12-16T08:30', 'pendiente_de_box'),
      pacienteTriado('PAC-D', 'C4', '2026-12-16T09:00', 'pendiente_de_box'),
      pacienteTriado('PAC-E', 'C1', '2026-12-16T09:59'),
    ];
    const cliente = new ClienteFalso([{ box: 'BOX-1' }, { box: 'BOX-2' }, { kind: 'TIMEOUT' }]);
    const s = await crear(cliente, pendientes);
    const ordenR3 = (await s.cola.refrescarCola())
      .filter((e) => e.estado === 'pendiente_de_box')
      .map((e) => e.paciente_id);
    expect(ordenR3).toEqual(['PAC-B', 'PAC-C', 'PAC-A', 'PAC-D']);

    const resultados = await s.allocator.reprocesarPendientes();
    expect(cliente.llamadas.map((l) => l.paciente_id)).toEqual(['PAC-B', 'PAC-C', 'PAC-A']);
    expect(resultados.map((r) => r.resultado)).toEqual(['asignado', 'asignado', 'contingencia']);
    expect(cliente.llamadas.every((l) => l.clave === `CAMA-${l.paciente_id}`)).toBe(true);
    expect(s.repo.getPaciente('PAC-D')?.estado).toBe('pendiente_de_box');
    expect(s.repo.getPaciente('PAC-E')?.estado).toBe('en_espera');
  });
});
