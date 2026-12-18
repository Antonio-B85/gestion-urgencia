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

export const AuditQuerySchema = z.strictObject({
  event_id: z.string().min(1).optional(),
  action: AuditActionSchema.optional(),
  notes: z.string().min(1).optional(),
});
export type AuditQuery = z.infer<typeof AuditQuerySchema>;
