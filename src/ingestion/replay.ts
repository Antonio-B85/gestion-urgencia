import { type EventoClinico, parseFechaHora } from '../domain/index.js';
import { ordenarCronologicamente } from './chronological-sort.js';
import type {
  EventoInvalido,
  EventoRechazado,
  IngestOutcome,
  IngestReport,
  IngestionService,
} from './ingestion-service.js';
import { validarEvento } from './validation.js';

/** Reloj que el replay puede posicionar (lo cumple `ManualClock`). */
export interface RelojAjustable {
  set(date: Date): void;
}

/** Subconjunto de `IngestionService` que necesita el replay. */
export type IngestorEventos = Pick<IngestionService, 'ingestarEvento'>;

export interface ReproducirEventosOptions {
  readonly ingesta: IngestorEventos;
  readonly reloj: RelojAjustable;
  /** Líneas JSONL u objetos ya deserializados, en cualquier orden. */
  readonly lineas: readonly unknown[];
  /** Ignora (sin procesar ni marcar) los eventos con `fecha_hora` posterior. */
  readonly hasta?: Date;
}

/**
 * Resultado del replay. Los escalamientos ocurren dentro de cada `ingestarEvento` y se
 * consultan en la bitácora (`AuditorService.getMetricasAuditoria`), no aquí.
 */
export type ReplayReport = Omit<IngestReport, 'escalamientos'>;

/**
 * Replay evento a evento (`R1`, `CA2`–`CA4`, `R7`): ordena cronológicamente, sitúa el reloj
 * en la `fecha_hora` de cada evento y lo ingesta con `ingestarEvento`, de modo que los
 * escalamientos y las alertas de saturación se evalúan en el instante real de cada cambio.
 * Las líneas inválidas se entregan una vez a la ingesta para que queden auditadas.
 * Al terminar, el reloj queda en `hasta` (si se indicó).
 */
export async function reproducirEventos(options: ReproducirEventosOptions): Promise<ReplayReport> {
  const validos: EventoClinico[] = [];
  const invalidos: EventoInvalido[] = [];
  for (const linea of options.lineas) {
    const validado = validarEvento(linea);
    if (validado.ok) {
      validos.push(validado.evento);
      continue;
    }
    const outcome = await options.ingesta.ingestarEvento(linea);
    if (outcome.resultado === 'invalido') {
      invalidos.push(outcome);
    }
  }
  const enCorte = validos.filter((evento) => dentroDeCorte(evento, options.hasta));
  const outcomes: IngestOutcome[] = [];
  for (const evento of ordenarCronologicamente(enCorte)) {
    options.reloj.set(parseFechaHora(evento.fecha_hora));
    outcomes.push(await options.ingesta.ingestarEvento(evento));
  }
  if (options.hasta !== undefined) {
    options.reloj.set(options.hasta);
  }
  return {
    recibidos: options.lineas.length,
    fuera_de_corte: validos.length - enCorte.length,
    aceptados: outcomes.filter((o) => o.resultado === 'aceptado').length,
    duplicados: outcomes.filter((o) => o.resultado === 'duplicado').length,
    rechazados: outcomes.filter((o): o is EventoRechazado => o.resultado === 'rechazado'),
    invalidos,
  };
}

/** `fecha_hora` más temprana entre las líneas válidas (para iniciar el reloj), o `null`. */
export function primerInstante(lineas: readonly unknown[]): Date | null {
  let minimo: number | null = null;
  for (const linea of lineas) {
    const validado = validarEvento(linea);
    if (validado.ok) {
      const ms = parseFechaHora(validado.evento.fecha_hora).getTime();
      minimo = minimo === null ? ms : Math.min(minimo, ms);
    }
  }
  return minimo === null ? null : new Date(minimo);
}

function dentroDeCorte(evento: EventoClinico, hasta: Date | undefined): boolean {
  return hasta === undefined || parseFechaHora(evento.fecha_hora).getTime() <= hasta.getTime();
}
