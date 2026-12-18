import type { Clock } from './clock.js';

const MS_POR_MINUTO = 60_000;
const MS_POR_HORA = 60 * MS_POR_MINUTO;

/** Reloj controlable para pruebas y simulación determinista del paso del tiempo. */
export class ManualClock implements Clock {
  #ms: number;

  constructor(initial: Date) {
    this.#ms = ManualClock.#toValidMs(initial);
  }

  now(): Date {
    return new Date(this.#ms);
  }

  set(date: Date): void {
    this.#ms = ManualClock.#toValidMs(date);
  }

  advanceMs(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError('El avance del reloj debe ser un número finito y no negativo.');
    }
    this.#ms += ms;
  }

  advanceMinutes(minutes: number): void {
    this.advanceMs(minutes * MS_POR_MINUTO);
  }

  advanceHours(hours: number): void {
    this.advanceMs(hours * MS_POR_HORA);
  }

  static #toValidMs(date: Date): number {
    const ms = date.getTime();
    if (Number.isNaN(ms)) {
      throw new RangeError('Fecha inválida para ManualClock.');
    }
    return ms;
  }
}
