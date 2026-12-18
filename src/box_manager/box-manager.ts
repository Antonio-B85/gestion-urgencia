import type { AuditDetails, AuditLogger } from '../audit/index.js';
import {
  asignarBox,
  confirmarAsignacionBox,
  BoxOperationError,
  type BoxOperationDetails,
  type BoxesConfig,
  type BoxState,
  type Clock,
  type DomainTransitionError,
  DomainValidationError,
  type EventoClinico,
  type Paciente,
} from '../domain/index.js';
import type { ObservadorBoxes } from '../ingestion/index.js';
import { MAIN_QUEUE, type QueueEntry } from '../queue_engine/index.js';
import type { IStateRepository } from '../storage/index.js';
import {
  boxLibre,
  estaOcupadoPor,
  liberar,
  ocupar,
  ordenarSegunInventario,
  primerBoxLibre,
} from './box-state.js';
import {
  AsignarBoxInputSchema,
  type BoxCommandOutcome,
  type BoxCommandRechazo,
  ConfirmarAsignacionRemotaInputSchema,
  type InventarioSincronizado,
  LiberarBoxInputSchema,
  parseInput,
} from './commands.js';

export const ASIGNACION_EVENT_PREFIX = 'ASG-';
export const DESPACHO_EVENT_PREFIX = 'DSP-';
export const LIBERACION_EVENT_PREFIX = 'LIB-';

/** Dependencia mínima hacia el motor de cola (`QueueEngine` la cumple). */
export interface ColaDespacho {
  refrescarCola(): Promise<readonly QueueEntry[]>;
}

type BoxAuditAction = 'BOX_ASIGNADO' | 'BOX_LIBERADO' | 'BOX_CONFLICTO' | 'BOX_RECHAZADO';

export interface BoxManagerOptions {
  readonly repo: IStateRepository;
  readonly audit: AuditLogger;
  readonly clock: Clock;
  readonly queue: ColaDespacho;
  readonly config: BoxesConfig;
  readonly operatorId: string;
}

/**
 * Inventario y ciclo de vida de los boxes.
 * - Comandos del sistema (`asignarBox`, `despacharSiguiente`, `liberarBox`): estrictos (`CA4`).
 * - Eventos ya aceptados por la ingesta (`onEventoAceptado`): tolerantes, auditan conflictos.
 */
export class BoxManager implements ObservadorBoxes {
  readonly #repo: IStateRepository;
  readonly #audit: AuditLogger;
  readonly #clock: Clock;
  readonly #queue: ColaDespacho;
  readonly #orden: readonly string[];
  readonly #operatorId: string;
  #candado: Promise<void> = Promise.resolve();

  constructor(options: BoxManagerOptions) {
    this.#repo = options.repo;
    this.#audit = options.audit;
    this.#clock = options.clock;
    this.#queue = options.queue;
    this.#orden = options.config.boxes.map((box) => box.box_id);
    this.#operatorId = options.operatorId;
  }

  /** Boxes en el orden del inventario. */
  listarBoxes(): BoxState[] {
    return ordenarSegunInventario(this.#repo.listBoxes(), this.#orden);
  }

  /** Alinea el repositorio con `input/boxes.json` y persiste si hubo cambios. */
  sincronizarInventario(): Promise<InventarioSincronizado> {
    return this.#exclusivo(async () => {
      const creados = this.#orden.filter((boxId) => this.#repo.getBox(boxId) === undefined);
      const sobrantes = this.#repo.listBoxes().filter((box) => !this.#orden.includes(box.box_id));
      const ocupado = sobrantes.find((box) => box.estado === 'ocupado');
      if (ocupado !== undefined) {
        throw new DomainValidationError(
          `${ocupado.box_id} está ocupado por ${ocupado.paciente_id ?? '-'} y no figura en el inventario`,
        );
      }
      creados.forEach((boxId) => {
        this.#repo.saveBox(boxLibre(boxId));
      });
      sobrantes.forEach((box) => {
        this.#repo.deleteBox(box.box_id);
      });
      if (creados.length > 0 || sobrantes.length > 0) {
        await this.#repo.persist();
      }
      return { creados, eliminados: sobrantes.map((box) => box.box_id) };
    });
  }

  /** Asignación explícita de un box libre a un paciente de `MAIN_QUEUE` (estricta). */
  asignarBox(raw: unknown): Promise<BoxCommandOutcome> {
    return this.#exclusivo(() => {
      const input = parseInput(AsignarBoxInputSchema, raw, 'asignarBox');
      const eventId = `${ASIGNACION_EVENT_PREFIX}${input.paciente_id}`;
      const box = this.#repo.getBox(input.box_id);
      const paciente = this.#repo.getPaciente(input.paciente_id);
      if (box === undefined) {
        return this.#rechazarBox({ event_id: eventId, reason: 'BOX_INEXISTENTE', ...input });
      }
      if (box.estado !== 'libre') {
        return this.#rechazarBox({ event_id: eventId, reason: 'BOX_OCUPADO', ...input });
      }
      if (paciente === undefined) {
        return this.#rechazarBox({ event_id: eventId, reason: 'PACIENTE_NO_EN_COLA', ...input });
      }
      return this.#asignar(paciente, box, eventId);
    });
  }

  /** Despacha al primer paciente `en_espera` según `R3` hacia el primer box libre (estricto). */
  despacharSiguiente(): Promise<BoxCommandOutcome> {
    return this.#exclusivo(async () => {
      const cola = await this.#queue.refrescarCola();
      const eventId = `${DESPACHO_EVENT_PREFIX}${this.#clock.now().toISOString()}`;
      const siguiente = cola.find((entry) => entry.estado === 'en_espera');
      const paciente =
        siguiente === undefined ? undefined : this.#repo.getPaciente(siguiente.paciente_id);
      if (paciente === undefined) {
        return this.#rechazarBox({ event_id: eventId, reason: 'COLA_VACIA' });
      }
      const box = primerBoxLibre(this.#repo.listBoxes(), this.#orden);
      if (box === undefined) {
        return this.#rechazarBox({
          event_id: eventId,
          reason: 'SIN_BOX_LIBRE',
          paciente_id: paciente.paciente_id,
        });
      }
      return this.#asignar(paciente, box, `${ASIGNACION_EVENT_PREFIX}${paciente.paciente_id}`);
    });
  }

  /** Libera un box ocupado por el paciente indicado (estricto). */
  liberarBox(raw: unknown): Promise<BoxCommandOutcome> {
    return this.#exclusivo(async () => {
      const input = parseInput(LiberarBoxInputSchema, raw, 'liberarBox');
      const eventId = `${LIBERACION_EVENT_PREFIX}${input.box_id}-${this.#clock.now().toISOString()}`;
      const box = this.#repo.getBox(input.box_id);
      if (box === undefined) {
        return this.#rechazarBox({ event_id: eventId, reason: 'BOX_INEXISTENTE', ...input });
      }
      if (box.estado === 'libre') {
        return this.#rechazarBox({ event_id: eventId, reason: 'BOX_YA_LIBRE', ...input });
      }
      if (!estaOcupadoPor(box, input.paciente_id)) {
        return this.#rechazarBox({ event_id: eventId, reason: 'BOX_DE_OTRO_PACIENTE', ...input });
      }
      this.#repo.saveBox(liberar(box));
      await this.#log(eventId, 'BOX_LIBERADO', {
        box: box.box_id,
        notes: `liberación manual de ${box.box_id} (${input.paciente_id})`,
      });
      await this.#repo.persist();
      return { resultado: 'liberado', event_id: eventId, ...input };
    });
  }

  /**
   * Refleja localmente el box que confirmó el sistema de camas (`R5` / `CA5`).
   * El sistema de camas es la fuente de verdad: si el box estaba ocupado por otro paciente,
   * pasa al confirmado y se audita `BOX_CONFLICTO`. Sin mutación ante box o paciente inválidos.
   */
  confirmarAsignacionRemota(raw: unknown): Promise<BoxCommandOutcome> {
    return this.#exclusivo(async () => {
      const input = parseInput(
        ConfirmarAsignacionRemotaInputSchema,
        raw,
        'confirmarAsignacionRemota',
      );
      const { event_id: eventId, box_id: boxId, paciente_id: pacienteId } = input;
      const box = this.#repo.getBox(boxId);
      const paciente = this.#repo.getPaciente(pacienteId);
      if (box === undefined) {
        return this.#rechazarBox({
          event_id: eventId,
          reason: 'BOX_INEXISTENTE',
          box_id: boxId,
          paciente_id: pacienteId,
        });
      }
      if (paciente === undefined) {
        return this.#rechazarBox({
          event_id: eventId,
          reason: 'PACIENTE_NO_EN_COLA',
          box_id: boxId,
          paciente_id: pacienteId,
        });
      }
      const result = confirmarAsignacionBox(paciente, {
        event_id: eventId,
        at: this.#clock.now(),
        box: boxId,
      });
      if (!result.ok) {
        return this.#rechazo(result.error, boxId);
      }
      this.#repo.savePaciente(result.paciente);
      this.#repo.saveBox(ocupar(box, pacienteId, result.paciente.ultimo_evento_at));
      const sufijo = input.detalle === undefined ? '' : ` (${input.detalle})`;
      const conflicto = box.estado === 'ocupado' && box.paciente_id !== pacienteId;
      await this.#log(eventId, conflicto ? 'BOX_CONFLICTO' : 'BOX_ASIGNADO', {
        box: boxId,
        assigned: true,
        new_state: result.hacia,
        notes: conflicto
          ? `BOX_OCUPADO: ${boxId} ocupado por ${box.paciente_id ?? '-'}; reasignado a ${pacienteId} por el sistema de camas${sufijo}`
          : `${boxId} asignado a ${pacienteId} por el sistema de camas${sufijo}`,
      });
      await this.#repo.persist();
      return { resultado: 'asignado', event_id: eventId, box_id: boxId, paciente_id: pacienteId };
    });
  }

  /** Hook tolerante de la ingesta: los eventos aceptados son hechos y nunca se rechazan aquí. */
  onEventoAceptado(evento: EventoClinico, paciente: Paciente): Promise<void> {
    return this.#exclusivo(async () => {
      switch (evento.tipo) {
        case 'inicio_atencion':
          await this.#registrarOcupacion(evento.event_id, evento.box, paciente);
          return;
        case 'alta':
        case 'hospitalizacion':
          await this.#registrarEgreso(evento.event_id, paciente);
          return;
        case 'llegada':
        case 'triage':
          return;
      }
    });
  }

  async #asignar(paciente: Paciente, box: BoxState, eventId: string): Promise<BoxCommandOutcome> {
    const result = asignarBox(paciente, {
      event_id: eventId,
      at: this.#clock.now(),
      box: box.box_id,
    });
    if (!result.ok) {
      return this.#rechazo(result.error, box.box_id);
    }
    this.#repo.savePaciente(result.paciente);
    this.#repo.saveBox(ocupar(box, paciente.paciente_id, result.paciente.ultimo_evento_at));
    await this.#log(eventId, 'BOX_ASIGNADO', {
      box: box.box_id,
      assigned: true,
      new_state: result.hacia,
      notes: `${box.box_id} asignado a ${paciente.paciente_id}`,
    });
    await this.#repo.persist();
    return {
      resultado: 'asignado',
      event_id: eventId,
      box_id: box.box_id,
      paciente_id: paciente.paciente_id,
    };
  }

  async #registrarOcupacion(eventId: string, boxId: string, paciente: Paciente): Promise<void> {
    const box = this.#repo.getBox(boxId);
    const at = paciente.atencion_at ?? paciente.ultimo_evento_at;
    if (box === undefined) {
      await this.#log(eventId, 'BOX_CONFLICTO', {
        box: boxId,
        assigned: false,
        notes: `BOX_INEXISTENTE: ${boxId} no figura en el inventario (${paciente.paciente_id})`,
      });
      return;
    }
    this.#repo.saveBox(ocupar(box, paciente.paciente_id, at));
    if (box.estado === 'ocupado') {
      await this.#log(eventId, 'BOX_CONFLICTO', {
        box: boxId,
        assigned: true,
        new_state: paciente.estado,
        notes: `BOX_OCUPADO: ${boxId} ocupado por ${box.paciente_id ?? '-'}; se reasigna a ${paciente.paciente_id}`,
      });
      return;
    }
    await this.#log(eventId, 'BOX_ASIGNADO', {
      box: boxId,
      assigned: true,
      new_state: paciente.estado,
      notes: `${boxId} ocupado por ${paciente.paciente_id}`,
    });
  }

  async #registrarEgreso(eventId: string, paciente: Paciente): Promise<void> {
    const boxId = paciente.box;
    const box = boxId === undefined ? undefined : this.#repo.getBox(boxId);
    if (box === undefined || !estaOcupadoPor(box, paciente.paciente_id)) {
      await this.#log(eventId, 'BOX_CONFLICTO', {
        ...(boxId === undefined ? {} : { box: boxId }),
        new_state: paciente.estado,
        notes: `EGRESO_SIN_BOX: ${paciente.paciente_id} egresa sin ocupar ${boxId ?? 'ningún box'}`,
      });
      return;
    }
    this.#repo.saveBox(liberar(box));
    await this.#log(eventId, 'BOX_LIBERADO', {
      box: box.box_id,
      new_state: paciente.estado,
      notes: `${box.box_id} liberado por egreso de ${paciente.paciente_id}`,
    });
  }

  #rechazarBox(details: BoxOperationDetails): Promise<BoxCommandRechazo> {
    return this.#rechazo(new BoxOperationError(details), details.box_id);
  }

  async #rechazo(
    error: BoxOperationError | DomainTransitionError,
    boxId: string | undefined,
  ): Promise<BoxCommandRechazo> {
    await this.#log(error.event_id, 'BOX_RECHAZADO', {
      ...(boxId === undefined ? {} : { box: boxId }),
      assigned: false,
      notes: `${error.reason}: ${error.message}`,
    });
    return {
      resultado: 'rechazado',
      event_id: error.event_id,
      reason: error.reason,
      mensaje: error.message,
      error,
    };
  }

  async #log(eventId: string, action: BoxAuditAction, details: AuditDetails): Promise<void> {
    await this.#audit.append({
      operator_id: this.#operatorId,
      event_id: eventId,
      queue: MAIN_QUEUE,
      action,
      details,
    });
  }

  /** Serializa operaciones para que dos comandos simultáneos no tomen el mismo box. */
  #exclusivo<T>(operacion: () => Promise<T>): Promise<T> {
    const run = this.#candado.then(operacion);
    this.#candado = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
