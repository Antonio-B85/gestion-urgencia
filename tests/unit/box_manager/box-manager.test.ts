import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryAuditLogger } from '../../../src/audit/index.js';
import { BoxManager, type BoxCommandOutcome } from '../../../src/box_manager/index.js';
import {
  type BoxesConfig,
  DomainValidationError,
  type EventoClinico,
  ManualClock,
  type Paciente,
} from '../../../src/domain/index.js';
import { loadQueuePolicy, QueueEngine } from '../../../src/queue_engine/index.js';
import { HybridStateRepository } from '../../../src/storage/index.js';
import {
  fecha,
  pacienteEnAtencion,
  pacienteSinTriage,
  pacienteTriado,
} from '../../helpers/pacientes.js';
import { createTempDir, INPUT_DIR, removeDir } from '../../helpers/paths.js';

const CONFIG: BoxesConfig = { boxes: [{ box_id: 'BOX-1' }, { box_id: 'BOX-2' }] };

interface Sistema {
  readonly clock: ManualClock;
  readonly repo: HybridStateRepository;
  readonly audit: InMemoryAuditLogger;
  readonly boxes: BoxManager;
}

async function crearSistema(dir: string, ahora: string): Promise<Sistema> {
  const clock = new ManualClock(fecha(ahora));
  const repo = new HybridStateRepository({ dataDir: dir, clock });
  await repo.restore();
  const audit = new InMemoryAuditLogger(clock);
  const policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
  const queue = new QueueEngine({ repo, audit, clock, policy, operatorId: 'test' });
  const boxes = new BoxManager({ repo, audit, clock, queue, config: CONFIG, operatorId: 'test' });
  await boxes.sincronizarInventario();
  return { clock, repo, audit, boxes };
}

function expectRechazo(outcome: BoxCommandOutcome, reason: string): void {
  expect(outcome.resultado).toBe('rechazado');
  if (outcome.resultado === 'rechazado') {
    expect(outcome.reason).toBe(reason);
  }
}

const inicio = (pacienteId: string, box: string, eventId: string): EventoClinico => ({
  event_id: eventId,
  paciente_id: pacienteId,
  tipo: 'inicio_atencion',
  fecha_hora: '2026-12-16T08:00',
  box,
});

const enAtencionEn = (id: string, box: string): Paciente => ({
  ...pacienteEnAtencion(id, 'C3', '2026-12-16T08:00'),
  box,
});

describe('BoxManager', () => {
  let dir: string;
  let s: Sistema;

  beforeEach(async () => {
    dir = await createTempDir('boxes');
    s = await crearSistema(dir, '2026-12-16T08:05');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  describe('inventario', () => {
    it('crea los boxes del archivo como libres, en orden', () => {
      expect(s.boxes.listarBoxes()).toEqual([
        { box_id: 'BOX-1', estado: 'libre' },
        { box_id: 'BOX-2', estado: 'libre' },
      ]);
    });

    it('descarta libres fuera del inventario y falla si hay un ocupado fuera', async () => {
      s.repo.saveBox({ box_id: 'BOX-9', estado: 'libre' });
      expect(await s.boxes.sincronizarInventario()).toEqual({ creados: [], eliminados: ['BOX-9'] });

      s.repo.savePaciente(enAtencionEn('PAC-1', 'BOX-9'));
      s.repo.saveBox({
        box_id: 'BOX-9',
        estado: 'ocupado',
        paciente_id: 'PAC-1',
        ocupado_desde: '2026-12-16T08:00:00.000Z',
      });
      await expect(s.boxes.sincronizarInventario()).rejects.toBeInstanceOf(DomainValidationError);
    });
  });

  describe('despacho R3 desde MAIN_QUEUE', () => {
    it('entra la categoría más urgente y luego el triage más antiguo', async () => {
      s.repo.savePaciente(pacienteTriado('PAC-C3', 'C3', '2026-12-16T07:50'));
      s.repo.savePaciente(pacienteTriado('PAC-C2-NUEVO', 'C2', '2026-12-16T08:01'));
      s.repo.savePaciente(pacienteTriado('PAC-C2-ANTIGUO', 'C2', '2026-12-16T08:00'));

      expect(await s.boxes.despacharSiguiente()).toEqual({
        resultado: 'asignado',
        event_id: 'ASG-PAC-C2-ANTIGUO',
        box_id: 'BOX-1',
        paciente_id: 'PAC-C2-ANTIGUO',
      });
      expect(s.repo.getBox('BOX-1')).toEqual({
        box_id: 'BOX-1',
        estado: 'ocupado',
        paciente_id: 'PAC-C2-ANTIGUO',
        ocupado_desde: '2026-12-16T08:05:00.000Z',
      });
      expect(s.repo.getPaciente('PAC-C2-ANTIGUO')).toMatchObject({
        estado: 'en_atencion',
        box: 'BOX-1',
      });

      const segundo = await s.boxes.despacharSiguiente();
      expect(segundo).toMatchObject({ box_id: 'BOX-2', paciente_id: 'PAC-C2-NUEVO' });

      const auditados = await s.audit.query({ action: 'BOX_ASIGNADO' });
      expect(auditados.map((e) => e.details)).toEqual([
        expect.objectContaining({ box: 'BOX-1', assigned: true, new_state: 'en_atencion' }),
        expect.objectContaining({ box: 'BOX-2', assigned: true, new_state: 'en_atencion' }),
      ]);
    });

    it('un paciente escalado (CA2) pasa primero', async () => {
      s.repo.savePaciente(pacienteTriado('PAC-C2', 'C2', '2026-12-16T07:55'));
      s.repo.savePaciente(pacienteTriado('PAC-C3', 'C3', '2026-12-16T06:00'));

      const outcome = await s.boxes.despacharSiguiente();
      expect(outcome).toMatchObject({ resultado: 'asignado', paciente_id: 'PAC-C3' });
      expect(await s.audit.query({ action: 'ESCALAMIENTO' })).toHaveLength(1);
    });

    it('omite pacientes en pendiente_de_box (flujo R5)', async () => {
      s.repo.savePaciente(pacienteTriado('PAC-R5', 'C1', '2026-12-16T07:00', 'pendiente_de_box'));
      s.repo.savePaciente(pacienteTriado('PAC-C4', 'C4', '2026-12-16T08:00'));
      expect(await s.boxes.despacharSiguiente()).toMatchObject({ paciente_id: 'PAC-C4' });
    });

    it('cola vacía y sin box libre: no muta estado y audita', async () => {
      expectRechazo(await s.boxes.despacharSiguiente(), 'COLA_VACIA');

      s.repo.savePaciente(pacienteTriado('PAC-1', 'C3', '2026-12-16T08:00'));
      s.repo.savePaciente(pacienteTriado('PAC-2', 'C3', '2026-12-16T08:01'));
      s.repo.savePaciente(pacienteTriado('PAC-3', 'C3', '2026-12-16T08:02'));
      await s.boxes.despacharSiguiente();
      await s.boxes.despacharSiguiente();
      const antes = s.repo.toSnapshot();

      const outcome = await s.boxes.despacharSiguiente();
      expectRechazo(outcome, 'SIN_BOX_LIBRE');
      expect(s.repo.toSnapshot()).toEqual(antes);
      expect(await s.audit.query({ action: 'BOX_RECHAZADO' })).toHaveLength(2);
    });

    it('dos despachos simultáneos ocupan boxes distintos', async () => {
      s.repo.savePaciente(pacienteTriado('PAC-1', 'C3', '2026-12-16T08:00'));
      s.repo.savePaciente(pacienteTriado('PAC-2', 'C3', '2026-12-16T08:01'));

      const [a, b] = await Promise.all([
        s.boxes.despacharSiguiente(),
        s.boxes.despacharSiguiente(),
      ]);
      expect([a, b]).toEqual([
        expect.objectContaining({ box_id: 'BOX-1', paciente_id: 'PAC-1' }),
        expect.objectContaining({ box_id: 'BOX-2', paciente_id: 'PAC-2' }),
      ]);
    });
  });

  describe('comandos estrictos (CA4)', () => {
    beforeEach(() => {
      s.repo.savePaciente(pacienteTriado('PAC-1', 'C3', '2026-12-16T08:00'));
      s.repo.savePaciente(pacienteTriado('PAC-2', 'C3', '2026-12-16T08:01'));
    });

    it('asignación explícita a un box libre', async () => {
      const outcome = await s.boxes.asignarBox({ paciente_id: 'PAC-2', box_id: 'BOX-2' });
      expect(outcome).toEqual({
        resultado: 'asignado',
        event_id: 'ASG-PAC-2',
        box_id: 'BOX-2',
        paciente_id: 'PAC-2',
      });
    });

    it.each<[string, () => Paciente | undefined, { paciente_id: string; box_id: string }, string]>([
      [
        'box inexistente',
        () => undefined,
        { paciente_id: 'PAC-1', box_id: 'BOX-9' },
        'BOX_INEXISTENTE',
      ],
      [
        'paciente inexistente',
        () => undefined,
        { paciente_id: 'PAC-X', box_id: 'BOX-1' },
        'PACIENTE_NO_EN_COLA',
      ],
      [
        'paciente sin triage',
        () => pacienteSinTriage('PAC-S', '2026-12-16T08:00'),
        { paciente_id: 'PAC-S', box_id: 'BOX-1' },
        'SIN_TRIAGE',
      ],
      [
        'paciente ya en atención',
        () => enAtencionEn('PAC-A', 'BOX-7'),
        { paciente_id: 'PAC-A', box_id: 'BOX-1' },
        'ATENCION_DUPLICADA',
      ],
    ])('rechaza %s sin mutar estado', async (_caso, extra, input, reason) => {
      const paciente = extra();
      if (paciente !== undefined) s.repo.savePaciente(paciente);
      const antes = s.repo.toSnapshot();

      expectRechazo(await s.boxes.asignarBox(input), reason);
      expect(s.repo.toSnapshot()).toEqual(antes);
      const [entrada] = await s.audit.query({ action: 'BOX_RECHAZADO' });
      expect(entrada?.details.notes).toContain(reason);
      expect(entrada?.details.assigned).toBe(false);
    });

    it('rechaza asignar un box ocupado', async () => {
      await s.boxes.asignarBox({ paciente_id: 'PAC-1', box_id: 'BOX-1' });
      const antes = s.repo.toSnapshot();
      expectRechazo(
        await s.boxes.asignarBox({ paciente_id: 'PAC-2', box_id: 'BOX-1' }),
        'BOX_OCUPADO',
      );
      expect(s.repo.toSnapshot()).toEqual(antes);
    });

    it('liberación: ok por su ocupante; rechaza box libre, ajeno o inexistente', async () => {
      await s.boxes.asignarBox({ paciente_id: 'PAC-1', box_id: 'BOX-1' });
      const antes = s.repo.toSnapshot();

      expectRechazo(
        await s.boxes.liberarBox({ box_id: 'BOX-2', paciente_id: 'PAC-1' }),
        'BOX_YA_LIBRE',
      );
      expectRechazo(
        await s.boxes.liberarBox({ box_id: 'BOX-1', paciente_id: 'PAC-2' }),
        'BOX_DE_OTRO_PACIENTE',
      );
      expectRechazo(
        await s.boxes.liberarBox({ box_id: 'BOX-9', paciente_id: 'PAC-1' }),
        'BOX_INEXISTENTE',
      );
      expect(s.repo.toSnapshot()).toEqual(antes);
      expect(await s.audit.query({ action: 'BOX_RECHAZADO' })).toHaveLength(3);

      expect(await s.boxes.liberarBox({ box_id: 'BOX-1', paciente_id: 'PAC-1' })).toMatchObject({
        resultado: 'liberado',
      });
      expect(s.repo.getBox('BOX-1')).toEqual({ box_id: 'BOX-1', estado: 'libre' });
      expect(await s.audit.query({ action: 'BOX_LIBERADO' })).toHaveLength(1);
    });

    it('entrada inválida → DomainValidationError', async () => {
      await expect(s.boxes.asignarBox({ paciente_id: '' })).rejects.toBeInstanceOf(
        DomainValidationError,
      );
      await expect(
        s.boxes.liberarBox({ box_id: 'BOX-1', paciente_id: 'PAC-1', extra: true }),
      ).rejects.toBeInstanceOf(DomainValidationError);
    });
  });

  describe('hooks tolerantes de ingesta', () => {
    it('inicio_atencion en box libre ocupa; en box ocupado reasigna y audita conflicto', async () => {
      const p1 = enAtencionEn('PAC-1', 'BOX-1');
      const p2 = enAtencionEn('PAC-2', 'BOX-1');
      await s.boxes.onEventoAceptado(inicio('PAC-1', 'BOX-1', 'EV-1'), p1);
      expect(s.repo.getBox('BOX-1')?.paciente_id).toBe('PAC-1');

      await s.boxes.onEventoAceptado(inicio('PAC-2', 'BOX-1', 'EV-2'), p2);
      expect(s.repo.getBox('BOX-1')?.paciente_id).toBe('PAC-2');
      const [conflicto] = await s.audit.query({ action: 'BOX_CONFLICTO' });
      expect(conflicto).toMatchObject({ event_id: 'EV-2' });
      expect(conflicto?.details.notes).toContain('BOX_OCUPADO');
      expect(conflicto?.details.notes).toContain('PAC-1');
    });

    it('egreso libera solo si el paciente ocupa el box; el desplazado deja nota', async () => {
      const p1 = enAtencionEn('PAC-1', 'BOX-1');
      const p2 = enAtencionEn('PAC-2', 'BOX-1');
      await s.boxes.onEventoAceptado(inicio('PAC-1', 'BOX-1', 'EV-1'), p1);
      await s.boxes.onEventoAceptado(inicio('PAC-2', 'BOX-1', 'EV-2'), p2);

      const alta = (id: string, ev: string): EventoClinico => ({
        event_id: ev,
        paciente_id: id,
        tipo: 'alta',
        fecha_hora: '2026-12-16T09:00',
      });
      await s.boxes.onEventoAceptado(alta('PAC-1', 'EV-3'), { ...p1, estado: 'de_alta' });
      expect(s.repo.getBox('BOX-1')?.paciente_id).toBe('PAC-2');
      expect(
        await s.audit.query({ action: 'BOX_CONFLICTO', notes: 'EGRESO_SIN_BOX' }),
      ).toHaveLength(1);

      await s.boxes.onEventoAceptado(alta('PAC-2', 'EV-4'), { ...p2, estado: 'de_alta' });
      expect(s.repo.getBox('BOX-1')).toEqual({ box_id: 'BOX-1', estado: 'libre' });
      expect(await s.audit.query({ action: 'BOX_LIBERADO' })).toHaveLength(1);
    });

    it('box fuera del inventario: audita sin tocar el inventario', async () => {
      await s.boxes.onEventoAceptado(
        inicio('PAC-1', 'BOX-9', 'EV-1'),
        enAtencionEn('PAC-1', 'BOX-9'),
      );
      expect(s.repo.getBox('BOX-9')).toBeUndefined();
      expect(
        await s.audit.query({ action: 'BOX_CONFLICTO', notes: 'BOX_INEXISTENTE' }),
      ).toHaveLength(1);
    });
  });
});
