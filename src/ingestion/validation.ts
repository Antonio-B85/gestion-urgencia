import { z } from 'zod';
import {
  DomainValidationError,
  EventoClinicoSchema,
  formatZodIssues,
  parseEventoLinea,
  type ParseEventoResult,
} from '../domain/index.js';

const EventIdSchema = z.looseObject({ event_id: z.string().min(1) });

/**
 * Valida un evento entrante: un `string` se trata como línea JSONL y cualquier otro
 * valor como objeto ya deserializado (p. ej. body HTTP). Nunca lanza.
 */
export function validarEvento(raw: unknown): ParseEventoResult {
  if (typeof raw === 'string') {
    return parseEventoLinea(raw);
  }
  const result = EventoClinicoSchema.safeParse(raw);
  if (!result.success) {
    return {
      ok: false,
      error: new DomainValidationError('Evento clínico inválido', formatZodIssues(result.error)),
    };
  }
  return { ok: true, evento: result.data };
}

/** Intenta recuperar el `event_id` de un evento inválido para poder auditarlo. */
export function extraerEventId(raw: unknown): string | null {
  const result = EventIdSchema.safeParse(typeof raw === 'string' ? safeJsonParse(raw) : raw);
  return result.success ? result.data.event_id : null;
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (_error: unknown) {
    return null;
  }
}
