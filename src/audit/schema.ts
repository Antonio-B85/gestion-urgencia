import { z } from 'zod';
import { EstadoPacienteSchema } from '../domain/index.js';

export const AUDIT_QUEUES = ['MAIN_QUEUE'] as const;

export const AUDIT_ACTIONS = [
  'EVENTO_ACEPTADO',
  'EVENTO_RECHAZADO',
  'EVENTO_DUPLICADO',
  'ESCALAMIENTO',
  'BOX_SOLICITADO',
  'BOX_ASIGNADO',
  'BOX_FALLIDO',
  'BOX_LIBERADO',
  'BOX_CONFLICTO',
  'BOX_RECHAZADO',
  'ALERTA_SATURACION',
] as const;

export const AuditActionSchema = z.enum(AUDIT_ACTIONS);
export type AuditAction = z.infer<typeof AuditActionSchema>;

export const AuditDetailsSchema = z.strictObject({
  box: z.string().min(1).optional(),
  assigned: z.boolean().optional(),
  presencenot: z.boolean().optional(),
  new_state: EstadoPacienteSchema.optional(),
  notes: z.string().optional(),
});
export type AuditDetails = z.infer<typeof AuditDetailsSchema>;

/** Registro único de bitácora: `{ timestamp, operator_id, event_id, queue, action, details }`. */
export const AuditEntrySchema = z.strictObject({
  timestamp: z.iso.datetime(),
  operator_id: z.string().min(1),
  event_id: z.string().min(1),
  queue: z.enum(AUDIT_QUEUES),
  action: AuditActionSchema,
  details: AuditDetailsSchema,
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

/** Entrada sin `timestamp`: el logger la sella con el `Clock` inyectado. */
export const AuditEntryInputSchema = AuditEntrySchema.omit({ timestamp: true });
export type AuditEntryInput = z.infer<typeof AuditEntryInputSchema>;

export const AUDIT_QUERY_MAX_LIMIT = 1000;

const InstanteSchema = z.iso.datetime({ offset: true });

function ventanaValida(filtro: {
  desde?: string | undefined;
  hasta?: string | undefined;
}): boolean {
  return (
    filtro.desde === undefined ||
    filtro.hasta === undefined ||
    Date.parse(filtro.desde) <= Date.parse(filtro.hasta)
  );
}

const VENTANA_INVALIDA = {
  message: '`desde` debe ser anterior o igual a `hasta`',
  path: ['desde'],
};

/** Ventana temporal inclusiva (ISO 8601 con zona) para consultas y métricas. */
export const FiltroTemporalSchema = z
  .strictObject({
    desde: InstanteSchema.optional(),
    hasta: InstanteSchema.optional(),
  })
  .refine(ventanaValida, VENTANA_INVALIDA);
export type FiltroTemporal = z.infer<typeof FiltroTemporalSchema>;

/**
 * Filtros de solo lectura combinados con AND. `notes` busca solo en `details.notes`;
 * `texto` busca en `notes`, `box` y `new_state`. Ambos sin distinguir mayúsculas.
 */
export const AuditQuerySchema = z
  .strictObject({
    event_id: z.string().min(1).optional(),
    action: AuditActionSchema.optional(),
    notes: z.string().min(1).optional(),
    queue: z.enum(AUDIT_QUEUES).optional(),
    operator_id: z.string().min(1).optional(),
    texto: z.string().min(1).optional(),
    desde: InstanteSchema.optional(),
    hasta: InstanteSchema.optional(),
    limit: z.number().int().min(1).max(AUDIT_QUERY_MAX_LIMIT).optional(),
    offset: z.number().int().nonnegative().optional(),
  })
  .refine(ventanaValida, VENTANA_INVALIDA);
export type AuditQuery = z.infer<typeof AuditQuerySchema>;

/** Línea de `audit.jsonl` omitida por la lectura tolerante. */
export interface LineaCorrupta {
  readonly linea: number;
  readonly motivo: string;
}

/** Resultado de la lectura tolerante de la bitácora completa. */
export interface AuditReadResult {
  readonly registros: AuditEntry[];
  readonly lineas_corruptas: LineaCorrupta[];
}
