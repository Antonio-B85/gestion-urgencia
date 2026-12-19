import { CAMAS_EVENT_PREFIX } from '../bed_allocator/index.js';
import { type Categoria, CategoriaSchema, minutosEntre, toCategoria } from '../domain/index.js';
import { DESTINATARIO_R7, type FuenteCola } from './types.js';

export const SATURACION_EVENT_PREFIX = 'ALT-R7-';
export const R7_PREFIX = 'R7_SATURACION';

const NOTA_R7_REGEX =
  /^R7_SATURACION: (C[1-5]) con (\d+) pacientes esperando en MAIN_QUEUE \(umbral (\d+)\); destinatario JEFE_DE_TURNO$/;

/** `event_id` de auditoría de una alerta `R7`: `ALT-R7-<CAT>-<ISO>`. */
export function eventIdSaturacion(categoria: Categoria, now: Date): string {
  return `${SATURACION_EVENT_PREFIX}${categoria}-${now.toISOString()}`;
}

export interface DatosNotaSaturacion {
  readonly categoria: Categoria;
  readonly pacientes_esperando: number;
  readonly umbral: number;
}

export function formatearNotaSaturacion(datos: DatosNotaSaturacion): string {
  return (
    `${R7_PREFIX}: ${datos.categoria} con ${String(datos.pacientes_esperando)} pacientes ` +
    `esperando en MAIN_QUEUE (umbral ${String(datos.umbral)}); destinatario ${DESTINATARIO_R7}`
  );
}

/** Inverso de `formatearNotaSaturacion`; `null` si la nota no tiene el formato `R7`. */
export function parsearNotaSaturacion(notes: string | undefined): DatosNotaSaturacion | null {
  const match = NOTA_R7_REGEX.exec(notes ?? '');
  const categoria = CategoriaSchema.safeParse(match?.[1]);
  if (match === null || !categoria.success) {
    return null;
  }
  return {
    categoria: categoria.data,
    pacientes_esperando: Number(match[2]),
    umbral: Number(match[3]),
  };
}

/** Pacientes esperando en `MAIN_QUEUE` por categoría efectiva. */
export function contarPorCategoria(cola: FuenteCola): Map<Categoria, number> {
  const conteo = new Map<Categoria, number>();
  for (const entrada of cola.getCola()) {
    const categoria = toCategoria(entrada.categoria_efectiva);
    conteo.set(categoria, (conteo.get(categoria) ?? 0) + 1);
  }
  return conteo;
}

/**
 * Límite de frecuencia (`R7`): se emite si nunca hubo alerta, si la previa no es legible o
 * si pasaron al menos `ventanaMinutos` desde la última.
 */
export function debeEmitir(ultima: string | undefined, now: Date, ventanaMinutos: number): boolean {
  if (ultima === undefined) {
    return true;
  }
  const previa = Date.parse(ultima);
  if (Number.isNaN(previa)) {
    return true;
  }
  return minutosEntre(new Date(previa), now) >= ventanaMinutos;
}

const CAMAS_EVENT_REGEX = /^(.+)-(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/;

/** Extrae el paciente de un `event_id` `CAM-<paciente_id>-<ISO>` del conector de camas. */
export function pacienteDeEventoCamas(eventId: string): string | null {
  if (!eventId.startsWith(CAMAS_EVENT_PREFIX)) {
    return null;
  }
  const match = CAMAS_EVENT_REGEX.exec(eventId.slice(CAMAS_EVENT_PREFIX.length));
  return match?.[1] ?? null;
}
