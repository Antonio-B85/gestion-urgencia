import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AuditReadError,
  AuditValidationError,
  type AuditEntryInput,
  FileAuditLogger,
} from '../../../src/audit/index.js';
import { ManualClock, PathSecurityError } from '../../../src/domain/index.js';
import { createTempDir, removeDir } from '../../helpers/paths.js';

const aceptado: AuditEntryInput = {
  operator_id: 'system',
  event_id: 'EV-0001',
  queue: 'MAIN_QUEUE',
  action: 'EVENTO_ACEPTADO',
  details: { new_state: 'en_espera', notes: 'Llegada registrada' },
};
const rechazado: AuditEntryInput = {
  operator_id: 'system',
  event_id: 'EV-9001',
  queue: 'MAIN_QUEUE',
  action: 'EVENTO_RECHAZADO',
  details: { notes: 'PACIENTE_INEXISTENTE: alta sin triage' },
};

describe('FileAuditLogger', () => {
  let dir: string;
  let clock: ManualClock;
  let logger: FileAuditLogger;

  beforeEach(async () => {
    dir = await createTempDir('audit');
    clock = new ManualClock(new Date('2026-12-16T06:00:00.000Z'));
    logger = new FileAuditLogger({ dataDir: dir, clock });
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('archivo inexistente o vacío → consulta vacía', async () => {
    expect(await logger.query()).toEqual([]);
    await writeFile(logger.filePath, '', 'utf8');
    expect(await logger.query()).toEqual([]);
  });

  it('escribe en modo append-only, una línea JSON por registro', async () => {
    await logger.append(aceptado);
    const primero = await readFile(logger.filePath, 'utf8');
    clock.advanceMinutes(5);
    await logger.append(rechazado);
    const segundo = await readFile(logger.filePath, 'utf8');

    expect(segundo.startsWith(primero)).toBe(true);
    expect(segundo.endsWith('\n')).toBe(true);
    const lineas = segundo.trimEnd().split('\n');
    expect(lineas).toHaveLength(2);
    expect(JSON.parse(lineas[1] ?? '')).toMatchObject({
      timestamp: '2026-12-16T06:05:00.000Z',
      event_id: 'EV-9001',
    });
  });

  it('preserva el orden con escrituras concurrentes', async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        logger.append({ ...aceptado, event_id: `EV-${String(i)}` }),
      ),
    );
    const ids = (await logger.query()).map((entry) => entry.event_id);
    expect(ids).toEqual(Array.from({ length: 20 }, (_, i) => `EV-${String(i)}`));
  });

  it('entrada inválida lanza AuditValidationError y no toca disco', async () => {
    const invalida = { ...aceptado, queue: 'OTRA_COLA' };
    // @ts-expect-error se fuerza un valor fuera del esquema para validar la frontera
    await expect(logger.append(invalida)).rejects.toBeInstanceOf(AuditValidationError);
    await expect(
      logger.append({ ...aceptado, details: { ...aceptado.details, box: '' } }),
    ).rejects.toBeInstanceOf(AuditValidationError);
    await expect(readFile(logger.filePath, 'utf8')).rejects.toThrow();
  });

  it('filtra por event_id, action y texto en notes', async () => {
    await logger.append(aceptado);
    await logger.append(rechazado);
    await logger.append({
      ...aceptado,
      event_id: 'EV-0002',
      details: { box: 'BOX-1', assigned: true, presencenot: false },
    });

    expect(await logger.query({ event_id: 'EV-9001' })).toHaveLength(1);
    expect(await logger.query({ action: 'EVENTO_ACEPTADO' })).toHaveLength(2);
    expect(await logger.query({ notes: 'paciente_inexistente' })).toHaveLength(1);
    expect(await logger.query({ action: 'EVENTO_ACEPTADO', notes: 'llegada' })).toHaveLength(1);
  });

  it('línea corrupta → AuditReadError con número de línea', async () => {
    await logger.append(aceptado);
    await appendFile(logger.filePath, '{ corrupto\n', 'utf8');
    await expect(logger.query()).rejects.toMatchObject({ lineNumber: 2 });
    await expect(logger.query()).rejects.toBeInstanceOf(AuditReadError);
  });

  it('rechaza rutas fuera de data/', () => {
    expect(() => new FileAuditLogger({ dataDir: dir, clock, fileName: '../audit.jsonl' })).toThrow(
      PathSecurityError,
    );
    expect(new FileAuditLogger({ dataDir: dir, clock }).filePath).toBe(
      path.join(dir, 'audit.jsonl'),
    );
  });
});
