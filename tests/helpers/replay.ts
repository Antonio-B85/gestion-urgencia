import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  aplicarEvento,
  type DomainTransitionError,
  type EventoClinico,
  type Paciente,
  parseEventoLinea,
} from '../../src/domain/index.js';
import { INPUT_DIR } from './paths.js';

export interface ReplayResult {
  readonly lineas: number;
  readonly duplicados: number;
  readonly rechazados: DomainTransitionError[];
  readonly pacientes: Map<string, Paciente>;
}

/** Lee y valida todas las líneas de `input/eventos.jsonl`. */
export async function loadEventos(): Promise<EventoClinico[]> {
  const raw = await readFile(path.join(INPUT_DIR, 'eventos.jsonl'), 'utf8');
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const result = parseEventoLinea(line);
      if (!result.ok) {
        throw result.error;
      }
      return result.evento;
    });
}

/**
 * Reproducción mínima para validar la máquina de estados contra el dataset:
 * filtra por corte, descarta duplicados por `event_id` y ordena de forma estable
 * por `fecha_hora`. No sustituye al módulo de ingesta de la Fase 2.
 */
export function replayHasta(eventos: readonly EventoClinico[], corte: string): ReplayResult {
  const hastaCorte = eventos.filter((evento) => evento.fecha_hora <= corte);
  const vistos = new Set<string>();
  const unicos: EventoClinico[] = [];
  for (const evento of hastaCorte) {
    if (!vistos.has(evento.event_id)) {
      vistos.add(evento.event_id);
      unicos.push(evento);
    }
  }
  const ordenados = [...unicos].sort((a, b) => a.fecha_hora.localeCompare(b.fecha_hora));

  const pacientes = new Map<string, Paciente>();
  const rechazados: DomainTransitionError[] = [];
  for (const evento of ordenados) {
    const result = aplicarEvento(pacientes.get(evento.paciente_id), evento);
    if (result.ok) {
      pacientes.set(evento.paciente_id, result.paciente);
    } else {
      rechazados.push(result.error);
    }
  }
  return {
    lineas: hastaCorte.length,
    duplicados: hastaCorte.length - unicos.length,
    rechazados,
    pacientes,
  };
}
