import { type Clock, DomainValidationError } from '../domain/index.js';
import type { EscalamientoAplicado, QueueEntry } from './queue-engine.js';

const MS_POR_MINUTO = 60_000;

/** Reloj controlable de la simulación (lo cumple `ManualClock`). */
export interface RelojSimulado extends Clock {
  set(date: Date): void;
}

/** Subconjunto de `QueueEngine` usado al avanzar el tiempo. */
export interface ColaSimulada {
  evaluarEscalamientos(): Promise<EscalamientoAplicado[]>;
  getCola(): QueueEntry[];
}

/** Puerto hacia las alertas `R7` (lo cumple `AlertManager`), sin acoplarse a `alerting`. */
export interface MonitorSaturacionSimulado {
  evaluarSaturacion(): Promise<readonly unknown[]>;
}

export interface AvanceTiempoDeps {
  readonly reloj: RelojSimulado;
  readonly cola: ColaSimulada;
  readonly repo: { persist(): Promise<void> };
  readonly saturacion?: MonitorSaturacionSimulado;
}

export type AvanceTiempoInput = { readonly minutos: number } | { readonly hasta: Date };

export interface AvanceTiempoResultado {
  readonly desde: string;
  readonly ahora: string;
  readonly escalamientos: EscalamientoAplicado[];
  readonly alertas_emitidas: number;
  readonly cola: QueueEntry[];
}

/**
 * Avanza el reloj de la simulación, aplica los escalamientos vencidos (`CA2`, únicos por
 * episodio), reevalúa la saturación `R7` solo si la cola cambió y persiste el snapshot.
 */
export async function avanzarTiempo(
  deps: AvanceTiempoDeps,
  input: AvanceTiempoInput,
): Promise<AvanceTiempoResultado> {
  const desde = deps.reloj.now();
  deps.reloj.set(destino(desde, input));
  const escalamientos = await deps.cola.evaluarEscalamientos();
  const alertas =
    escalamientos.length > 0 && deps.saturacion !== undefined
      ? await deps.saturacion.evaluarSaturacion()
      : [];
  await deps.repo.persist();
  return {
    desde: desde.toISOString(),
    ahora: deps.reloj.now().toISOString(),
    escalamientos,
    alertas_emitidas: alertas.length,
    cola: deps.cola.getCola(),
  };
}

function destino(desde: Date, input: AvanceTiempoInput): Date {
  if ('minutos' in input) {
    if (!Number.isInteger(input.minutos) || input.minutos < 1) {
      throw new DomainValidationError('`minutos` debe ser un entero mayor o igual a 1');
    }
    return new Date(desde.getTime() + input.minutos * MS_POR_MINUTO);
  }
  if (Number.isNaN(input.hasta.getTime()) || input.hasta.getTime() <= desde.getTime()) {
    throw new DomainValidationError(
      `\`hasta\` debe ser posterior a la hora actual del reloj (${desde.toISOString()})`,
    );
  }
  return input.hasta;
}
