import { z } from 'zod';
import { DomainValidationError } from '../errors.js';

const FECHA_HORA_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const MS_POR_MINUTO = 60_000;

/**
 * Convierte `YYYY-MM-DDTHH:mm` (hora local del servicio, sin zona) a `Date` de forma
 * determinista, representándola como UTC. Devuelve `null` si la fecha no existe.
 */
function toDateOrNull(fechaHora: string): Date | null {
  if (!FECHA_HORA_REGEX.test(fechaHora)) {
    return null;
  }
  const date = new Date(`${fechaHora}:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 16) !== fechaHora) {
    return null;
  }
  return date;
}

export const FechaHoraSchema = z
  .string()
  .regex(FECHA_HORA_REGEX, 'Formato esperado YYYY-MM-DDTHH:mm')
  .refine((value) => toDateOrNull(value) !== null, 'Fecha u hora inexistente');

export function parseFechaHora(fechaHora: string): Date {
  const date = toDateOrNull(fechaHora);
  if (date === null) {
    throw new DomainValidationError(`fecha_hora inválida: '${fechaHora}'`);
  }
  return date;
}

/** Minutos transcurridos entre dos instantes (positivo si `hasta` es posterior). */
export function minutosEntre(desde: Date, hasta: Date): number {
  return (hasta.getTime() - desde.getTime()) / MS_POR_MINUTO;
}
