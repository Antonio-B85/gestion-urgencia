import type { MetricasIntento } from './errors.js';

/** Métricas acumuladas del conector de camas (en RAM; el detalle queda en la auditoría). */
export interface MetricasCamasSnapshot {
  readonly solicitudes: number;
  readonly intentos: number;
  readonly reintentos: number;
  readonly timeouts: number;
  readonly fallos_503: number;
  readonly errores_red: number;
  readonly asignaciones: number;
  readonly contingencias: number;
  readonly rechazos: number;
}

export type ResultadoSolicitud = 'asignado' | 'contingencia' | 'rechazado';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export class MetricasCamas {
  readonly #m: Mutable<MetricasCamasSnapshot> = {
    solicitudes: 0,
    intentos: 0,
    reintentos: 0,
    timeouts: 0,
    fallos_503: 0,
    errores_red: 0,
    asignaciones: 0,
    contingencias: 0,
    rechazos: 0,
  };

  /** Registra el resultado de una solicitud y, si hubo llamada remota, sus intentos. */
  registrar(resultado: ResultadoSolicitud, intento: MetricasIntento | null): void {
    this.#m.solicitudes += 1;
    if (intento !== null) {
      this.#m.intentos += intento.intentos;
      this.#m.reintentos += intento.reintentos;
      this.#m.timeouts += intento.timeouts;
      this.#m.fallos_503 += intento.fallos_503;
      this.#m.errores_red += intento.errores_red;
    }
    if (resultado === 'asignado') {
      this.#m.asignaciones += 1;
    } else if (resultado === 'contingencia') {
      this.#m.contingencias += 1;
    } else {
      this.#m.rechazos += 1;
    }
  }

  snapshot(): MetricasCamasSnapshot {
    return { ...this.#m };
  }
}

/** Texto compacto para `details.notes` de la auditoría. */
export function formatearMetricas(m: MetricasIntento): string {
  return (
    `intentos=${String(m.intentos)}, reintentos=${String(m.reintentos)}, ` +
    `timeouts=${String(m.timeouts)}, 503=${String(m.fallos_503)}, red=${String(m.errores_red)}`
  );
}
