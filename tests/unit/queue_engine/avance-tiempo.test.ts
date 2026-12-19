import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryAuditLogger } from '../../../src/audit/index.js';
import { DomainValidationError, ManualClock } from '../../../src/domain/index.js';
import {
  avanzarTiempo,
  loadQueuePolicy,
  QueueEngine,
  type QueuePolicy,
} from '../../../src/queue_engine/index.js';
import { HybridStateRepository } from '../../../src/storage/index.js';
import { fecha, pacienteTriado } from '../../helpers/pacientes.js';
import { createTempDir, INPUT_DIR, removeDir } from '../../helpers/paths.js';

const TRIAGE = '2026-12-16T07:00';

describe('avanzarTiempo (simulación con ManualClock)', () => {
  let dir: string;
  let policy: QueuePolicy;
  let clock: ManualClock;
  let repo: HybridStateRepository;
  let cola: QueueEngine;
  let evaluaciones: number;
  const saturacion = {
    evaluarSaturacion: (): Promise<readonly unknown[]> => {
      evaluaciones += 1;
      return Promise.resolve([]);
    },
  };

  beforeEach(async () => {
    dir = await createTempDir('avance-tiempo');
    policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
    clock = new ManualClock(fecha(TRIAGE));
    repo = new HybridStateRepository({ dataDir: dir, clock });
    const audit = new InMemoryAuditLogger(clock);
    cola = new QueueEngine({ repo, audit, clock, policy, operatorId: 'test' });
    evaluaciones = 0;
    repo.savePaciente(pacienteTriado('P4', 'C4', TRIAGE));
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  const umbralC4 = (): number => policy.reglas.factor_umbral * policy.tiempos.objetivo.C4;

  it('escala una sola vez, evalúa R7 solo si hubo escalamientos y persiste', async () => {
    const deps = { reloj: clock, cola, repo, saturacion };
    const primero = await avanzarTiempo(deps, { minutos: umbralC4() + 1 });
    expect(primero.escalamientos).toHaveLength(1);
    expect(primero.cola[0]).toMatchObject({ paciente_id: 'P4', categoria_efectiva: 3 });
    expect(evaluaciones).toBe(1);

    const segundo = await avanzarTiempo(deps, { minutos: umbralC4() * 3 });
    expect(segundo.escalamientos).toEqual([]);
    expect(evaluaciones).toBe(1);

    const restaurado = new HybridStateRepository({ dataDir: dir, clock });
    await restaurado.restore();
    expect(restaurado.getPaciente('P4')?.escalamiento).toBeDefined();
  });

  it('avanza hasta un instante absoluto y rechaza instantes no posteriores', async () => {
    const deps = { reloj: clock, cola, repo };
    const resultado = await avanzarTiempo(deps, { hasta: fecha('2026-12-16T08:00') });
    expect(resultado).toMatchObject({
      desde: '2026-12-16T07:00:00.000Z',
      ahora: '2026-12-16T08:00:00.000Z',
    });
    await expect(avanzarTiempo(deps, { hasta: fecha('2026-12-16T08:00') })).rejects.toThrow(
      DomainValidationError,
    );
    await expect(avanzarTiempo(deps, { minutos: 0 })).rejects.toThrow(DomainValidationError);
  });
});
