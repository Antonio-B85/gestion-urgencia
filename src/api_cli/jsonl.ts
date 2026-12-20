import { HttpValidationError } from './errors.js';

/** Content-Type de texto que `POST /api/eventos/lote` interpreta como JSONL crudo. */
export const TIPOS_JSONL = ['text/plain', 'application/x-ndjson'] as const;

const BOM = '\uFEFF';
const MENSAJE = 'JSONL inválido';

/**
 * Convierte un cuerpo JSONL (una línea JSON por evento) en `{ eventos }`, la forma que ya
 * valida `LoteBodySchema`. Ignora líneas en blanco; ante una línea mal formada informa solo
 * su número (nunca el contenido ni el mensaje de `SyntaxError`).
 */
export function parsearLoteJsonl(texto: string): { eventos: unknown[] } {
  const limpio = texto.startsWith(BOM) ? texto.slice(BOM.length) : texto;
  const eventos: unknown[] = [];
  limpio.split(/\r?\n/).forEach((linea, indice) => {
    if (linea.trim() === '') {
      return;
    }
    eventos.push(parsearLinea(linea, indice + 1));
  });
  if (eventos.length === 0) {
    throw new HttpValidationError(MENSAJE, ['El cuerpo no contiene eventos']);
  }
  return { eventos };
}

function parsearLinea(linea: string, numero: number): unknown {
  try {
    const valor: unknown = JSON.parse(linea);
    return valor;
  } catch {
    throw new HttpValidationError(MENSAJE, [`Línea ${String(numero)}: JSON mal formado`]);
  }
}
