import type { BoxState, Categoria, EstadoPaciente, Paciente } from '../domain/index.js';
import type { StateSnapshot } from './snapshot-schema.js';

export interface RestoreResult {
  readonly source: 'snapshot' | 'empty';
}

/** Contrato de estado desacoplado de los detalles de disco. */
export interface IStateRepository {
  getPaciente(pacienteId: string): Paciente | undefined;
  savePaciente(paciente: Paciente): void;
  listPacientes(estado?: EstadoPaciente): Paciente[];

  /** Idempotencia por `event_id` (`R1` / `CA3`). */
  isEventProcessed(eventId: string): boolean;
  markEventProcessed(eventId: string): void;

  /** Estado operacional de los boxes (Fase 3). */
  getBox(boxId: string): BoxState | undefined;
  saveBox(box: BoxState): void;
  deleteBox(boxId: string): void;
  listBoxes(): BoxState[];

  /** Última alerta de saturación enviada por categoría (`R7`). */
  getLastAlert(categoria: Categoria): string | undefined;
  setLastAlert(categoria: Categoria, value: string): void;

  toSnapshot(): StateSnapshot;
  persist(): Promise<void>;
  restore(): Promise<RestoreResult>;
}
