import type { Clock } from './clock.js';

/** Reloj de producción: única implementación autorizada a leer la hora del sistema. */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
