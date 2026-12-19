import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type AuditEntryInput,
  AuditValidationError,
  FileAuditLogger,
  InMemoryAuditLogger,
} from '../../../src/audit/index.js';
import { ManualClock, PathSecurityError } from '../../../src/domain/index.js';
import { createTempDir, removeDir } from '../../helpers/paths.js';

const base: AuditEntryInput = {
  operator_id: 'replay',
  event_id: 'EV-0001',
  queue: 'MAIN_QUEUE',
  action: 'EVENTO_ACEPTADO',
  details: { new_state: 'en_espera', notes: 'llegada PAC-1' },
};

describe('FileAuditLogger — Fase 6', () => {
  let dir: string;
  let clock: ManualClock;
  let logger: FileAuditLogger;

  beforeEach(async () => {
    dir = await createTempDir('audit-f6');
    clock = new ManualClock(new Date('2026-12-16T06:00:00.000Z'));
    logger = new FileAuditLogger({ dataDir: dir, clock });
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('cada escritura conserva intactos, byte a byte, los registros previos', async () => {
    const snapshots: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      await logger.append({ ...base, event_id: `EV-${String(i)}` });
      snapshots.push(await readFile(logger.filePath, 'utf8'));
      clock.advanceMinutes(1);
    }
    for (let i = 1; i < snapshots.length; i += 1) {
      expect(snapshots[i]?.startsWith(snapshots[i - 1] ?? '\u0000')).toBe(true);
    }
    expect(Object.getOwnPropertyNames(FileAuditLogger.prototype).sort()).toEqual(
      ['append', 'constructor', 'leerHistorial', 'query'].sort(),
    );
  });

  it('persiste entre instancias (reinicio)', async () => {
    await logger.append(base);
    const otra = new FileAuditLogger({ dataDir: dir, clock });
    await otra.append({ ...base, event_id: 'EV-0002' });
    const tercera = new FileAuditLogger({ dataDir: dir, clock });
    expect((await tercera.query()).map((e) => e.event_id)).toEqual(['EV-0001', 'EV-0002']);
  });

  it('rechaza path traversal y rutas absolutas fuera de data/', () => {
    expect(() => new FileAuditLogger({ dataDir: dir, clock, fileName: '../x.jsonl' })).toThrow(
      PathSecurityError,
    );
    expect(
      () =>
        new FileAuditLogger({
          dataDir: dir,
          clock,
          fileName: path.resolve(dir, '..', 'fuera.jsonl'),
        }),
    ).toThrow(PathSecurityError);
  });

  describe('leerHistorial (tolerante)', () => {
    it('archivo inexistente o vacío → sin registros ni líneas corruptas', async () => {
      expect(await logger.leerHistorial()).toEqual({ registros: [], lineas_corruptas: [] });
      await writeFile(logger.filePath, '\n\n', 'utf8');
      expect(await logger.leerHistorial()).toEqual({ registros: [], lineas_corruptas: [] });
    });

    it('omite e informa JSON corrupto y registros fuera del esquema', async () => {
      await logger.append(base);
      await appendFile(logger.filePath, '{ corrupto\n', 'utf8');
      await appendFile(logger.filePath, `${JSON.stringify({ hola: 'mundo' })}\n`, 'utf8');
      await logger.append({ ...base, event_id: 'EV-0002' });

      const { registros, lineas_corruptas } = await logger.leerHistorial();
      expect(registros.map((e) => e.event_id)).toEqual(['EV-0001', 'EV-0002']);
      expect(lineas_corruptas.map((l) => l.linea)).toEqual([2, 3]);
      expect(lineas_corruptas[0]?.motivo).toContain('JSON inválido');
      expect(lineas_corruptas[1]?.motivo).toContain('Registro inválido');
      await expect(logger.query()).rejects.toMatchObject({ lineNumber: 2 });
    });
  });

  describe('filtros combinados y paginación (query)', () => {
    beforeEach(async () => {
      await logger.append(base);
      clock.advanceMinutes(10);
      await logger.append({
        ...base,
        operator_id: 'camas',
        event_id: 'ASG-PAC-1',
        action: 'BOX_ASIGNADO',
        details: { box: 'BOX-3', assigned: true, new_state: 'en_atencion', notes: 'asignado' },
      });
      clock.advanceMinutes(10);
      await logger.append({ ...base, event_id: 'EV-0003', details: { notes: 'triage PAC-2' } });
    });

    it('operator_id, queue, texto y ventana temporal', async () => {
      expect(await logger.query({ operator_id: 'camas' })).toHaveLength(1);
      expect(await logger.query({ queue: 'MAIN_QUEUE' })).toHaveLength(3);
      expect(await logger.query({ texto: 'box-3' })).toHaveLength(1);
      expect(await logger.query({ texto: 'EN_ATENCION' })).toHaveLength(1);
      expect(
        (
          await logger.query({
            desde: '2026-12-16T06:10:00.000Z',
            hasta: '2026-12-16T06:20:00Z',
          })
        ).map((e) => e.event_id),
      ).toEqual(['ASG-PAC-1', 'EV-0003']);
      expect(
        await logger.query({ action: 'EVENTO_ACEPTADO', hasta: '2026-12-16T03:00:00-03:00' }),
      ).toHaveLength(1);
    });

    it('limit y offset sobre el orden de inserción', async () => {
      expect((await logger.query({ limit: 2 })).map((e) => e.event_id)).toEqual([
        'EV-0001',
        'ASG-PAC-1',
      ]);
      expect((await logger.query({ offset: 1, limit: 1 })).map((e) => e.event_id)).toEqual([
        'ASG-PAC-1',
      ]);
      expect(await logger.query({ offset: 10 })).toEqual([]);
    });

    it('filtros inválidos → AuditValidationError', async () => {
      await expect(logger.query({ limit: 0 })).rejects.toBeInstanceOf(AuditValidationError);
      await expect(
        logger.query({ desde: '2026-12-16T07:00:00Z', hasta: '2026-12-16T06:00:00Z' }),
      ).rejects.toBeInstanceOf(AuditValidationError);
      await expect(logger.query({ desde: '2026-12-16T07:00' })).rejects.toBeInstanceOf(
        AuditValidationError,
      );
    });
  });
});

describe('InMemoryAuditLogger — leerHistorial', () => {
  it('devuelve clones sin líneas corruptas', async () => {
    const logger = new InMemoryAuditLogger(new ManualClock(new Date('2026-12-16T06:00:00Z')));
    await logger.append(base);
    const primero = await logger.leerHistorial();
    const [registro] = primero.registros;
    if (registro !== undefined) registro.event_id = 'MUTADO';
    const segundo = await logger.leerHistorial();
    expect(segundo).toEqual({
      registros: [expect.objectContaining({ event_id: 'EV-0001' })],
      lineas_corruptas: [],
    });
  });
});
