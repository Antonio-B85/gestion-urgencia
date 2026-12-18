import { type Clock, formatZodIssues } from '../domain/index.js';
import { AuditValidationError } from './errors.js';
import {
  type AuditEntry,
  type AuditEntryInput,
  AuditEntryInputSchema,
  AuditEntrySchema,
  type AuditQuery,
  AuditQuerySchema,
} from './schema.js';

/** Bitácora inmutable: solo permite añadir y consultar. */
export interface AuditLogger {
  append(input: AuditEntryInput): Promise<AuditEntry>;
  query(filter?: AuditQuery): Promise<AuditEntry[]>;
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

export function parseAuditQuery(filter: AuditQuery): AuditQuery {
  const result = AuditQuerySchema.safeParse(filter);
  if (!result.success) {
    throw new AuditValidationError('Filtro de auditoría inválido', formatZodIssues(result.error));
  }
  return result.data;
}

/** Filtros combinados con AND; `notes` busca texto sin distinguir mayúsculas. */
export function matchesQuery(entry: AuditEntry, filter: AuditQuery): boolean {
  if (filter.event_id !== undefined && entry.event_id !== filter.event_id) {
    return false;
  }
  if (filter.action !== undefined && entry.action !== filter.action) {
    return false;
  }
  if (filter.notes !== undefined) {
    const notes = entry.details.notes ?? '';
    return notes.toLowerCase().includes(filter.notes.toLowerCase());
  }
  return true;
}
