import { z } from 'zod';
import {
  BoxIdSchema,
  type BoxOperationError,
  type BoxRejectReason,
  type DomainTransitionError,
  DomainValidationError,
  formatZodIssues,
  type TransitionRejectReason,
} from '../domain/index.js';

export const AsignarBoxInputSchema = z.strictObject({
  paciente_id: z.string().min(1),
  box_id: BoxIdSchema,
});
export type AsignarBoxInput = z.infer<typeof AsignarBoxInputSchema>;

export const LiberarBoxInputSchema = z.strictObject({
  box_id: BoxIdSchema,
  paciente_id: z.string().min(1),
});
export type LiberarBoxInput = z.infer<typeof LiberarBoxInputSchema>;

/** Confirmación local de un box asignado por el sistema de camas (`R5`). */
export const ConfirmarAsignacionRemotaInputSchema = z.strictObject({
  paciente_id: z.string().min(1),
  box_id: BoxIdSchema,
  event_id: z.string().min(1),
  detalle: z.string().min(1).optional(),
});
export type ConfirmarAsignacionRemotaInput = z.infer<typeof ConfirmarAsignacionRemotaInputSchema>;

/** Valida la entrada de un comando de box (frontera hacia API/CLI). */
export function parseInput<T>(schema: z.ZodType<T>, raw: unknown, comando: string): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new DomainValidationError(
      `Entrada inválida para ${comando}`,
      formatZodIssues(result.error),
    );
  }
  return result.data;
}

export type BoxCommandOutcome =
  | {
      readonly resultado: 'asignado';
      readonly event_id: string;
      readonly box_id: string;
      readonly paciente_id: string;
    }
  | {
      readonly resultado: 'liberado';
      readonly event_id: string;
      readonly box_id: string;
      readonly paciente_id: string;
    }
  | {
      readonly resultado: 'rechazado';
      readonly event_id: string;
      readonly reason: BoxRejectReason | TransitionRejectReason;
      readonly mensaje: string;
      readonly error: BoxOperationError | DomainTransitionError;
    };

export type BoxCommandRechazo = Extract<BoxCommandOutcome, { resultado: 'rechazado' }>;

export interface InventarioSincronizado {
  readonly creados: string[];
  readonly eliminados: string[];
}
