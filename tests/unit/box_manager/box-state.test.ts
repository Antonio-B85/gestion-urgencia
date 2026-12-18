import { describe, expect, it } from 'vitest';
import {
  boxLibre,
  estaOcupadoPor,
  liberar,
  ocupar,
  ordenarSegunInventario,
  primerBoxLibre,
} from '../../../src/box_manager/index.js';

const at = '2026-12-16T08:00:00.000Z';

describe('box-state (funciones puras)', () => {
  it('ocupar y liberar no mutan la entrada', () => {
    const libre = boxLibre('BOX-1');
    const ocupado = ocupar(libre, 'PAC-1', at);
    expect(libre).toEqual({ box_id: 'BOX-1', estado: 'libre' });
    expect(ocupado).toEqual({
      box_id: 'BOX-1',
      estado: 'ocupado',
      paciente_id: 'PAC-1',
      ocupado_desde: at,
    });
    expect(liberar(ocupado)).toEqual(libre);
    expect(ocupado.estado).toBe('ocupado');
  });

  it('estaOcupadoPor distingue ocupante', () => {
    const ocupado = ocupar(boxLibre('BOX-1'), 'PAC-1', at);
    expect(estaOcupadoPor(ocupado, 'PAC-1')).toBe(true);
    expect(estaOcupadoPor(ocupado, 'PAC-2')).toBe(false);
    expect(estaOcupadoPor(boxLibre('BOX-1'), 'PAC-1')).toBe(false);
    expect(estaOcupadoPor(undefined, 'PAC-1')).toBe(false);
  });

  it('primerBoxLibre respeta el orden del inventario', () => {
    const boxes = [boxLibre('BOX-3'), ocupar(boxLibre('BOX-1'), 'PAC-1', at), boxLibre('BOX-2')];
    expect(primerBoxLibre(boxes, ['BOX-1', 'BOX-2', 'BOX-3'])?.box_id).toBe('BOX-2');
    expect(primerBoxLibre(boxes, ['BOX-3', 'BOX-2'])?.box_id).toBe('BOX-3');
    expect(primerBoxLibre([boxes[1] ?? boxLibre('X')], ['BOX-1'])).toBeUndefined();
  });

  it('ordenarSegunInventario deja los desconocidos al final', () => {
    const ordenados = ordenarSegunInventario(
      [boxLibre('Z'), boxLibre('BOX-2'), boxLibre('BOX-1')],
      ['BOX-1', 'BOX-2'],
    );
    expect(ordenados.map((box) => box.box_id)).toEqual(['BOX-1', 'BOX-2', 'Z']);
  });
});
