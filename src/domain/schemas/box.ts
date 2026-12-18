import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { DomainValidationError, formatZodIssues } from '../errors.js';
import { resolveWithin } from '../security/safe-path.js';

export const DEFAULT_BOXES_FILE = 'boxes.json';

export const BoxIdSchema = z.string().min(1);

/** Esquema de `input/boxes.json`: inventario ordenado (el orden define el despacho). */
export const BoxesConfigSchema = z
  .strictObject({
    boxes: z.array(z.strictObject({ box_id: BoxIdSchema })).min(1),
    nota: z.string().optional(),
  })
  .superRefine((config, ctx) => {
    const ids = config.boxes.map((box) => box.box_id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', path: ['boxes'], message: 'box_id duplicado' });
    }
  });
export type BoxesConfig = z.infer<typeof BoxesConfigSchema>;

export const ESTADOS_BOX = ['libre', 'ocupado'] as const;
export const EstadoBoxSchema = z.enum(ESTADOS_BOX);
export type EstadoBox = z.infer<typeof EstadoBoxSchema>;

/** Estado operacional de un box: `ocupado` exige ocupante y desde cuándo; `libre`, ninguno. */
export const BoxStateSchema = z
  .strictObject({
    box_id: BoxIdSchema,
    estado: EstadoBoxSchema,
    paciente_id: z.string().min(1).optional(),
    ocupado_desde: z.iso.datetime().optional(),
  })
  .superRefine((box, ctx) => {
    const conOcupante = box.paciente_id !== undefined && box.ocupado_desde !== undefined;
    const sinOcupante = box.paciente_id === undefined && box.ocupado_desde === undefined;
    if (box.estado === 'ocupado' && !conOcupante) {
      ctx.addIssue({ code: 'custom', message: 'Box ocupado exige paciente_id y ocupado_desde' });
    }
    if (box.estado === 'libre' && !sinOcupante) {
      ctx.addIssue({ code: 'custom', message: 'Box libre no puede tener ocupante' });
    }
  });
export type BoxState = z.infer<typeof BoxStateSchema>;

export interface LoadBoxesConfigOptions {
  readonly inputDir: string;
  readonly fileName?: string;
}

/** Lee y valida el inventario de boxes desde `input/`, confinando la ruta al directorio. */
export async function loadBoxesConfig(options: LoadBoxesConfigOptions): Promise<BoxesConfig> {
  const filePath = resolveWithin(options.inputDir, options.fileName ?? DEFAULT_BOXES_FILE);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    throw new DomainValidationError(`No se pudo leer ${filePath}`, [], { cause: error });
  }
  return parseBoxesConfig(raw, filePath);
}

export function parseBoxesConfig(raw: string, source = 'boxes'): BoxesConfig {
  let json: unknown;
  try {
    json = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error: unknown) {
    throw new DomainValidationError(`JSON inválido en ${source}`, [], { cause: error });
  }
  const result = BoxesConfigSchema.safeParse(json);
  if (!result.success) {
    throw new DomainValidationError(`Esquema inválido en ${source}`, formatZodIssues(result.error));
  }
  return result.data;
}
