import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileAuditLogger } from '../../src/audit/index.js';
import { BedAllocator, BedClient } from '../../src/bed_allocator/index.js';
import {
  crearSimuladorCamas,
  type EstadoResponse,
  EstadoResponseSchema,
  type PasoSimulado,
  type SimuladorCamas,
} from '../../src/bed_simulator/index.js';
import { BoxManager } from '../../src/box_manager/index.js';
import {
  loadBoxesConfig,
  loadSistemaCamasConfig,
  ManualClock,
  type SistemaCamasConfig,
} from '../../src/domain/index.js';
import { IngestionService } from '../../src/ingestion/index.js';
import { loadQueuePolicy, QueueEngine } from '../../src/queue_engine/index.js';
import { HybridStateRepository, StateSnapshotSchema } from '../../src/storage/index.js';
import { fecha } from '../helpers/pacientes.js';
import { createTempDir, INPUT_DIR, removeDir } from '../helpers/paths.js';

/** Con la semilla 1 la primera solicitud natural responde en 1 ms y sin falla. */
const SEED = 1;
const OK: PasoSimulado = { latenciaMs: 0, falla: false };
const N503: PasoSimulado = { latenciaMs: 0, falla: true };

interface Sistema {
  readonly clock: ManualClock;
  readonly repo: HybridStateRepository;
  readonly audit: FileAuditLogger;
  readonly ingesta: IngestionService;
  readonly cola: QueueEngine;
  readonly boxes: BoxManager;
  readonly camas: BedAllocator;
}

describe('ciclo bed allocator con simulador real (R5)', () => {
  let dir: string;
  let config: SistemaCamasConfig;
  let simulador: SimuladorCamas;
  let baseUrl: string;

  beforeEach(async () => {
    dir = await createTempDir('ciclo-camas');
    config = await loadSistemaCamasConfig({ inputDir: INPUT_DIR });
    simulador = crearSimuladorCamas({
      boxes: await loadBoxesConfig({ inputDir: INPUT_DIR }),
      config,
      seed: SEED,
      fastMode: true,
      clock: new ManualClock(fecha('2026-12-16T10:00')),
    });
    await simulador.app.listen({ host: '127.0.0.1', port: 0 });
    const address = simulador.app.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('El simulador no expone un puerto TCP');
    }
    baseUrl = `http://127.0.0.1:${String(address.port)}`;
  });

  afterEach(async () => {
    await simulador.close();
    await removeDir(dir);
  });

  async function crearSistema(ahora: string): Promise<Sistema> {
    const clock = new ManualClock(fecha(ahora));
    const repo = new HybridStateRepository({ dataDir: dir, clock });
    await repo.restore();
    const audit = new FileAuditLogger({ dataDir: dir, clock });
    const policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
    const boxesConfig = await loadBoxesConfig({ inputDir: INPUT_DIR });
    const cola = new QueueEngine({ repo, audit, clock, policy, operatorId: 'ciclo-camas' });
    const boxes = new BoxManager({
      repo,
      audit,
      clock,
      queue: cola,
      config: boxesConfig,
      operatorId: 'ciclo-camas',
    });
    await boxes.sincronizarInventario();
    const ingesta = new IngestionService({
      repo,
      audit,
      operatorId: 'ciclo-camas',
      escalador: cola,
      boxes,
    });
    const cliente = new BedClient({
      baseUrl,
      timeoutMs: config.conector.timeout_ms / config.simulador.factor_modo_rapido,
      reintentosMax: config.conector.reintentos_max,
    });
    const camas = new BedAllocator({
      repo,
      audit,
      clock,
      cliente,
      boxes,
      cola,
      operatorId: 'ciclo-camas',
    });
    return { clock, repo, audit, ingesta, cola, boxes, camas };
  }

  async function ingresar(
    s: Sistema,
    id: string,
    categoria: number,
    triage: string,
  ): Promise<void> {
    await s.ingesta.ingestarEvento({
      event_id: `LLE-${id}`,
      paciente_id: id,
      tipo: 'llegada',
      fecha_hora: triage,
    });
    await s.ingesta.ingestarEvento({
      event_id: `TRI-${id}`,
      paciente_id: id,
      tipo: 'triage',
      fecha_hora: triage,
      categoria,
    });
  }

  async function estadoRemoto(): Promise<EstadoResponse> {
    const res = await fetch(`${baseUrl}/estado`);
    return EstadoResponseSchema.parse(await res.json());
  }

  async function boxesDe(
    s: Sistema,
    pacienteId: string,
  ): Promise<{ local: number; remoto: number }> {
    const remoto = (await estadoRemoto()).asignaciones.filter((a) => a.paciente_id === pacienteId);
    const local = s.repo.listBoxes().filter((box) => box.paciente_id === pacienteId);
    return { local: local.length, remoto: remoto.length };
  }

  describe('flujo exitoso', () => {
    it('triage → solicitud → en_atencion con el box del sistema de camas', async () => {
      const s = await crearSistema('2026-12-16T10:00');
      await ingresar(s, 'PAC-201', 3, '2026-12-16T09:40');
      const resultado = await s.camas.solicitarBox('PAC-201');
      expect(resultado).toMatchObject({ resultado: 'asignado', box: 'BOX-1' });
      expect(s.repo.getPaciente('PAC-201')).toMatchObject({ estado: 'en_atencion', box: 'BOX-1' });
      expect(s.repo.getBox('BOX-1')).toMatchObject({ estado: 'ocupado', paciente_id: 'PAC-201' });
      expect((await estadoRemoto()).asignaciones).toEqual([
        expect.objectContaining({ paciente_id: 'PAC-201', box: 'BOX-1', clave: 'CAMA-PAC-201' }),
      ]);
      expect(s.cola.getCola()).toEqual([]);
    });
  });

  describe('CA5 — falla 2 veces y luego funciona', () => {
    it('dos HTTP 503 y éxito al tercer intento: un solo box, local y remoto', async () => {
      const s = await crearSistema('2026-12-16T10:00');
      await ingresar(s, 'PAC-1', 2, '2026-12-16T09:55');
      simulador.control.forzarSecuencia([N503, N503, OK]);
      const resultado = await s.camas.solicitarBox('PAC-1');
      expect(resultado).toMatchObject({
        resultado: 'asignado',
        metricas: { intentos: 3, reintentos: 2, fallos_503: 2, timeouts: 0 },
      });
      expect(await boxesDe(s, 'PAC-1')).toEqual({ local: 1, remoto: 1 });
      expect(s.camas.getMetricas()).toMatchObject({ asignaciones: 1, reintentos: 2 });
    });

    it('dos timeouts (> 3000 ms escalados) y éxito al tercero con la misma clave', async () => {
      const s = await crearSistema('2026-12-16T10:00');
      await ingresar(s, 'PAC-2', 3, '2026-12-16T09:30');
      const lento: PasoSimulado = { latenciaMs: config.conector.timeout_ms, falla: false };
      simulador.control.forzarSecuencia([lento, lento, OK]);
      const resultado = await s.camas.solicitarBox('PAC-2');
      expect(resultado).toMatchObject({
        resultado: 'asignado',
        metricas: { intentos: 3, reintentos: 2, timeouts: 2 },
      });
      const remoto = await estadoRemoto();
      expect(remoto.total_solicitudes).toBe(3);
      expect(remoto.asignaciones).toHaveLength(1);
      expect(await boxesDe(s, 'PAC-2')).toEqual({ local: 1, remoto: 1 });
      expect(s.camas.getMetricas()).toMatchObject({ timeouts: 2, reintentos: 2 });
    });
  });

  describe('CA6 / R6 — sistema de camas no responde tras agotar reintentos', () => {
    it('queda pendiente_de_box en su posición, alerta R6 y reproceso sin duplicados', async () => {
      const s = await crearSistema('2026-12-16T10:00');
      await ingresar(s, 'PAC-A', 2, '2026-12-16T09:55');
      await ingresar(s, 'PAC-B', 3, '2026-12-16T09:00');
      await ingresar(s, 'PAC-C', 4, '2026-12-16T08:30');
      const antes = s.cola.getCola().map((e) => e.paciente_id);

      simulador.control.forzarCaida(true);
      const caida = await s.camas.solicitarBox('PAC-B');
      expect(caida).toMatchObject({
        resultado: 'contingencia',
        motivo: 'HTTP_503',
        metricas: { intentos: 3, reintentos: 2, fallos_503: 3 },
      });
      expect(s.repo.getPaciente('PAC-B')?.estado).toBe('pendiente_de_box');
      const cola = s.cola.getCola();
      expect(cola.map((e) => e.paciente_id)).toEqual(antes);
      expect(cola.find((e) => e.paciente_id === 'PAC-B')).toMatchObject({
        posicion: 2,
        estado: 'pendiente_de_box',
      });

      const alertas = await s.audit.query({ action: 'BOX_FALLIDO', notes: 'R6_CONTINGENCIA' });
      expect(alertas).toHaveLength(1);
      expect(alertas[0]?.details.notes).toContain('PAC-B');
      expect(s.camas.getMetricas()).toMatchObject({ contingencias: 1, intentos: 3, reintentos: 2 });
      expect((await estadoRemoto()).asignaciones).toEqual([]);

      simulador.control.restablecer();
      simulador.control.forzarSecuencia([OK]);
      const reproceso = await s.camas.reprocesarPendientes();
      expect(reproceso).toEqual([
        expect.objectContaining({ resultado: 'asignado', paciente_id: 'PAC-B' }),
      ]);
      expect(await boxesDe(s, 'PAC-B')).toEqual({ local: 1, remoto: 1 });
      expect(s.cola.getCola().map((e) => e.paciente_id)).toEqual(['PAC-A', 'PAC-C']);
    });
  });

  describe('restauración desde Snapshot v2', () => {
    it('un pendiente_de_box sobrevive al reinicio y se asigna con la misma clave', async () => {
      const s1 = await crearSistema('2026-12-16T10:00');
      await ingresar(s1, 'PAC-9', 3, '2026-12-16T09:45');
      simulador.control.forzarCaida(true);
      expect((await s1.camas.solicitarBox('PAC-9')).resultado).toBe('contingencia');

      const s2 = await crearSistema('2026-12-16T10:10');
      expect(s2.repo.getPaciente('PAC-9')?.estado).toBe('pendiente_de_box');
      expect(s2.cola.getCola().map((e) => e.estado)).toEqual(['pendiente_de_box']);

      simulador.control.restablecer();
      simulador.control.forzarSecuencia([N503, OK]);
      const [resultado] = await s2.camas.reprocesarPendientes();
      expect(resultado).toMatchObject({ resultado: 'asignado', paciente_id: 'PAC-9' });
      expect((await estadoRemoto()).asignaciones).toEqual([
        expect.objectContaining({ paciente_id: 'PAC-9', clave: 'CAMA-PAC-9' }),
      ]);

      const s3 = await crearSistema('2026-12-16T10:20');
      expect(s3.repo.getPaciente('PAC-9')).toMatchObject({ estado: 'en_atencion' });
      expect(await boxesDe(s3, 'PAC-9')).toEqual({ local: 1, remoto: 1 });
      const disco: unknown = JSON.parse(await readFile(s3.repo.filePath, 'utf8'));
      expect(StateSnapshotSchema.safeParse(disco).success).toBe(true);
    });
  });
});
