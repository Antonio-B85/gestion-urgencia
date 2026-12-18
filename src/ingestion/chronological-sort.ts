import { type EventoClinico, parseFechaHora } from '../domain/index.js';

/**
 * Orden determinista por `fecha_hora` ascendente; en empates se conserva el orden de
 * llegada (índice original como desempate explícito). No muta la entrada.
 */
export function ordenarCronologicamente<T extends EventoClinico>(eventos: readonly T[]): T[] {
  return eventos
    .map((evento, indice) => ({ evento, indice, ms: parseFechaHora(evento.fecha_hora).getTime() }))
    .sort((a, b) => a.ms - b.ms || a.indice - b.indice)
    .map(({ evento }) => evento);
}
