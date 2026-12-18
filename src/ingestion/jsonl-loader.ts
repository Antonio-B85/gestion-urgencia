import { readFile } from 'node:fs/promises';
import { resolveWithin } from '../domain/index.js';
import { IngestionReadError } from './errors.js';

export const DEFAULT_EVENTOS_FILE = 'eventos.jsonl';

export interface LoadEventosJsonlOptions {
  readonly inputDir: string;
  readonly fileName?: string;
}

/**
 * Lee `input/eventos.jsonl` (ruta confinada a `inputDir`) y devuelve las líneas no vacías
 * sin interpretar: la validación (JSON + Zod) ocurre en el servicio de ingesta, de modo
 * que una línea corrupta se reporta sin abortar el lote.
 */
export async function loadEventosJsonl(options: LoadEventosJsonlOptions): Promise<string[]> {
  const filePath = resolveWithin(options.inputDir, options.fileName ?? DEFAULT_EVENTOS_FILE);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    throw new IngestionReadError(`No se pudo leer ${filePath}`, { cause: error });
  }
  return raw
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '');
}
