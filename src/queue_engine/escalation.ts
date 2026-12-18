import {
  type Categoria,
  categoriaSuperior,
  type Escalamiento,
  tiempoObjetivoMinutos,
  toNumeroCategoria,
} from '../domain/index.js';
import type { QueuePolicy } from './policy.js';
import type { PacienteEnCola } from './priority.js';
import { minutosEspera } from './wait-time.js';

/**
 * Escalamiento automático único (`CA2`), función pura.
 * Escala un nivel si la espera desde el triage supera `factor_umbral × objetivo`,
 * el paciente no fue escalado antes y la nueva categoría no supera `categoria_tope`.
 */
export function evaluarEscalamiento(
  paciente: PacienteEnCola,
  now: Date,
  policy: QueuePolicy,
): Escalamiento | null {
  if (paciente.escalamiento !== undefined) {
    return null;
  }
  const actual = paciente.categoria_triage;
  const destino = categoriaSuperior(actual);
  if (destino === null || superaTope(destino, policy)) {
    return null;
  }
  const objetivo = tiempoObjetivoMinutos(policy.tiempos, actual);
  const factor = policy.reglas.factor_umbral;
  const espera = minutosEspera(paciente, now);
  if (espera <= factor * objetivo) {
    return null;
  }
  return {
    categoria_efectiva: destino,
    at: now.toISOString(),
    motivo:
      `escalada de ${actual} a ${destino}: ` +
      `espera ${String(Math.floor(espera))} min > ${String(factor)} x ${String(objetivo)} min`,
  };
}

function superaTope(destino: Categoria, policy: QueuePolicy): boolean {
  return toNumeroCategoria(destino) < toNumeroCategoria(policy.reglas.categoria_tope);
}
