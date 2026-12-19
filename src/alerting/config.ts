import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  CategoriaSchema,
  DomainValidationError,
  formatZodIssues,
  resolveWithin,
} from '../domain/index.js';

export const DEFAULT_ALERTAS_SATURACION_FILE = 'alertas_saturacion.json';

/**
 * Esquema de `input/alertas_saturacion.json` (`R7`):
 * - `umbral_pacientes`: pacientes esperando en una categoría que disparan la alerta.
 * - `ventana_supresion_minutos`: como máximo una alerta por categoría dentro de esta ventana.
 * - `categorias_habilitadas_por_defecto`: categorías monitoreadas al arrancar.
 */
export const AlertasSaturacionConfigSchema = z.strictObject({
  umbral_pacientes: z.number().int().positive(),
  ventana_supresion_minutos: z.number().int().positive(),
  categorias_habilitadas_por_defecto: z
    .array(CategoriaSchema)
    .refine(
      (categorias) => new Set(categorias).size === categorias.length,
      'Categorías duplicadas',
    ),
  nota: z.string().optional(),
});
export type AlertasSaturacionConfig = z.infer<typeof AlertasSaturacionConfigSchema>;

export interface LoadAlertasSaturacionConfigOptions {
  readonly inputDir: string;
  readonly fileName?: string;
}

/** Lee y valida la configuración de alertas desde `input/`, confinando la ruta. */
export async function loadAlertasSaturacionConfig(
  options: LoadAlertasSaturacionConfigOptions,
): Promise<AlertasSaturacionConfig> {
  const filePath = resolveWithin(
    options.inputDir,
    options.fileName ?? DEFAULT_ALERTAS_SATURACION_FILE,
  );
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    throw new DomainValidationError(`No se pudo leer ${filePath}`, [], { cause: error });
  }
  return parseAlertasSaturacionConfig(raw, filePath);
}

export function parseAlertasSaturacionConfig(
  raw: string,
  source = 'alertas_saturacion',
): AlertasSaturacionConfig {
  let json: unknown;
  try {
    json = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error: unknown) {
    throw new DomainValidationError(`JSON inválido en ${source}`, [], { cause: error });
  }
  const result = AlertasSaturacionConfigSchema.safeParse(json);
  if (!result.success) {
    throw new DomainValidationError(`Esquema inválido en ${source}`, formatZodIssues(result.error));
  }
  return result.data;
}
