import { z } from 'zod';
import { DomainValidationError, formatZodIssues } from '../errors.js';
import { CategoriaNumeroSchema } from './categoria.js';
import { FechaHoraSchema } from './fecha-hora.js';

export const TIPOS_EVENTO = [
  'llegada',
  'triage',
  'inicio_atencion',
  'alta',
  'hospitalizacion',
] as const;

const camposBase = {
  event_id: z.string().min(1),
  paciente_id: z.string().min(1),
  fecha_hora: FechaHoraSchema,
};

const LlegadaSchema = z.strictObject({ ...camposBase, tipo: z.literal('llegada') });
const TriageSchema = z.strictObject({
  ...camposBase,
  tipo: z.literal('triage'),
  categoria: CategoriaNumeroSchema,
});
const InicioAtencionSchema = z.strictObject({
  ...camposBase,
  tipo: z.literal('inicio_atencion'),
  box: z.string().min(1),
});
const AltaSchema = z.strictObject({ ...camposBase, tipo: z.literal('alta') });
const HospitalizacionSchema = z.strictObject({ ...camposBase, tipo: z.literal('hospitalizacion') });

/** Evento clínico tal como aparece en `input/eventos.jsonl`. */
export const EventoClinicoSchema = z.discriminatedUnion('tipo', [
  LlegadaSchema,
  TriageSchema,
  InicioAtencionSchema,
  AltaSchema,
  HospitalizacionSchema,
]);
export type EventoClinico = z.infer<typeof EventoClinicoSchema>;
export type TipoEvento = EventoClinico['tipo'];

export type ParseEventoResult =
  | { readonly ok: true; readonly evento: EventoClinico }
  | { readonly ok: false; readonly error: DomainValidationError };

/** Parsea y valida una línea JSONL sin lanzar excepciones. */
export function parseEventoLinea(line: string): ParseEventoResult {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch (error: unknown) {
    return {
      ok: false,
      error: new DomainValidationError('Línea JSON inválida', [], { cause: error }),
    };
  }
  const result = EventoClinicoSchema.safeParse(json);
  if (!result.success) {
    return {
      ok: false,
      error: new DomainValidationError('Evento clínico inválido', formatZodIssues(result.error)),
    };
  }
  return { ok: true, evento: result.data };
}
