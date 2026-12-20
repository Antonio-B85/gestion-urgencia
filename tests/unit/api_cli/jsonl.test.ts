import { describe, expect, it } from 'vitest';
import { HttpValidationError } from '../../../src/api_cli/errors.js';
import { parsearLoteJsonl } from '../../../src/api_cli/jsonl.js';

function errorDe(fn: () => unknown): HttpValidationError {
  try {
    fn();
  } catch (error) {
    if (error instanceof HttpValidationError) {
      return error;
    }
    throw error;
  }
  throw new Error('Se esperaba HttpValidationError');
}

describe('parsearLoteJsonl', () => {
  it('convierte cada línea JSON en un evento y devuelve { eventos }', () => {
    expect(parsearLoteJsonl('{"a":1}\n{"b":2}')).toEqual({ eventos: [{ a: 1 }, { b: 2 }] });
  });

  it('admite BOM, CRLF, líneas en blanco y salto final', () => {
    const texto = '\uFEFF{"a":1}\r\n\r\n   \r\n{"b":2}\r\n';
    expect(parsearLoteJsonl(texto)).toEqual({ eventos: [{ a: 1 }, { b: 2 }] });
  });

  it('conserva valores no objeto para que la ingesta los reporte como inválidos', () => {
    expect(parsearLoteJsonl('42\n"x"')).toEqual({ eventos: [42, 'x'] });
  });

  it('informa el número de línea real ante JSON mal formado, sin filtrar su contenido', () => {
    const error = errorDe(() => parsearLoteJsonl('{"a":1}\n\n{"secreto": '));
    expect(error.message).toBe('JSONL inválido');
    expect(error.issues).toEqual(['Línea 3: JSON mal formado']);
    expect(JSON.stringify(error.issues)).not.toContain('secreto');
  });

  it.each(['', '   ', '\n\r\n  \n', '\uFEFF'])('rechaza un cuerpo sin eventos (%j)', (texto) => {
    expect(errorDe(() => parsearLoteJsonl(texto)).issues).toEqual([
      'El cuerpo no contiene eventos',
    ]);
  });
});
