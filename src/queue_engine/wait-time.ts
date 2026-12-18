import { minutosEntre } from '../domain/index.js';
import type { PacienteEnCola } from './priority.js';

/** Minutos de espera desde el triage hasta `now` (unidad de `tiempos_objetivo.json`). */
export function minutosEspera(paciente: PacienteEnCola, now: Date): number {
  return minutosEntre(new Date(paciente.triage_at), now);
}
