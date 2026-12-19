import {
  type Categoria,
  type EstadoPaciente,
  tiempoObjetivoMinutos,
  toCategoria,
} from '../domain/index.js';
import type { QueuePolicy } from './policy.js';
import type { QueueEntry } from './queue-engine.js';

/** Fila de "quién sigue" para el Jefe de Turno, con el exceso sobre el tiempo objetivo. */
export interface FilaColaVista {
  readonly posicion: number;
  readonly paciente_id: string;
  readonly categoria: Categoria;
  readonly categoria_triage: Categoria;
  readonly estado: EstadoPaciente;
  /** Los pacientes de `MAIN_QUEUE` aún no ocupan box (`en_espera` / `pendiente_de_box`). */
  readonly box_asignado: null;
  readonly tiempo_espera_minutos: number;
  readonly tiempo_objetivo_minutos: number;
  readonly excedido: boolean;
  readonly escalado: boolean;
  readonly motivo_escalamiento: string | null;
}

export interface ResumenCola {
  readonly total: number;
  readonly por_categoria: Record<Categoria, number>;
  readonly excedidos: number;
  readonly pendientes_de_box: number;
}

/**
 * Agrega a cada fila el tiempo objetivo de su categoría efectiva (desde
 * `tiempos_objetivo.json`) y si la espera ya lo superó (`excedido`, desigualdad estricta).
 */
export function enriquecerCola(
  entries: readonly QueueEntry[],
  policy: QueuePolicy,
): FilaColaVista[] {
  return entries.map((entry) => {
    const categoria = toCategoria(entry.categoria_efectiva);
    const objetivo = tiempoObjetivoMinutos(policy.tiempos, categoria);
    return {
      posicion: entry.posicion,
      paciente_id: entry.paciente_id,
      categoria,
      categoria_triage: toCategoria(entry.categoria_triage),
      estado: entry.estado,
      box_asignado: null,
      tiempo_espera_minutos: entry.espera_minutos,
      tiempo_objetivo_minutos: objetivo,
      excedido: entry.espera_minutos > objetivo,
      escalado: entry.escalada,
      motivo_escalamiento: entry.motivo,
    };
  });
}

/** Conteos de `MAIN_QUEUE` por categoría efectiva, excedidos y `pendiente_de_box`. */
export function resumirCola(entries: readonly QueueEntry[], policy: QueuePolicy): ResumenCola {
  const filas = enriquecerCola(entries, policy);
  const contar = (categoria: Categoria): number =>
    filas.filter((fila) => fila.categoria === categoria).length;
  return {
    total: filas.length,
    por_categoria: {
      C1: contar('C1'),
      C2: contar('C2'),
      C3: contar('C3'),
      C4: contar('C4'),
      C5: contar('C5'),
    },
    excedidos: filas.filter((fila) => fila.excedido).length,
    pendientes_de_box: filas.filter((fila) => fila.estado === 'pendiente_de_box').length,
  };
}
