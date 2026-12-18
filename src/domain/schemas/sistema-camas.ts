import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { DomainValidationError, formatZodIssues } from '../errors.js';
import { resolveWithin } from '../security/safe-path.js';

export const DEFAULT_SISTEMA_CAMAS_FILE = 'sistema_camas.json';

const MsSchema = z.number().int().nonnegative();
const PositivoSchema = z.number().int().positive();

/** Esquema de `input/sistema_camas.json`: parámetros del conector y del simulador (`R5`). */
export const SistemaCamasConfigSchema = z.strictObject({
  conector: z.strictObject({
    timeout_ms: PositivoSchema,
    reintentos_max: z.number().int().nonnegative(),
  }),
  simulador: z
    .strictObject({
      puerto: z.number().int().min(0).max(65_535),
      latencia_min_ms: MsSchema,
      latencia_max_ms: MsSchema,
      fallos: z.strictObject({ uno_de_cada: PositivoSchema }),
      factor_modo_rapido: PositivoSchema,
      body_limit_bytes: PositivoSchema,
    })
    .refine((simulador) => simulador.latencia_min_ms <= simulador.latencia_max_ms, {
      error: 'latencia_min_ms no puede superar latencia_max_ms',
      path: ['latencia_min_ms'],
    }),
  nota: z.string().optional(),
});
export type SistemaCamasConfig = z.infer<typeof SistemaCamasConfigSchema>;

export interface LoadSistemaCamasConfigOptions {
  readonly inputDir: string;
  readonly fileName?: string;
}

/** Lee y valida la configuración del sistema de camas desde `input/`, confinando la ruta. */
export async function loadSistemaCamasConfig(
  options: LoadSistemaCamasConfigOptions,
): Promise<SistemaCamasConfig> {
  const filePath = resolveWithin(options.inputDir, options.fileName ?? DEFAULT_SISTEMA_CAMAS_FILE);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    throw new DomainValidationError(`No se pudo leer ${filePath}`, [], { cause: error });
  }
  return parseSistemaCamasConfig(raw, filePath);
}

export function parseSistemaCamasConfig(raw: string, source = 'sistema_camas'): SistemaCamasConfig {
  let json: unknown;
  try {
    json = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error: unknown) {
    throw new DomainValidationError(`JSON inválido en ${source}`, [], { cause: error });
  }
  const result = SistemaCamasConfigSchema.safeParse(json);
  if (!result.success) {
    throw new DomainValidationError(`Esquema inválido en ${source}`, formatZodIssues(result.error));
  }
  return result.data;
}
