import type { AuditDetails, AuditLogger } from '../audit/index.js';
import {
  aplicarEvento,
  type DomainTransitionError,
  type EstadoPaciente,
  type EventoClinico,
  type Paciente,
  parseFechaHora,
  type TransitionRejectReason,
} from '../domain/index.js';
import type { IStateRepository } from '../storage/index.js';
import { ordenarCronologicamente } from './chronological-sort.js';
import { extraerEventId, validarEvento } from './validation.js';

const QUEUE = 'MAIN_QUEUE';

/** Dependencia mínima hacia el motor de cola (evita acoplarse a `QueueEngine`). */
export interface Escalador {
  evaluarEscalamientos(): Promise<readonly unknown[]>;
}

/**
 * Puerto hacia la gestión de boxes (evita acoplarse a `BoxManager`). Se invoca solo con
 * eventos ya aceptados y nunca puede convertirlos en rechazos.
 */
export interface ObservadorBoxes {
  onEventoAceptado(evento: EventoClinico, paciente: Paciente): Promise<void>;
}

/**
 * Puerto hacia las alertas de saturación `R7` (evita acoplarse a `AlertManager`). Se invoca
 * después de evaluar escalamientos, para contar con la categoría vigente.
 */
export interface MonitorSaturacion {
  evaluarSaturacion(): Promise<readonly unknown[]>;
}

export type IngestOutcome =
  | {
      readonly resultado: 'aceptado';
      readonly event_id: string;
      readonly paciente_id: string;
      readonly estado: EstadoPaciente;
    }
  | { readonly resultado: 'duplicado'; readonly event_id: string }
  | {
      readonly resultado: 'rechazado';
      readonly event_id: string;
      readonly reason: TransitionRejectReason;
      readonly mensaje: string;
    }
  | { readonly resultado: 'invalido'; readonly event_id: string | null; readonly issues: string[] };

export type EventoInvalido = Extract<IngestOutcome, { resultado: 'invalido' }>;
export type EventoRechazado = Extract<IngestOutcome, { resultado: 'rechazado' }>;

export interface IngestReport {
  readonly recibidos: number;
  readonly fuera_de_corte: number;
  readonly aceptados: number;
  readonly duplicados: number;
  readonly rechazados: EventoRechazado[];
  readonly invalidos: EventoInvalido[];
  readonly escalamientos: number;
}

export interface IngestLoteOptions {
  /** Ignora (sin procesar ni marcar) los eventos con `fecha_hora` posterior a este instante. */
  readonly hasta?: Date;
}

export interface IngestionServiceOptions {
  readonly repo: IStateRepository;
  readonly audit: AuditLogger;
  readonly operatorId: string;
  readonly escalador?: Escalador;
  readonly boxes?: ObservadorBoxes;
  readonly saturacion?: MonitorSaturacion;
}

/** Pipeline de ingesta: validación Zod, idempotencia (`R1`), orden cronológico y `CA4`. */
export class IngestionService {
  readonly #repo: IStateRepository;
  readonly #audit: AuditLogger;
  readonly #operatorId: string;
  readonly #escalador: Escalador | undefined;
  readonly #boxes: ObservadorBoxes | undefined;
  readonly #saturacion: MonitorSaturacion | undefined;

  constructor(options: IngestionServiceOptions) {
    this.#repo = options.repo;
    this.#audit = options.audit;
    this.#operatorId = options.operatorId;
    this.#escalador = options.escalador;
    this.#boxes = options.boxes;
    this.#saturacion = options.saturacion;
  }

  /** Procesa un evento individual, evalúa escalamientos y persiste el snapshot. */
  async ingestarEvento(raw: unknown): Promise<IngestOutcome> {
    const validado = validarEvento(raw);
    const outcome = validado.ok
      ? await this.#procesarValidado(validado.evento)
      : await this.#registrarInvalido(raw, validado.error.issues);
    await this.#escalador?.evaluarEscalamientos();
    await this.#saturacion?.evaluarSaturacion();
    await this.#repo.persist();
    return outcome;
  }

  /** Procesa un lote ordenado cronológicamente y persiste una sola vez al final. */
  async ingestarLote(
    raws: readonly unknown[],
    options: IngestLoteOptions = {},
  ): Promise<IngestReport> {
    const validos: EventoClinico[] = [];
    const invalidos: EventoInvalido[] = [];
    for (const raw of raws) {
      const validado = validarEvento(raw);
      if (validado.ok) {
        validos.push(validado.evento);
      } else {
        invalidos.push(await this.#registrarInvalido(raw, validado.error.issues));
      }
    }
    const enCorte = validos.filter((evento) => dentroDeCorte(evento, options.hasta));
    const outcomes: IngestOutcome[] = [];
    for (const evento of ordenarCronologicamente(enCorte)) {
      outcomes.push(await this.#procesarValidado(evento));
    }
    const escalamientos = (await this.#escalador?.evaluarEscalamientos())?.length ?? 0;
    await this.#saturacion?.evaluarSaturacion();
    await this.#repo.persist();
    return buildReport(
      raws.length,
      validos.length - enCorte.length,
      outcomes,
      invalidos,
      escalamientos,
    );
  }

  async #procesarValidado(evento: EventoClinico): Promise<IngestOutcome> {
    if (this.#repo.isEventProcessed(evento.event_id)) {
      await this.#log(evento.event_id, 'EVENTO_DUPLICADO', {
        notes: `event_id ya procesado (${evento.tipo} ${evento.paciente_id})`,
      });
      return { resultado: 'duplicado', event_id: evento.event_id };
    }
    const result = aplicarEvento(this.#repo.getPaciente(evento.paciente_id), evento);
    if (!result.ok) {
      // CA4: el paciente no se muta, pero el event_id queda procesado para no reintentarlo.
      this.#repo.markEventProcessed(evento.event_id);
      return this.#registrarRechazo(result.error);
    }
    this.#repo.savePaciente(result.paciente);
    this.#repo.markEventProcessed(evento.event_id);
    await this.#log(evento.event_id, 'EVENTO_ACEPTADO', {
      new_state: result.hacia,
      ...(evento.tipo === 'inicio_atencion' ? { box: evento.box } : {}),
      notes: `${evento.tipo} ${evento.paciente_id}`,
    });
    await this.#boxes?.onEventoAceptado(evento, result.paciente);
    return {
      resultado: 'aceptado',
      event_id: evento.event_id,
      paciente_id: evento.paciente_id,
      estado: result.hacia,
    };
  }

  async #registrarRechazo(error: DomainTransitionError): Promise<EventoRechazado> {
    await this.#log(error.event_id, 'EVENTO_RECHAZADO', {
      notes: `${error.reason}: ${error.message}`,
    });
    return {
      resultado: 'rechazado',
      event_id: error.event_id,
      reason: error.reason,
      mensaje: error.message,
    };
  }

  async #registrarInvalido(raw: unknown, issues: readonly string[]): Promise<EventoInvalido> {
    const eventId = extraerEventId(raw);
    if (eventId !== null) {
      await this.#log(eventId, 'EVENTO_RECHAZADO', {
        notes: `VALIDACION: ${issues.join('; ') || 'evento inválido'}`,
      });
    }
    return { resultado: 'invalido', event_id: eventId, issues: [...issues] };
  }

  async #log(
    eventId: string,
    action: 'EVENTO_ACEPTADO' | 'EVENTO_RECHAZADO' | 'EVENTO_DUPLICADO',
    details: AuditDetails,
  ): Promise<void> {
    await this.#audit.append({
      operator_id: this.#operatorId,
      event_id: eventId,
      queue: QUEUE,
      action,
      details,
    });
  }
}

function dentroDeCorte(evento: EventoClinico, hasta: Date | undefined): boolean {
  return hasta === undefined || parseFechaHora(evento.fecha_hora).getTime() <= hasta.getTime();
}

function buildReport(
  recibidos: number,
  fueraDeCorte: number,
  outcomes: readonly IngestOutcome[],
  invalidos: EventoInvalido[],
  escalamientos: number,
): IngestReport {
  return {
    recibidos,
    fuera_de_corte: fueraDeCorte,
    aceptados: outcomes.filter((o) => o.resultado === 'aceptado').length,
    duplicados: outcomes.filter((o) => o.resultado === 'duplicado').length,
    rechazados: outcomes.filter((o): o is EventoRechazado => o.resultado === 'rechazado'),
    invalidos,
    escalamientos,
  };
}
