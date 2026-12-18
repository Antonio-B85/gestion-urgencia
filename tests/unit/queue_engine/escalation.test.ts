import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryAuditLogger } from '../../../src/audit/index.js';
import { type Categoria, ManualClock } from '../../../src/domain/index.js';
import { loadQueuePolicy, QueueEngine, type QueuePolicy } from '../../../src/queue_engine/index.js';
import { HybridStateRepository } from '../../../src/storage/index.js';
import { fecha, pacienteTriado } from '../../helpers/pacientes.js';
import { createTempDir, INPUT_DIR, removeDir } from '../../helpers/paths.js';

const TRIAGE = '2026-12-16T07:00';

describe('escalamiento automático único (CA2)', () => {
  let dir: string;
  let policy: QueuePolicy;
  let clock: ManualClock;
  let repo: HybridStateRepository;
  let audit: InMemoryAuditLogger;
  let engine: QueueEngine;

  beforeEach(async () => {
    dir = await createTempDir('escalamiento');
    policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
    clock = new ManualClock(fecha(TRIAGE));
    repo = new HybridStateRepository({ dataDir: dir, clock });
    audit = new InMemoryAuditLogger(clock);
    engine = new QueueEngine({ repo, audit, clock, policy, operatorId: 'test' });
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  const umbral = (categoria: Categoria): number =>
    policy.reglas.factor_umbral * policy.tiempos.objetivo[categoria];

  it('no escala en el límite exacto y sí un minuto después, un solo nivel', async () => {
    repo.savePaciente(pacienteTriado('P4', 'C4', TRIAGE));

    clock.advanceMinutes(umbral('C4'));
    expect(await engine.evaluarEscalamientos()).toEqual([]);

    clock.advanceMinutes(1);
    const aplicados = await engine.evaluarEscalamientos();
    expect(aplicados).toHaveLength(1);
    expect(repo.getPaciente('P4')?.escalamiento?.categoria_efectiva).toBe('C3');
    expect(engine.getCola()[0]).toMatchObject({
      paciente_id: 'P4',
      categoria_triage: 4,
      categoria_efectiva: 3,
      escalada: true,
      motivo: 'escalada de C4 a C3: espera 241 min > 2 x 120 min',
    });
  });

  it('registra el escalamiento en auditoría', async () => {
    repo.savePaciente(pacienteTriado('P5', 'C5', TRIAGE));
    clock.advanceMinutes(umbral('C5') + 5);
    await engine.evaluarEscalamientos();

    const entries = await audit.query({ action: 'ESCALAMIENTO' });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      event_id: 'ESC-P5',
      queue: 'MAIN_QUEUE',
      details: {
        new_state: 'en_espera',
        notes: 'escalada de C5 a C4: espera 485 min > 2 x 240 min',
      },
    });
  });

  it('bloquea un segundo escalamiento aunque siga pasando el tiempo', async () => {
    repo.savePaciente(pacienteTriado('P3', 'C3', TRIAGE));
    clock.advanceMinutes(umbral('C3') + 1);
    expect(await engine.evaluarEscalamientos()).toHaveLength(1);

    clock.advanceHours(24);
    expect(await engine.evaluarEscalamientos()).toEqual([]);
    expect(repo.getPaciente('P3')?.escalamiento?.categoria_efectiva).toBe('C2');
    expect(await audit.query({ action: 'ESCALAMIENTO' })).toHaveLength(1);
  });

  it('nunca escala C2 ni C1 (categoria_tope)', async () => {
    repo.savePaciente(pacienteTriado('P2', 'C2', TRIAGE));
    repo.savePaciente(pacienteTriado('P1', 'C1', TRIAGE));
    clock.advanceHours(12);
    expect(await engine.evaluarEscalamientos()).toEqual([]);
    expect(engine.getCola().map((e) => e.escalada)).toEqual([false, false]);
  });

  it('no escala pacientes fuera de la cola', async () => {
    repo.savePaciente({
      ...pacienteTriado('AT', 'C4', TRIAGE),
      estado: 'en_atencion',
      atencion_at: fecha(TRIAGE).toISOString(),
      box: 'BOX-1',
    });
    clock.advanceHours(12);
    expect(await engine.evaluarEscalamientos()).toEqual([]);
  });

  it('refrescarCola persiste el escalamiento y reordena', async () => {
    repo.savePaciente(pacienteTriado('VIEJO', 'C4', TRIAGE));
    repo.savePaciente(pacienteTriado('NUEVO', 'C3', '2026-12-16T10:30'));
    clock.set(fecha('2026-12-16T11:05'));

    const cola = await engine.refrescarCola();
    expect(cola.map((e) => [e.paciente_id, e.categoria_efectiva])).toEqual([
      ['VIEJO', 3],
      ['NUEVO', 3],
    ]);

    const restaurado = new HybridStateRepository({ dataDir: dir, clock });
    await restaurado.restore();
    expect(restaurado.getPaciente('VIEJO')?.escalamiento?.categoria_efectiva).toBe('C3');
  });
});
