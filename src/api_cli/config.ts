import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { FechaHoraSchema, parseFechaHora, resolveWithin } from '../domain/index.js';
import { HttpValidationError } from './errors.js';
import { parsear } from './validation.js';

/** Raíz del proyecto (válida desde `src/api_cli` con tsx y desde `dist/api_cli`). */
export const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
export const INPUT_DIR = path.join(PROJECT_ROOT, 'input');
export const DATA_ROOT = path.join(PROJECT_ROOT, 'data');

/**
 * Instante de entrada: `YYYY-MM-DDTHH:mm` (formato de `eventos.jsonl`, tratado como UTC)
 * o ISO-8601 con zona (`2026-12-16T12:00:00Z`, `…-03:00`).
 */
export const InstanteEntradaSchema = z.union([
  FechaHoraSchema.transform((valor) => parseFechaHora(valor)),
  z.iso.datetime({ offset: true }).transform((valor) => new Date(valor)),
]);

const BooleanoTextoSchema = z.enum(['true', 'false']).transform((valor) => valor === 'true');

/** Variables de entorno del servidor (`main.ts`). */
export const EnvSchema = z
  .object({
    PORT: z.coerce.number().int().min(0).max(65_535).default(3000),
    HOST: z.string().min(1).default('127.0.0.1'),
    CLEAN_START: BooleanoTextoSchema.default(false),
    CLOCK_MODE: z.enum(['system', 'manual']).default('system'),
    CLOCK_INICIO: InstanteEntradaSchema.optional(),
    BED_SIMULATOR_URL: z.url({ protocol: /^https?$/ }).optional(),
    DATA_DIR: z.string().min(1).default('data'),
  })
  .refine((env) => env.CLOCK_MODE === 'system' || env.CLOCK_INICIO !== undefined, {
    error: 'CLOCK_MODE=manual requiere CLOCK_INICIO (YYYY-MM-DDTHH:mm o ISO-8601 con zona)',
    path: ['CLOCK_INICIO'],
  });
export type EnvConfig = z.infer<typeof EnvSchema>;

export function leerEnv(env: NodeJS.ProcessEnv): EnvConfig {
  return parsear(EnvSchema, env, 'Variables de entorno');
}

/** `--clean` por argumento o `CLEAN_START=true` por entorno. */
export function arranqueLimpio(argv: readonly string[], env: EnvConfig): boolean {
  return argv.includes('--clean') || env.CLEAN_START;
}

/** Ruta de datos confinada: sin argumento es la propia raíz; con argumento, dentro de ella. */
export function resolverDataDir(raiz: string, relativa?: string): string {
  return relativa === undefined ? path.resolve(raiz) : resolveWithin(raiz, relativa);
}

// --- CLI ----------------------------------------------------------------------------------

export const CliArgsSchema = z.strictObject({
  input: z.string().min(1).default('input/eventos.jsonl'),
  'data-dir': z.string().min(1).optional(),
  hasta: InstanteEntradaSchema.optional(),
  clean: z.boolean().default(false),
  json: z.boolean().default(false),
});
export type CliArgs = z.infer<typeof CliArgsSchema>;

/** Lee los argumentos del CLI (`parseArgs` estricto + Zod). */
export function leerArgsCli(argv: readonly string[]): CliArgs {
  let valores: Record<string, string | boolean | undefined>;
  try {
    valores = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        input: { type: 'string' },
        'data-dir': { type: 'string' },
        hasta: { type: 'string' },
        clean: { type: 'boolean' },
        json: { type: 'boolean' },
      },
    }).values;
  } catch (error: unknown) {
    const detalle = error instanceof Error ? error.message : 'argumentos inválidos';
    throw new HttpValidationError('Argumentos inválidos', [detalle]);
  }
  return parsear(CliArgsSchema, { ...valores }, 'Argumentos');
}
