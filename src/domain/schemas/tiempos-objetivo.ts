import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { DomainValidationError, formatZodIssues } from '../errors.js';
import { resolveWithin } from '../security/safe-path.js';
import type { Categoria } from './categoria.js';

export const DEFAULT_TIEMPOS_OBJETIVO_FILE = 'tiempos_objetivo.json';

const MinutosSchema = z.number().int().nonnegative();

/** Esquema de `input/tiempos_objetivo.json`. */
export const TiemposObjetivoSchema = z.object({
  unidad: z.string().min(1),
  objetivo: z.strictObject({
    C1: MinutosSchema,
    C2: MinutosSchema,
    C3: MinutosSchema,
    C4: MinutosSchema,
    C5: MinutosSchema,
  }),
  nota: z.string().optional(),
});
export type TiemposObjetivo = z.infer<typeof TiemposObjetivoSchema>;

export interface LoadTiemposObjetivoOptions {
  readonly inputDir: string;
  readonly fileName?: string;
}

/** Lee y valida los tiempos objetivo desde `input/`, confinando la ruta al directorio. */
export async function loadTiemposObjetivo(
  options: LoadTiemposObjetivoOptions,
): Promise<TiemposObjetivo> {
  const filePath = resolveWithin(
    options.inputDir,
    options.fileName ?? DEFAULT_TIEMPOS_OBJETIVO_FILE,
  );
  const raw = await readText(filePath);
  return parseTiemposObjetivo(raw, filePath);
}

export function parseTiemposObjetivo(raw: string, source = 'tiempos_objetivo'): TiemposObjetivo {
  let json: unknown;
  try {
    json = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error: unknown) {
    throw new DomainValidationError(`JSON inválido en ${source}`, [], { cause: error });
  }
  const result = TiemposObjetivoSchema.safeParse(json);
  if (!result.success) {
    throw new DomainValidationError(`Esquema inválido en ${source}`, formatZodIssues(result.error));
  }
  return result.data;
}

export function tiempoObjetivoMinutos(tiempos: TiemposObjetivo, categoria: Categoria): number {
  return tiempos.objetivo[categoria];
}

async function readText(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    throw new DomainValidationError(`No se pudo leer ${filePath}`, [], { cause: error });
  }
}
