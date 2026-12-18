import { z } from 'zod';
import { DomainValidationError } from '../errors.js';

export const CATEGORIAS = ['C1', 'C2', 'C3', 'C4', 'C5'] as const;

/** Categoría de triage en formato interno (`C1` más urgente … `C5` menos urgente). */
export const CategoriaSchema = z.enum(CATEGORIAS);
export type Categoria = z.infer<typeof CategoriaSchema>;

/** Categoría numérica tal como llega en `eventos.jsonl` y se expone en las salidas. */
export const CategoriaNumeroSchema = z.number().int().min(1).max(5);

export function toCategoria(numero: number): Categoria {
  const categoria = Number.isInteger(numero) ? CATEGORIAS[numero - 1] : undefined;
  if (categoria === undefined) {
    throw new DomainValidationError(`Categoría numérica fuera de rango: ${String(numero)}`);
  }
  return categoria;
}

export function toNumeroCategoria(categoria: Categoria): number {
  return CATEGORIAS.indexOf(categoria) + 1;
}

/** Categoría inmediatamente más urgente (`C5 → C4 … C2 → C1`); `null` para `C1`. */
export function categoriaSuperior(categoria: Categoria): Categoria | null {
  return CATEGORIAS[CATEGORIAS.indexOf(categoria) - 1] ?? null;
}
