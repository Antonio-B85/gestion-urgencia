export const CLAVE_IDEMPOTENCIA_PREFIX = 'CAMA-';

/**
 * Clave de idempotencia estable por paciente (`R5`): la misma en cada reintento,
 * reproceso y reinicio, sin estado adicional que persistir.
 */
export function claveIdempotencia(pacienteId: string): string {
  return `${CLAVE_IDEMPOTENCIA_PREFIX}${pacienteId}`;
}
