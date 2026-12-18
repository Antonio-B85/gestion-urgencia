import { type Categoria, type Paciente, toNumeroCategoria } from '../domain/index.js';

/** Paciente triado y aún esperando: el único que forma parte de `MAIN_QUEUE`. */
export type PacienteEnCola = Paciente & {
  readonly categoria_triage: Categoria;
  readonly triage_at: string;
};

/** Pertenece a `MAIN_QUEUE`: triado y en `en_espera` o `pendiente_de_box`. */
export function estaEnCola(paciente: Paciente): paciente is PacienteEnCola {
  const esperando = paciente.estado === 'en_espera' || paciente.estado === 'pendiente_de_box';
  return esperando && paciente.categoria_triage !== undefined && paciente.triage_at !== undefined;
}

/** Categoría vigente: la escalada si hubo escalamiento, si no la de triage. */
export function categoriaEfectiva(paciente: PacienteEnCola): Categoria {
  return paciente.escalamiento?.categoria_efectiva ?? paciente.categoria_triage;
}

/**
 * Comparador `R3`: menor categoría efectiva primero; a igual categoría, mayor espera
 * (triage más antiguo) primero. `llegada_at` y `paciente_id` solo desempatan de forma
 * determinista.
 */
export function compararR3(a: PacienteEnCola, b: PacienteEnCola): number {
  return (
    toNumeroCategoria(categoriaEfectiva(a)) - toNumeroCategoria(categoriaEfectiva(b)) ||
    Date.parse(a.triage_at) - Date.parse(b.triage_at) ||
    Date.parse(a.llegada_at) - Date.parse(b.llegada_at) ||
    a.paciente_id.localeCompare(b.paciente_id)
  );
}

export function ordenarR3(pacientes: readonly Paciente[]): PacienteEnCola[] {
  return pacientes.filter(estaEnCola).sort(compararR3);
}
