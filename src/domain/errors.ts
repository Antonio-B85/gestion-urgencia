import type { z } from 'zod';
import type { EstadoPaciente } from './schemas/paciente.js';
import type { TipoEvento } from './schemas/evento-clinico.js';

export type DomainErrorCode = 'DOMAIN_VALIDATION' | 'DOMAIN_TRANSITION' | 'PATH_SECURITY';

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
  | 'PACIENTE_DE_ALTA'
  | 'FECHA_ANTERIOR';

export type AccionTransicion = TipoEvento | 'solicitar_box' | 'revertir_solicitud_box';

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
