import type { z } from 'zod';
import { formatZodIssues } from '../domain/index.js';
import { HttpValidationError } from './errors.js';

/**
 * Valida un dato de frontera (body, query, params, argumentos de CLI) con Zod.
 * Es la única validación de entrada de `api_cli`: AJV está desactivado en Fastify.
 */
export function parsear<T>(schema: z.ZodType<T>, valor: unknown, contexto: string): T {
  const result = schema.safeParse(valor);
  if (!result.success) {
    throw new HttpValidationError(`Entrada inválida: ${contexto}`, formatZodIssues(result.error));
  }
  return result.data;
}
