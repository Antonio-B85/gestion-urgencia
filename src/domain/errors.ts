import type { z } from 'zod';
import type { EstadoPaciente } from './schemas/paciente.js';
import type { TipoEvento } from './schemas/evento-clinico.js';

export type DomainErrorCode =
  'DOMAIN_VALIDATION' | 'DOMAIN_TRANSITION' | 'BOX_OPERATION' | 'PATH_SECURITY';

/** Base de todos los errores tipados del dominio. */
export abstract class DomainError extends Error {
  abstract readonly code: DomainErrorCode;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Dato externo o configuración que no cumple su esquema. */
export class DomainValidationError extends DomainError {
  readonly code = 'DOMAIN_VALIDATION';
  readonly issues: readonly string[];

  constructor(message: string, issues: readonly string[] = [], options?: ErrorOptions) {
    super(message, options);
    this.issues = issues;
  }
}

/** Motivos por los que la máquina de estados rechaza un evento o comando (`CA4`). */
export type TransitionRejectReason =
  | 'PACIENTE_INEXISTENTE'
  | 'LLEGADA_DUPLICADA'
  | 'TRIAGE_REPETIDO'
  | 'SIN_TRIAGE'
  | 'SIN_ATENCION'
  | 'ATENCION_DUPLICADA'
  | 'BOX_YA_SOLICITADO'
  | 'SIN_SOLICITUD_BOX'
  | 'BOX_EN_TRAMITE'
  | 'PACIENTE_DE_ALTA'
  | 'FECHA_ANTERIOR';

export type AccionTransicion =
  | TipoEvento
  | 'solicitar_box'
  | 'revertir_solicitud_box'
  | 'asignar_box'
  | 'confirmar_asignacion_box';

export interface DomainTransitionDetails {
  readonly event_id: string;
  readonly paciente_id: string;
  readonly estado_actual: EstadoPaciente | null;
  readonly tipo_evento: AccionTransicion;
  readonly reason: TransitionRejectReason;
}

/** Evento fuera de secuencia para el ciclo de vida del paciente. */
export class DomainTransitionError extends DomainError {
  readonly code = 'DOMAIN_TRANSITION';
  readonly event_id: string;
  readonly paciente_id: string;
  readonly estado_actual: EstadoPaciente | null;
  readonly tipo_evento: AccionTransicion;
  readonly reason: TransitionRejectReason;

  constructor(details: DomainTransitionDetails) {
    super(
      `Transición inválida (${details.reason}): '${details.tipo_evento}' para ${details.paciente_id} ` +
        `en estado '${details.estado_actual ?? 'inexistente'}' [${details.event_id}]`,
    );
    this.event_id = details.event_id;
    this.paciente_id = details.paciente_id;
    this.estado_actual = details.estado_actual;
    this.tipo_evento = details.tipo_evento;
    this.reason = details.reason;
  }
}

/** Motivos por los que un comando sobre boxes se rechaza sin mutar estado (`CA4`). */
export type BoxRejectReason =
  | 'BOX_INEXISTENTE'
  | 'BOX_OCUPADO'
  | 'BOX_YA_LIBRE'
  | 'BOX_DE_OTRO_PACIENTE'
  | 'PACIENTE_NO_EN_COLA'
  | 'SIN_BOX_LIBRE'
  | 'COLA_VACIA';

export interface BoxOperationDetails {
  readonly event_id: string;
  readonly reason: BoxRejectReason;
  readonly box_id?: string;
  readonly paciente_id?: string;
}

/** Comando de box inválido para el estado actual del inventario o de la cola. */
export class BoxOperationError extends DomainError {
  readonly code = 'BOX_OPERATION';
  readonly event_id: string;
  readonly reason: BoxRejectReason;
  readonly box_id: string | undefined;
  readonly paciente_id: string | undefined;

  constructor(details: BoxOperationDetails, message?: string) {
    super(
      message ??
        `Operación de box rechazada (${details.reason}): box ${details.box_id ?? '-'}, ` +
          `paciente ${details.paciente_id ?? '-'} [${details.event_id}]`,
    );
    this.event_id = details.event_id;
    this.reason = details.reason;
    this.box_id = details.box_id;
    this.paciente_id = details.paciente_id;
  }
}

/** Ruta que intenta escapar del directorio permitido. */
export class PathSecurityError extends DomainError {
  readonly code = 'PATH_SECURITY';
}

/** Convierte los issues de Zod en mensajes legibles `ruta: mensaje`. */
export function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const ruta = issue.path.map((segment) => String(segment)).join('.');
    return `${ruta === '' ? '(raíz)' : ruta}: ${issue.message}`;
  });
}
