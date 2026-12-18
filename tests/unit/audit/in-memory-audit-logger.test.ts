import { describe, expect, it } from 'vitest';
import {
  type AuditEntryInput,
  AuditValidationError,
  InMemoryAuditLogger,
} from '../../../src/audit/index.js';
import { ManualClock } from '../../../src/domain/index.js';

const entrada: AuditEntryInput = {
  operator_id: 'system',
  event_id: 'EV-0001',
  queue: 'MAIN_QUEUE',
  action: 'BOX_ASIGNADO',
  details: { box: 'BOX-3', assigned: true },
};

describe('InMemoryAuditLogger', () => {
  it('sella con el reloj y consulta con filtros', async () => {
    const clock = new ManualClock(new Date('2026-12-16T07:00:00.000Z'));
    const logger = new InMemoryAuditLogger(clock);
    const registrado = await logger.append(entrada);
    expect(registrado.timestamp).toBe('2026-12-16T07:00:00.000Z');
    expect(await logger.query({ action: 'BOX_ASIGNADO' })).toHaveLength(1);
    expect(await logger.query({ event_id: 'EV-X' })).toHaveLength(0);
  });

  it('los registros devueltos no alteran la bitácora', async () => {
    const logger = new InMemoryAuditLogger(new ManualClock(new Date('2026-12-16T07:00:00.000Z')));
    const registrado = await logger.append(entrada);
    registrado.details.box = 'BOX-9';
    const [leido] = await logger.query();
    if (leido === undefined) throw new Error('Sin registros');
    leido.details.box = 'BOX-8';
    expect((await logger.query())[0]?.details.box).toBe('BOX-3');
  });

  it('rechaza entradas y filtros inválidos', async () => {
    const logger = new InMemoryAuditLogger(new ManualClock(new Date('2026-12-16T07:00:00.000Z')));
    await expect(logger.append({ ...entrada, operator_id: '' })).rejects.toBeInstanceOf(
      AuditValidationError,
    );
    await expect(logger.query({ notes: '' })).rejects.toBeInstanceOf(AuditValidationError);
  });
});
