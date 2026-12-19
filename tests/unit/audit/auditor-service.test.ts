import { appendFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import {
  type AuditEntryInput,
  AuditorService,
  AuditValidationError,
  FileAuditLogger,
  InMemoryAuditLogger,
  type ReadOnlyAuditLog,
} from '../../../src/audit/index.js';
import { ManualClock } from '../../../src/domain/index.js';
import { createTempDir, removeDir } from '../../helpers/paths.js';

function entrada(
  eventId: string,
  action: AuditEntryInput['action'],
  details: AuditEntryInput['details'],
  operatorId = 'replay',
): AuditEntryInput {
  return { operator_id: operatorId, event_id: eventId, queue: 'MAIN_QUEUE', action, details };
}

/** Bitácora de un paciente con dos timestamps empatados y un conflicto de box. */
async function poblar(logger: InMemoryAuditLogger, clock: ManualClock): Promise<void> {
  await logger.append(entrada('EV-1', 'EVENTO_ACEPTADO', { notes: 'llegada PAC-1' }));
  await logger.append(entrada('EV-2', 'EVENTO_ACEPTADO', { notes: 'triage PAC-1' }));
  clock.advanceMinutes(30);
  await logger.append(entrada('ESC-PAC-1', 'ESCALAMIENTO', { notes: 'escalada de C4 a C3: x' }));
  await logger.append(entrada('EV-3', 'EVENTO_ACEPTADO', { notes: 'llegada PAC-2' }, 'camas'));
  clock.advanceMinutes(10);
  await logger.append(entrada('EV-4', 'EVENTO_ACEPTADO', { notes: 'inicio_atencion PAC-2' }));
  await logger.append(
    entrada('EV-4', 'BOX_CONFLICTO', {
      box: 'BOX-1',
      notes: 'BOX_OCUPADO: BOX-1 ocupado por PAC-1; se reasigna a PAC-2',
    }),
  );
  await logger.append(
    entrada('EV-2', 'EVENTO_DUPLICADO', { notes: 'event_id ya procesado (triage PAC-1)' }),
  );
}

describe('AuditorService (perfil Auditor, solo lectura)', () => {
  let clock: ManualClock;
  let logger: InMemoryAuditLogger;
  let auditor: AuditorService;

  beforeEach(async () => {
    clock = new ManualClock(new Date('2026-12-16T06:00:00.000Z'));
    logger = new InMemoryAuditLogger(clock);
    await poblar(logger, clock);
    auditor = new AuditorService(logger);
  });

  it('no expone métodos de escritura ni la fuente', () => {
    expectTypeOf<AuditorService>().not.toHaveProperty('append');
    expectTypeOf<ReadOnlyAuditLog>().not.toHaveProperty('append');
    expect('append' in auditor).toBe(false);
    expect(Object.keys(auditor)).toEqual([]);
    expect(Object.getOwnPropertyNames(AuditorService.prototype).sort()).toEqual(
      [
        'constructor',
        'consultar',
        'getHistorialEvento',
        'getHistorialPaciente',
        'getMetricasAuditoria',
      ].sort(),
    );
  });

  it('filtros combinados y paginación', async () => {
    const ids = async (filtro: unknown): Promise<string[]> =>
      (await auditor.consultar(filtro)).registros.map((e) => `${e.event_id}:${e.action}`);

    expect(await ids({ action: 'EVENTO_ACEPTADO', operator_id: 'camas' })).toEqual([
      'EV-3:EVENTO_ACEPTADO',
    ]);
    expect(await ids({ event_id: 'EV-4', queue: 'MAIN_QUEUE' })).toEqual([
      'EV-4:EVENTO_ACEPTADO',
      'EV-4:BOX_CONFLICTO',
    ]);
    expect(await ids({ desde: '2026-12-16T06:30:00.000Z', hasta: '2026-12-16T06:30:00Z' })).toEqual(
      ['ESC-PAC-1:ESCALAMIENTO', 'EV-3:EVENTO_ACEPTADO'],
    );
    expect(await ids({ texto: 'box-1', limit: 1 })).toEqual(['EV-4:BOX_CONFLICTO']);
    expect(await ids({ offset: 5, limit: 5 })).toEqual([
      'EV-4:BOX_CONFLICTO',
      'EV-2:EVENTO_DUPLICADO',
    ]);
  });

  it('getHistorialPaciente en orden cronológico, incluido el conflicto donde fue desplazado', async () => {
    const { registros } = await auditor.getHistorialPaciente('PAC-1');
    expect(registros.map((e) => `${e.event_id}:${e.action}`)).toEqual([
      'EV-1:EVENTO_ACEPTADO',
      'EV-2:EVENTO_ACEPTADO',
      'ESC-PAC-1:ESCALAMIENTO',
      'EV-4:BOX_CONFLICTO',
      'EV-2:EVENTO_DUPLICADO',
    ]);
    const pac2 = await auditor.getHistorialPaciente('PAC-2');
    expect(pac2.registros.map((e) => e.event_id)).toEqual(['EV-3', 'EV-4', 'EV-4']);
  });

  it('getHistorialEvento incluye el original y su duplicado R1', async () => {
    const { registros } = await auditor.getHistorialEvento('EV-2');
    expect(registros.map((e) => e.action)).toEqual(['EVENTO_ACEPTADO', 'EVENTO_DUPLICADO']);
  });

  it('el orden es estable ante timestamps empatados y desordenados', async () => {
    const reloj = new ManualClock(new Date('2026-12-16T08:00:00.000Z'));
    const desordenado = new InMemoryAuditLogger(reloj);
    await desordenado.append(entrada('B', 'EVENTO_ACEPTADO', { notes: 'triage P' }));
    reloj.set(new Date('2026-12-16T07:00:00.000Z'));
    await desordenado.append(entrada('A', 'EVENTO_ACEPTADO', { notes: 'llegada P' }));
    await desordenado.append(entrada('A2', 'EVENTO_ACEPTADO', { notes: 'llegada Q' }));
    const res = await new AuditorService(desordenado).consultar();
    expect(res.registros.map((e) => e.event_id)).toEqual(['A', 'A2', 'B']);
  });

  it('los resultados están congelados y no afectan consultas posteriores', async () => {
    const res = await auditor.getHistorialPaciente('PAC-1');
    const [primero] = res.registros;
    expect(Object.isFrozen(res.registros)).toBe(true);
    expect(Object.isFrozen(primero?.details)).toBe(true);
    expect(Reflect.set(primero ?? {}, 'event_id', 'MUTADO')).toBe(false);
    expect(() => Reflect.apply(Array.prototype.push, res.registros, ['x'])).toThrow(TypeError);
    const otra = await auditor.getHistorialPaciente('PAC-1');
    expect(otra.registros[0]?.event_id).toBe('EV-1');
    const metricas = await auditor.getMetricasAuditoria();
    expect(Object.isFrozen(metricas.metricas.camas)).toBe(true);
  });

  it('entradas inválidas lanzan AuditValidationError', async () => {
    await expect(auditor.getHistorialPaciente('')).rejects.toBeInstanceOf(AuditValidationError);
    await expect(auditor.getHistorialEvento(42)).rejects.toBeInstanceOf(AuditValidationError);
    await expect(auditor.consultar({ action: 'BORRAR' })).rejects.toBeInstanceOf(
      AuditValidationError,
    );
    await expect(auditor.getMetricasAuditoria({ desde: 'ayer' })).rejects.toBeInstanceOf(
      AuditValidationError,
    );
  });

  it('métricas con ventana temporal', async () => {
    const { metricas } = await auditor.getMetricasAuditoria({
      hasta: '2026-12-16T06:30:00.000Z',
    });
    expect(metricas.escalamientos).toEqual({ total: 1, por_transicion: { 'C4→C3': 1 } });
    expect(metricas.ingesta).toMatchObject({ aceptados: 3, duplicados: 0 });
  });
});

describe('AuditorService sobre FileAuditLogger con líneas corruptas', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('auditor');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('omite e informa las líneas corruptas sin romper el historial', async () => {
    const clock = new ManualClock(new Date('2026-12-16T06:00:00.000Z'));
    const file = new FileAuditLogger({ dataDir: dir, clock });
    await file.append(entrada('EV-1', 'EVENTO_ACEPTADO', { notes: 'llegada PAC-1' }));
    await appendFile(file.filePath, 'no-json\n', 'utf8');
    await file.append(entrada('EV-2', 'EVENTO_ACEPTADO', { notes: 'triage PAC-1' }));

    const auditor = new AuditorService(file);
    const historial = await auditor.getHistorialPaciente('PAC-1');
    expect(historial.registros.map((e) => e.event_id)).toEqual(['EV-1', 'EV-2']);
    expect(historial.lineas_corruptas.map((l) => l.linea)).toEqual([2]);
    const { metricas, lineas_corruptas } = await auditor.getMetricasAuditoria();
    expect(metricas.ingesta.aceptados).toBe(2);
    expect(lineas_corruptas).toHaveLength(1);
  });
});
