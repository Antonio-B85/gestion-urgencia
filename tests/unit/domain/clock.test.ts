import { describe, expect, it } from 'vitest';
import { ManualClock, minutosEntre, SystemClock } from '../../../src/domain/index.js';

const INICIO = new Date('2026-12-16T06:00:00.000Z');

describe('ManualClock', () => {
  it('devuelve la hora inicial', () => {
    expect(new ManualClock(INICIO).now().toISOString()).toBe('2026-12-16T06:00:00.000Z');
  });

  it('avanza minutos y horas de forma determinista', () => {
    const clock = new ManualClock(INICIO);
    clock.advanceMinutes(245);
    expect(clock.now().toISOString()).toBe('2026-12-16T10:05:00.000Z');
    clock.advanceHours(2);
    expect(clock.now().toISOString()).toBe('2026-12-16T12:05:00.000Z');
    expect(minutosEntre(INICIO, clock.now())).toBe(365);
  });

  it('no expone estado mutable', () => {
    const clock = new ManualClock(INICIO);
    const leido = clock.now();
    leido.setUTCFullYear(1999);
    expect(clock.now().toISOString()).toBe('2026-12-16T06:00:00.000Z');
  });

  it('permite fijar la hora y rechaza avances inválidos', () => {
    const clock = new ManualClock(INICIO);
    clock.set(new Date('2026-12-16T11:05:00.000Z'));
    expect(clock.now().toISOString()).toBe('2026-12-16T11:05:00.000Z');
    expect(() => {
      clock.advanceMinutes(-1);
    }).toThrow(RangeError);
    expect(() => new ManualClock(new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe('SystemClock', () => {
  it('devuelve una fecha válida', () => {
    expect(Number.isNaN(new SystemClock().now().getTime())).toBe(false);
  });
});
