import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { DomainValidationError, formatZodIssues } from '../errors.js';
import { resolveWithin } from '../security/safe-path.js';
import { CategoriaSchema } from './categoria.js';

export const DEFAULT_REGLAS_ESCALAMIENTO_FILE = 'reglas_escalamiento.json';

/**
 * Esquema de `input/reglas_escalamiento.json`:
 * - `factor_umbral`: se escala si la espera supera `factor_umbral × objetivo`.
 * - `categoria_tope`: categoría más urgente alcanzable mediante escalamiento automático.
 */
export const ReglasEscalamientoSchema = z.object({
  factor_umbral: z.number().positive(),
  categoria_tope: CategoriaSchema,
  nota: z.string().optional(),
});
export type ReglasEscalamiento = z.infer<typeof ReglasEscalamientoSchema>;

export interface LoadReglasEscalamientoOptions {
  readonly inputDir: string;
  readonly fileName?: string;
}

/** Lee y valida las reglas de escalamiento desde `input/`, confinando la ruta al directorio. */
export async function loadReglasEscalamiento(
  options: LoadReglasEscalamientoOptions,
): Promise<ReglasEscalamiento> {
  const filePath = resolveWithin(
    options.inputDir,
    options.fileName ?? DEFAULT_REGLAS_ESCALAMIENTO_FILE,
  );
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    throw new DomainValidationError(`No se pudo leer ${filePath}`, [], { cause: error });
  }
  return parseReglasEscalamiento(raw, filePath);
}

export function parseReglasEscalamiento(
  raw: string,
  source = 'reglas_escalamiento',
): ReglasEscalamiento {
  let json: unknown;
  try {
    json = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error: unknown) {
    throw new DomainValidationError(`JSON inválido en ${source}`, [], { cause: error });
  }
  const result = ReglasEscalamientoSchema.safeParse(json);
  if (!result.success) {
    throw new DomainValidationError(`Esquema inválido en ${source}`, formatZodIssues(result.error));
  }
  return result.data;
}
