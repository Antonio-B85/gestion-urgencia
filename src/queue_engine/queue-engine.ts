import type { AuditLogger } from '../audit/index.js';
import {
  type Clock,
  type EstadoPaciente,
  type Escalamiento,
  toNumeroCategoria,
} from '../domain/index.js';
import type { IStateRepository } from '../storage/index.js';
import { evaluarEscalamiento } from './escalation.js';
import type { QueuePolicy } from './policy.js';
import { categoriaEfectiva, ordenarR3, type PacienteEnCola } from './priority.js';
import { minutosEspera } from './wait-time.js';

export const MAIN_QUEUE = 'MAIN_QUEUE';
export const ESCALAMIENTO_EVENT_PREFIX = 'ESC-';

/** Fila de la cola ordenada ("quién sigue"); categorías en formato numérico 1–5. */
export interface QueueEntry {
  readonly posicion: number;
  readonly paciente_id: string;
  readonly estado: EstadoPaciente;
  readonly categoria_triage: number;
  readonly categoria_efectiva: number;
  readonly escalada: boolean;
  readonly motivo: string | null;
  readonly triage_at: string;
  readonly espera_minutos: number;
}

export interface EscalamientoAplicado {
  readonly paciente_id: string;
  readonly escalamiento: Escalamiento;
}

export interface QueueEngineOptions {
  readonly repo: IStateRepository;
  readonly audit: AuditLogger;
  readonly clock: Clock;
  readonly policy: QueuePolicy;
  readonly operatorId: string;
}

/** Motor de `MAIN_QUEUE`: vista ordenada por `R3` y escalamiento automático único (`CA2`). */
export class QueueEngine {
  readonly #repo: IStateRepository;
  readonly #audit: AuditLogger;
  readonly #clock: Clock;
  readonly #policy: QueuePolicy;
  readonly #operatorId: string;

  constructor(options: QueueEngineOptions) {
    this.#repo = options.repo;
    this.#audit = options.audit;
    this.#clock = options.clock;
    this.#policy = options.policy;
    this.#operatorId = options.operatorId;
  }

  /** Cola ordenada por `R3` (solo lectura, no aplica escalamientos). */
  getCola(): QueueEntry[] {
    const now = this.#clock.now();
    return ordenarR3(this.#repo.listPacientes()).map((paciente, index) =>
      toEntry(paciente, index + 1, now),
    );
  }

  /** Aplica los escalamientos vencidos, los audita y guarda en RAM (sin persistir). */
  async evaluarEscalamientos(): Promise<EscalamientoAplicado[]> {
    const now = this.#clock.now();
    const aplicados: EscalamientoAplicado[] = [];
    for (const paciente of ordenarR3(this.#repo.listPacientes())) {
      const escalamiento = evaluarEscalamiento(paciente, now, this.#policy);
      if (escalamiento !== null) {
        await this.#aplicar(paciente, escalamiento);
        aplicados.push({ paciente_id: paciente.paciente_id, escalamiento });
      }
    }
    return aplicados;
  }

  /** Evalúa escalamientos, persiste si hubo cambios y devuelve la cola reordenada. */
  async refrescarCola(): Promise<QueueEntry[]> {
    const aplicados = await this.evaluarEscalamientos();
    if (aplicados.length > 0) {
      await this.#repo.persist();
    }
    return this.getCola();
  }

  async #aplicar(paciente: PacienteEnCola, escalamiento: Escalamiento): Promise<void> {
    this.#repo.savePaciente({ ...paciente, escalamiento });
    await this.#audit.append({
      operator_id: this.#operatorId,
      event_id: `${ESCALAMIENTO_EVENT_PREFIX}${paciente.paciente_id}`,
      queue: MAIN_QUEUE,
      action: 'ESCALAMIENTO',
      details: { new_state: paciente.estado, notes: escalamiento.motivo },
    });
  }
}

function toEntry(paciente: PacienteEnCola, posicion: number, now: Date): QueueEntry {
  return {
    posicion,
    paciente_id: paciente.paciente_id,
    estado: paciente.estado,
    categoria_triage: toNumeroCategoria(paciente.categoria_triage),
    categoria_efectiva: toNumeroCategoria(categoriaEfectiva(paciente)),
    escalada: paciente.escalamiento !== undefined,
    motivo: paciente.escalamiento?.motivo ?? null,
    triage_at: paciente.triage_at,
    espera_minutos: Math.floor(minutosEspera(paciente, now)),
  };
}
