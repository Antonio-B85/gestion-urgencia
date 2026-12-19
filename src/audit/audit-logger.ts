import { type Clock, formatZodIssues } from '../domain/index.js';
import { AuditValidationError } from './errors.js';
import {
  type AuditEntry,
  type AuditEntryInput,
  AuditEntryInputSchema,
  AuditEntrySchema,
  type AuditQuery,
  AuditQuerySchema,
  type AuditReadResult,
  type FiltroTemporal,
} from './schema.js';

/**
 * Contrato de solo lectura de la bitácora (perfil Auditor). No expone escritura.
 * - `query`: estricta, lanza `AuditReadError` ante una línea corrupta.
 * - `leerHistorial`: tolerante, omite e informa las líneas corruptas.
 */
export interface ReadOnlyAuditLog {
  query(filter?: AuditQuery): Promise<AuditEntry[]>;
  leerHistorial(): Promise<AuditReadResult>;
}

/** Bitácora inmutable: solo permite añadir y consultar. */
export interface AuditLogger extends ReadOnlyAuditLog {
  append(input: AuditEntryInput): Promise<AuditEntry>;
}

/** Valida la entrada y la sella con la hora del reloj inyectado. */
export function buildAuditEntry(input: AuditEntryInput, clock: Clock): AuditEntry {
  const parsedInput = AuditEntryInputSchema.safeParse(input);
  if (!parsedInput.success) {
    throw new AuditValidationError(
      'Entrada de auditoría inválida',
      formatZodIssues(parsedInput.error),
    );
  }
  const entry = AuditEntrySchema.safeParse({
    timestamp: clock.now().toISOString(),
    ...parsedInput.data,
  });
  if (!entry.success) {
    throw new AuditValidationError('Entrada de auditoría inválida', formatZodIssues(entry.error));
  }
  return entry.data;
}

export function parseAuditQuery(filter: unknown): AuditQuery {
  const result = AuditQuerySchema.safeParse(filter);
  if (!result.success) {
    throw new AuditValidationError('Filtro de auditoría inválido', formatZodIssues(result.error));
  }
  return result.data;
}

function contieneTexto(valor: string | undefined, buscado: string): boolean {
  return valor?.toLowerCase().includes(buscado.toLowerCase()) === true;
}

/** `true` si el registro cae dentro de la ventana inclusiva `[desde, hasta]`. */
export function dentroDeVentana(entry: AuditEntry, ventana: FiltroTemporal): boolean {
  const instante = Date.parse(entry.timestamp);
  if (ventana.desde !== undefined && instante < Date.parse(ventana.desde)) {
    return false;
  }
  return ventana.hasta === undefined || instante <= Date.parse(ventana.hasta);
}

function coincideTexto(entry: AuditEntry, texto: string): boolean {
  const { notes, box, new_state: nuevoEstado } = entry.details;
  return (
    contieneTexto(notes, texto) || contieneTexto(box, texto) || contieneTexto(nuevoEstado, texto)
  );
}

/** Filtros combinados con AND; `limit` y `offset` no participan (ver `paginar`). */
export function matchesQuery(entry: AuditEntry, filter: AuditQuery): boolean {
  // Hoy solo existe `MAIN_QUEUE`; se compara como texto para admitir colas futuras.
  const cola: string = entry.queue;
  const exactos =
    (filter.event_id === undefined || entry.event_id === filter.event_id) &&
    (filter.action === undefined || entry.action === filter.action) &&
    (filter.queue === undefined || cola === filter.queue) &&
    (filter.operator_id === undefined || entry.operator_id === filter.operator_id);
  return (
    exactos &&
    (filter.notes === undefined || contieneTexto(entry.details.notes ?? '', filter.notes)) &&
    (filter.texto === undefined || coincideTexto(entry, filter.texto)) &&
    dentroDeVentana(entry, filter)
  );
}

/** Paginación pura sobre una lista ya ordenada. */
export function paginar<T>(
  items: readonly T[],
  { limit, offset }: Pick<AuditQuery, 'limit' | 'offset'>,
): T[] {
  const inicio = offset ?? 0;
  return items.slice(inicio, limit === undefined ? undefined : inicio + limit);
}

/** Filtra y pagina conservando el orden recibido. */
export function aplicarConsulta(entries: readonly AuditEntry[], filter: AuditQuery): AuditEntry[] {
  return paginar(
    entries.filter((entry) => matchesQuery(entry, filter)),
    filter,
  );
}
