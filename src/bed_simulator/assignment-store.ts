/** Asignación confirmada por el simulador de camas. */
export interface AsignacionCama {
  readonly paciente_id: string;
  readonly box: string;
  /** Primera clave con la que se asignó. */
  readonly clave: string;
  readonly asignado_at: string;
}

export type ResultadoAsignacionCama =
  | { readonly ok: true; readonly asignacion: AsignacionCama; readonly nueva: boolean }
  | { readonly ok: false; readonly codigo: 'CLAVE_EN_CONFLICTO' | 'SIN_BOX_LIBRE' };

export type ConsultaClave =
  | { readonly tipo: 'desconocida' }
  | { readonly tipo: 'mismo_paciente'; readonly asignacion: AsignacionCama }
  | { readonly tipo: 'otro_paciente' };

/**
 * Estado en memoria del simulador (`R5`):
 * - idempotencia por `clave` (misma clave + mismo paciente → mismo box);
 * - unicidad por paciente (un paciente nunca recibe dos boxes distintos);
 * - boxes libres en el orden del inventario (`input/boxes.json`).
 */
export class AlmacenAsignaciones {
  readonly #orden: readonly string[];
  readonly #porClave = new Map<string, AsignacionCama>();
  readonly #porPaciente = new Map<string, AsignacionCama>();
  readonly #ocupados = new Set<string>();

  constructor(boxIds: readonly string[]) {
    if (new Set(boxIds).size !== boxIds.length) {
      throw new RangeError('El inventario del simulador tiene box_id duplicados.');
    }
    this.#orden = [...boxIds];
  }

  consultarClave(pacienteId: string, clave: string): ConsultaClave {
    const previa = this.#porClave.get(clave);
    if (previa === undefined) {
      return { tipo: 'desconocida' };
    }
    return previa.paciente_id === pacienteId
      ? { tipo: 'mismo_paciente', asignacion: previa }
      : { tipo: 'otro_paciente' };
  }

  /** Confirma (o repite) la asignación; revalida clave y paciente en el momento de confirmar. */
  asignar(pacienteId: string, clave: string, at: string): ResultadoAsignacionCama {
    const consulta = this.consultarClave(pacienteId, clave);
    if (consulta.tipo === 'otro_paciente') {
      return { ok: false, codigo: 'CLAVE_EN_CONFLICTO' };
    }
    if (consulta.tipo === 'mismo_paciente') {
      return { ok: true, asignacion: consulta.asignacion, nueva: false };
    }
    const delPaciente = this.#porPaciente.get(pacienteId);
    if (delPaciente !== undefined) {
      this.#porClave.set(clave, delPaciente);
      return { ok: true, asignacion: delPaciente, nueva: false };
    }
    const box = this.#orden.find((boxId) => !this.#ocupados.has(boxId));
    if (box === undefined) {
      return { ok: false, codigo: 'SIN_BOX_LIBRE' };
    }
    const asignacion: AsignacionCama = { paciente_id: pacienteId, box, clave, asignado_at: at };
    this.#ocupados.add(box);
    this.#porClave.set(clave, asignacion);
    this.#porPaciente.set(pacienteId, asignacion);
    return { ok: true, asignacion, nueva: true };
  }

  /** Una entrada por paciente, en orden de asignación. */
  listar(): AsignacionCama[] {
    return [...this.#porPaciente.values()].map((asignacion) => ({ ...asignacion }));
  }

  boxesLibres(): string[] {
    return this.#orden.filter((boxId) => !this.#ocupados.has(boxId));
  }
}
