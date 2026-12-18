import { z } from 'zod';

/** Identificadores acotados: sin espacios ni caracteres de control. */
export const IdentificadorCamaSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$/, 'Identificador con caracteres no permitidos');

/** Cuerpo de `POST /asignar`. */
export const AsignarRequestSchema = z.strictObject({
  paciente_id: IdentificadorCamaSchema,
  clave: IdentificadorCamaSchema,
});
export type AsignarRequest = z.infer<typeof AsignarRequestSchema>;

/** Respuesta exitosa de `POST /asignar`. */
export const AsignarResponseSchema = z.strictObject({
  paciente_id: IdentificadorCamaSchema,
  box: IdentificadorCamaSchema,
});
export type AsignarResponse = z.infer<typeof AsignarResponseSchema>;

export const CODIGOS_ERROR_CAMAS = [
  'SOLICITUD_INVALIDA',
  'CARGA_EXCESIVA',
  'NO_ENCONTRADO',
  'CLAVE_EN_CONFLICTO',
  'SIN_BOX_LIBRE',
  'NO_DISPONIBLE',
  'ERROR_INTERNO',
] as const;
export const CodigoErrorCamasSchema = z.enum(CODIGOS_ERROR_CAMAS);
export type CodigoErrorCamas = z.infer<typeof CodigoErrorCamasSchema>;

/** Cuerpo de error: nunca incluye stack ni detalles internos. */
export const ErrorResponseSchema = z.strictObject({
  codigo: CodigoErrorCamasSchema,
  mensaje: z.string(),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/** Respuesta de `GET /estado`. */
export const EstadoResponseSchema = z.strictObject({
  asignaciones: z.array(
    z.strictObject({
      paciente_id: IdentificadorCamaSchema,
      box: IdentificadorCamaSchema,
      clave: IdentificadorCamaSchema,
      asignado_at: z.iso.datetime(),
    }),
  ),
  boxes_libres: z.array(IdentificadorCamaSchema),
  total_solicitudes: z.number().int().nonnegative(),
  total_fallos: z.number().int().nonnegative(),
});
export type EstadoResponse = z.infer<typeof EstadoResponseSchema>;
