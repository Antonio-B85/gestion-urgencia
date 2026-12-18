import { z } from 'zod';
import type { AuditDetails, AuditLogger } from '../audit/index.js';
import type { BoxCommandOutcome, ColaDespacho } from '../box_manager/index.js';
import {
  type Clock,
  DomainValidationError,
  formatZodIssues,
  type Paciente,
  revertirSolicitudBox,
  solicitarBox,
} from '../domain/index.js';
import { MAIN_QUEUE } from '../queue_engine/index.js';
import type { IStateRepository } from '../storage/index.js';
import type { ClienteCamas } from './bed-client.js';
import { BedClientError, type BedClientErrorKind, type MetricasIntento } from './errors.js';
import { claveIdempotencia } from './idempotency.js';
import { formatearMetricas, MetricasCamas, type MetricasCamasSnapshot } from './metrics.js';

export const SOLICITUD_EVENT_PREFIX = 'SOL-';
export const ASIGNACION_REMOTA_EVENT_PREFIX = 'ASG-';
export const CAMAS_EVENT_PREFIX = 'CAM-';
export const R6_PREFIX = 'R6_CONTINGENCIA';

/** Puerto hacia `BoxManager` para reflejar localmente el box confirmado por camas. */
export interface ConfirmadorBoxes {
  confirmarAsignacionRemota(input: {
    readonly paciente_id: string;
    readonly box_id: string;
    readonly event_id: string;
    readonly detalle?: string;
  }): Promise<BoxCommandOutcome>;
}

export type BedAllocationOutcome =
  | {
      readonly resultado: 'asignado';
      readonly paciente_id: string;
      readonly event_id: string;
      readonly box: string;
      readonly metricas: MetricasIntento;
    }
  | {
      readonly resultado: 'contingencia';
      readonly paciente_id: string;
      readonly event_id: string;
      readonly motivo: BedClientErrorKind;
      readonly metricas: MetricasIntento;
    }
  | {
      readonly resultado: 'rechazado';
      readonly paciente_id: string;
      readonly event_id: string;
      readonly reason: string;
      readonly mensaje: string;
      readonly metricas: MetricasIntento | null;
    };

type Rechazo = Extract<BedAllocationOutcome, { resultado: 'rechazado' }>;

export interface BedAllocatorOptions {
  readonly repo: IStateRepository;
  readonly audit: AuditLogger;
  readonly clock: Clock;
  readonly cliente: ClienteCamas;
  readonly boxes: ConfirmadorBoxes;
  readonly cola: ColaDespacho;
  readonly operatorId: string;
}

const PacienteIdSchema = z.string().min(1).max(128);

type CamasAuditAction = 'BOX_SOLICITADO' | 'BOX_FALLIDO' | 'BOX_RECHAZADO';

/**
 * Orquestador de la asignación remota de box (`R5`, `R6`, `CA4`–`CA6`):
 * 1. `en_espera → pendiente_de_box`, auditado y persistido antes de la red;
 * 2. llamada idempotente al sistema de camas;
 * 3A. éxito → `en_atencion` vía `BoxManager`;
 * 3B. reintentos agotados → sigue `pendiente_de_box` en `MAIN_QUEUE` + alerta `R6`.
 */
export class BedAllocator {
  readonly #repo: IStateRepository;
  readonly #audit: AuditLogger;
  readonly #clock: Clock;
  readonly #cliente: ClienteCamas;
  readonly #boxes: ConfirmadorBoxes;
  readonly #cola: ColaDespacho;
  readonly #operatorId: string;
  readonly #metricas = new MetricasCamas();
  readonly #candados = new Map<string, Promise<unknown>>();

  constructor(options: BedAllocatorOptions) {
    this.#repo = options.repo;
    this.#audit = options.audit;
    this.#clock = options.clock;
    this.#cliente = options.cliente;
    this.#boxes = options.boxes;
    this.#cola = options.cola;
    this.#operatorId = options.operatorId;
  }

  /** Solicita box para un paciente; serializado por paciente para no duplicar envíos. */
  solicitarBox(rawPacienteId: unknown): Promise<BedAllocationOutcome> {
    const parsed = PacienteIdSchema.safeParse(rawPacienteId);
    if (!parsed.success) {
      return Promise.reject(
        new DomainValidationError('paciente_id inválido', formatZodIssues(parsed.error)),
      );
    }
    const pacienteId = parsed.data;
    return this.#porPaciente(pacienteId, () => this.#procesar(pacienteId));
  }

  /**
   * Reprocesa los pacientes `pendiente_de_box` en el orden exacto de `MAIN_QUEUE` (`R3`),
   * tal como lo entrega `refrescarCola()`. Se detiene ante la primera contingencia.
   */
  async reprocesarPendientes(): Promise<BedAllocationOutcome[]> {
    const cola = await this.#cola.refrescarCola();
    const pendientes = cola
      .filter((entry) => entry.estado === 'pendiente_de_box')
      .map((entry) => entry.paciente_id);
    const resultados: BedAllocationOutcome[] = [];
    for (const pacienteId of pendientes) {
      const resultado = await this.solicitarBox(pacienteId);
      resultados.push(resultado);
      if (resultado.resultado === 'contingencia') {
        break;
      }
    }
    return resultados;
  }

  getMetricas(): MetricasCamasSnapshot {
    return this.#metricas.snapshot();
  }

  async #procesar(pacienteId: string): Promise<BedAllocationOutcome> {
    const paciente = this.#repo.getPaciente(pacienteId);
    if (paciente === undefined) {
      return this.#rechazar(pacienteId, 'PACIENTE_INEXISTENTE', `${pacienteId} no existe`, null);
    }
    const enTramite = await this.#marcarPendiente(paciente);
    if (enTramite !== null) {
      return enTramite;
    }
    try {
      const remota = await this.#cliente.asignar(pacienteId, claveIdempotencia(pacienteId));
      return await this.#confirmar(pacienteId, remota.box, remota.metricas);
    } catch (error: unknown) {
      if (!(error instanceof BedClientError)) {
        throw error;
      }
      return error.kind === 'HTTP_4XX'
        ? this.#revertir(pacienteId, error)
        : this.#contingencia(pacienteId, error);
    }
  }

  /** Paso 1 (`CA4`): deja al paciente en `pendiente_de_box` y persiste antes de la red. */
  async #marcarPendiente(paciente: Paciente): Promise<Rechazo | null> {
    if (paciente.estado === 'pendiente_de_box') {
      return null;
    }
    const eventId = `${SOLICITUD_EVENT_PREFIX}${paciente.paciente_id}`;
    const result = solicitarBox(paciente, { event_id: eventId, at: this.#clock.now() });
    if (!result.ok) {
      return this.#rechazar(
        paciente.paciente_id,
        result.error.reason,
        result.error.message,
        null,
        eventId,
      );
    }
    this.#repo.savePaciente(result.paciente);
    await this.#log(eventId, 'BOX_SOLICITADO', {
      new_state: result.hacia,
      notes: `solicitud de box al sistema de camas para ${paciente.paciente_id} (clave ${claveIdempotencia(paciente.paciente_id)})`,
    });
    await this.#repo.persist();
    return null;
  }

  /** Paso 3A (`CA5`): refleja el box confirmado en el inventario local. */
  async #confirmar(
    pacienteId: string,
    box: string,
    metricas: MetricasIntento,
  ): Promise<BedAllocationOutcome> {
    const eventId = `${ASIGNACION_REMOTA_EVENT_PREFIX}${pacienteId}`;
    const outcome = await this.#boxes.confirmarAsignacionRemota({
      paciente_id: pacienteId,
      box_id: box,
      event_id: eventId,
      detalle: formatearMetricas(metricas),
    });
    if (outcome.resultado === 'rechazado') {
      this.#metricas.registrar('rechazado', metricas);
      return {
        resultado: 'rechazado',
        paciente_id: pacienteId,
        event_id: eventId,
        reason: outcome.reason,
        mensaje: outcome.mensaje,
        metricas,
      };
    }
    this.#metricas.registrar('asignado', metricas);
    return { resultado: 'asignado', paciente_id: pacienteId, event_id: eventId, box, metricas };
  }

  /** Paso 3B (`R6` / `CA6`): el paciente sigue `pendiente_de_box` en `MAIN_QUEUE`. */
  async #contingencia(pacienteId: string, error: BedClientError): Promise<BedAllocationOutcome> {
    const eventId = this.#eventIdCamas(pacienteId);
    this.#metricas.registrar('contingencia', error.metricas);
    await this.#log(eventId, 'BOX_FALLIDO', {
      assigned: false,
      new_state: 'pendiente_de_box',
      notes:
        `${R6_PREFIX}: sistema de camas sin respuesta para ${pacienteId} tras ` +
        `${String(error.metricas.intentos)} intentos (${error.kind}; ${formatearMetricas(error.metricas)}); ` +
        'queda pendiente_de_box en MAIN_QUEUE',
    });
    await this.#repo.persist();
    return {
      resultado: 'contingencia',
      paciente_id: pacienteId,
      event_id: eventId,
      motivo: error.kind,
      metricas: error.metricas,
    };
  }

  /** Rechazo definitivo (4xx): `pendiente_de_box → en_espera`, sin alerta `R6`. */
  async #revertir(pacienteId: string, error: BedClientError): Promise<BedAllocationOutcome> {
    const eventId = this.#eventIdCamas(pacienteId);
    const paciente = this.#repo.getPaciente(pacienteId);
    if (paciente !== undefined) {
      const result = revertirSolicitudBox(paciente, { event_id: eventId, at: this.#clock.now() });
      if (result.ok) {
        this.#repo.savePaciente(result.paciente);
      }
    }
    const reason = error.codigo ?? `HTTP_${String(error.status ?? 400)}`;
    const rechazo = await this.#rechazar(
      pacienteId,
      reason,
      error.message,
      error.metricas,
      eventId,
    );
    await this.#repo.persist();
    return rechazo;
  }

  async #rechazar(
    pacienteId: string,
    reason: string,
    mensaje: string,
    metricas: MetricasIntento | null,
    eventId = this.#eventIdCamas(pacienteId),
  ): Promise<Rechazo> {
    this.#metricas.registrar('rechazado', metricas);
    const estado = this.#repo.getPaciente(pacienteId)?.estado;
    await this.#log(eventId, 'BOX_RECHAZADO', {
      assigned: false,
      ...(estado === undefined ? {} : { new_state: estado }),
      notes: `${reason}: ${mensaje}${metricas === null ? '' : ` (${formatearMetricas(metricas)})`}`,
    });
    return {
      resultado: 'rechazado',
      paciente_id: pacienteId,
      event_id: eventId,
      reason,
      mensaje,
      metricas,
    };
  }

  #eventIdCamas(pacienteId: string): string {
    return `${CAMAS_EVENT_PREFIX}${pacienteId}-${this.#clock.now().toISOString()}`;
  }

  async #log(eventId: string, action: CamasAuditAction, details: AuditDetails): Promise<void> {
    await this.#audit.append({
      operator_id: this.#operatorId,
      event_id: eventId,
      queue: MAIN_QUEUE,
      action,
      details,
    });
  }

  /** Candado de promesas por paciente: evita envíos simultáneos duplicados. */
  #porPaciente<T>(pacienteId: string, operacion: () => Promise<T>): Promise<T> {
    const previo = this.#candados.get(pacienteId) ?? Promise.resolve();
    const run = previo.then(operacion);
    const cola = run.catch(() => undefined);
    this.#candados.set(pacienteId, cola);
    void cola.then(() => {
      if (this.#candados.get(pacienteId) === cola) {
        this.#candados.delete(pacienteId);
      }
    });
    return run;
  }
}
