import type { BoxState } from '../domain/index.js';

/** Box sin ocupante. */
export function boxLibre(boxId: string): BoxState {
  return { box_id: boxId, estado: 'libre' };
}

/** Nuevo estado del box ocupado por `pacienteId` desde `at` (ISO); no muta la entrada. */
export function ocupar(box: BoxState, pacienteId: string, at: string): BoxState {
  return { box_id: box.box_id, estado: 'ocupado', paciente_id: pacienteId, ocupado_desde: at };
}

/** Nuevo estado del box sin ocupante; no muta la entrada. */
export function liberar(box: BoxState): BoxState {
  return boxLibre(box.box_id);
}

export function estaOcupadoPor(box: BoxState | undefined, pacienteId: string): boolean {
  return box?.estado === 'ocupado' && box.paciente_id === pacienteId;
}

/** Primer box libre según el orden del inventario (determinista). */
export function primerBoxLibre(
  boxes: readonly BoxState[],
  orden: readonly string[],
): BoxState | undefined {
  const libres = new Map(
    boxes.filter((box) => box.estado === 'libre').map((box) => [box.box_id, box]),
  );
  for (const boxId of orden) {
    const box = libres.get(boxId);
    if (box !== undefined) {
      return box;
    }
  }
  return undefined;
}

/** Ordena los boxes según el inventario; los ausentes del inventario van al final. */
export function ordenarSegunInventario(
  boxes: readonly BoxState[],
  orden: readonly string[],
): BoxState[] {
  const indice = (box: BoxState): number => {
    const i = orden.indexOf(box.box_id);
    return i === -1 ? orden.length : i;
  };
  return [...boxes].sort((a, b) => indice(a) - indice(b) || a.box_id.localeCompare(b.box_id));
}
