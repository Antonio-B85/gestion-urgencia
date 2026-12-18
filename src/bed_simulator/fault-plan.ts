import { enteroEntre, mulberry32, type Prng } from './prng.js';

/** Comportamiento simulado de una solicitud nueva: cuánto tarda y si falla con 503. */
export interface PasoSimulado {
  readonly latenciaMs: number;
  readonly falla: boolean;
}

export interface PlanDeFallasOptions {
  readonly seed: number;
  readonly latenciaMinMs: number;
  readonly latenciaMaxMs: number;
  /** Tamaño de la ventana: exactamente una solicitud de cada `unoDeCada` falla. */
  readonly unoDeCada: number;
  readonly fastMode: boolean;
  readonly factorModoRapido: number;
}

/** Controles para pruebas deterministas (`CA5` / `CA6`); tienen prioridad sobre el sorteo. */
export interface ControlFallas {
  /** Las próximas `n` solicitudes fallan con 503 de inmediato. */
  forzarFallas(n: number): void;
  /** Las próximas `n` solicitudes tardan exactamente `ms` (sin dividir por el modo rápido). */
  forzarLatencia(ms: number, n: number): void;
  /** Guion exacto para las próximas solicitudes (latencia sin dividir y falla o no). */
  forzarSecuencia(pasos: readonly PasoSimulado[]): void;
  /** Mientras esté activo, toda solicitud nueva falla con 503. */
  forzarCaida(activa: boolean): void;
  /** Quita todos los modos forzados y vuelve al sorteo con semilla. */
  restablecer(): void;
}

/**
 * Plan de latencias y fallas reproducible con `seed`.
 * Por cada ventana de `unoDeCada` solicitudes, el PRNG elige exactamente una que falla:
 * la tasa es exacta (1 de cada 5) y la secuencia se repite con la misma semilla.
 */
export class PlanDeFallas implements ControlFallas {
  readonly #prng: Prng;
  readonly #options: PlanDeFallasOptions;
  #ventana: boolean[] = [];
  #fallasForzadas = 0;
  #latenciaForzada: { readonly ms: number; restantes: number } | undefined;
  #secuencia: PasoSimulado[] = [];
  #caida = false;

  constructor(options: PlanDeFallasOptions) {
    validarEntero(options.unoDeCada, 1, 'unoDeCada');
    validarEntero(options.factorModoRapido, 1, 'factorModoRapido');
    validarEntero(options.latenciaMinMs, 0, 'latenciaMinMs');
    validarEntero(options.latenciaMaxMs, options.latenciaMinMs, 'latenciaMaxMs');
    this.#options = options;
    this.#prng = mulberry32(options.seed);
  }

  /** Comportamiento de la siguiente solicitud nueva. */
  siguiente(): PasoSimulado {
    if (this.#caida) {
      return { latenciaMs: 0, falla: true };
    }
    const guion = this.#secuencia.shift();
    if (guion !== undefined) {
      return guion;
    }
    if (this.#fallasForzadas > 0) {
      this.#fallasForzadas -= 1;
      return { latenciaMs: 0, falla: true };
    }
    if (this.#latenciaForzada !== undefined) {
      const { ms } = this.#latenciaForzada;
      this.#latenciaForzada.restantes -= 1;
      if (this.#latenciaForzada.restantes <= 0) {
        this.#latenciaForzada = undefined;
      }
      return { latenciaMs: ms, falla: false };
    }
    return this.#sortear();
  }

  forzarFallas(n: number): void {
    validarEntero(n, 0, 'n');
    this.#fallasForzadas = n;
  }

  forzarLatencia(ms: number, n: number): void {
    validarEntero(ms, 0, 'ms');
    validarEntero(n, 0, 'n');
    this.#latenciaForzada = n === 0 ? undefined : { ms, restantes: n };
  }

  forzarSecuencia(pasos: readonly PasoSimulado[]): void {
    pasos.forEach((paso) => {
      validarEntero(paso.latenciaMs, 0, 'latenciaMs');
    });
    this.#secuencia = pasos.map((paso) => ({ ...paso }));
  }

  forzarCaida(activa: boolean): void {
    this.#caida = activa;
  }

  restablecer(): void {
    this.#secuencia = [];
    this.#fallasForzadas = 0;
    this.#latenciaForzada = undefined;
    this.#caida = false;
  }

  #sortear(): PasoSimulado {
    if (this.#ventana.length === 0) {
      const { unoDeCada } = this.#options;
      const posicionFalla = enteroEntre(this.#prng, 0, unoDeCada - 1);
      this.#ventana = Array.from({ length: unoDeCada }, (_, i) => i === posicionFalla);
    }
    const falla = this.#ventana.shift() ?? false;
    const { latenciaMinMs, latenciaMaxMs, fastMode, factorModoRapido } = this.#options;
    const latencia = enteroEntre(this.#prng, latenciaMinMs, latenciaMaxMs);
    return { latenciaMs: fastMode ? Math.floor(latencia / factorModoRapido) : latencia, falla };
  }
}

function validarEntero(valor: number, minimo: number, nombre: string): void {
  if (!Number.isInteger(valor) || valor < minimo) {
    throw new RangeError(`${nombre} debe ser un entero mayor o igual a ${String(minimo)}.`);
  }
}
