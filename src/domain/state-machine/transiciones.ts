import {
  type AccionTransicion,
  DomainTransitionError,
  DomainValidationError,
  type TransitionRejectReason,
} from '../errors.js';
import { toCategoria } from '../schemas/categoria.js';
import type { EventoClinico } from '../schemas/evento-clinico.js';
import { parseFechaHora } from '../schemas/fecha-hora.js';
import type { EstadoPaciente, Paciente, TipoEgreso } from '../schemas/paciente.js';

export type TransitionResult =
  | {
      readonly ok: true;
      readonly paciente: Paciente;
      readonly desde: EstadoPaciente | null;
      readonly hacia: EstadoPaciente;
    }
  | { readonly ok: false; readonly error: DomainTransitionError };

export interface TransitionSuccess {
  readonly paciente: Paciente;
  readonly desde: EstadoPaciente | null;
  readonly hacia: EstadoPaciente;
}

/** Comando interno (no proviene de `eventos.jsonl`), usado por la asignación de box. */
export interface ComandoInterno {
  readonly event_id: string;
  readonly at: Date;
}

interface Contexto {
  readonly event_id: string;
  readonly paciente_id: string;
  readonly accion: AccionTransicion;
  readonly paciente: Paciente | undefined;
}

/**
 * Aplica un evento clínico sobre el estado actual del paciente (función pura).
 * Nunca muta `paciente`; devuelve un nuevo objeto o un rechazo tipado (`CA4`).
 */
export function aplicarEvento(
  paciente: Paciente | undefined,
  evento: EventoClinico,
): TransitionResult {
  assertMismoPaciente(paciente, evento.paciente_id);
  const ctx: Contexto = {
    event_id: evento.event_id,
    paciente_id: evento.paciente_id,
    accion: evento.tipo,
    paciente,
  };
  const at = parseFechaHora(evento.fecha_hora).toISOString();

  if (paciente === undefined) {
    return evento.tipo === 'llegada'
      ? ok(null, nuevoPaciente(evento.paciente_id, at))
      : rechazo(ctx, 'PACIENTE_INEXISTENTE');
  }
  const comun = validarComun(ctx, paciente, at);
  if (comun !== null) {
    return comun;
  }

  switch (evento.tipo) {
    case 'llegada':
      return rechazo(ctx, 'LLEGADA_DUPLICADA');
    case 'triage':
      return aplicarTriage(ctx, paciente, evento.categoria, at);
    case 'inicio_atencion':
      return aplicarInicioAtencion(ctx, paciente, evento.box, at);
    case 'alta':
    case 'hospitalizacion':
      return aplicarEgreso(ctx, paciente, evento.tipo, at);
  }
}

/** Variante que lanza `DomainTransitionError` en lugar de devolver el rechazo. */
export function aplicarEventoOrThrow(
  paciente: Paciente | undefined,
  evento: EventoClinico,
): TransitionSuccess {
  return unwrap(aplicarEvento(paciente, evento));
}

/** `en_espera` (triado) → `pendiente_de_box` al solicitar box al sistema de camas. */
export function solicitarBox(paciente: Paciente, comando: ComandoInterno): TransitionResult {
  const ctx = contextoComando(paciente, comando, 'solicitar_box');
  const at = comando.at.toISOString();
  const comun = validarComun(ctx, paciente, at);
  if (comun !== null) {
    return comun;
  }
  if (paciente.categoria_triage === undefined) {
    return rechazo(ctx, 'SIN_TRIAGE');
  }
  if (paciente.estado === 'pendiente_de_box') {
    return rechazo(ctx, 'BOX_YA_SOLICITADO');
  }
  if (paciente.estado !== 'en_espera') {
    return rechazo(ctx, 'ATENCION_DUPLICADA');
  }
  return ok(paciente.estado, { ...paciente, estado: 'pendiente_de_box', ultimo_evento_at: at });
}

/** `pendiente_de_box` → `en_espera` cuando la asignación de box falla definitivamente. */
export function revertirSolicitudBox(
  paciente: Paciente,
  comando: ComandoInterno,
): TransitionResult {
  const ctx = contextoComando(paciente, comando, 'revertir_solicitud_box');
  const at = comando.at.toISOString();
  const comun = validarComun(ctx, paciente, at);
  if (comun !== null) {
    return comun;
  }
  if (paciente.estado !== 'pendiente_de_box') {
    return rechazo(ctx, 'SIN_SOLICITUD_BOX');
  }
  return ok(paciente.estado, { ...paciente, estado: 'en_espera', ultimo_evento_at: at });
}

/** Comando interno de asignación de box (despacho o asignación explícita). */
export interface ComandoAsignarBox extends ComandoInterno {
  readonly box: string;
}

/**
 * `en_espera` (triado) → `en_atencion` con el box asignado por el sistema.
 * Un paciente en `pendiente_de_box` pertenece al flujo del sistema de camas (`R5`).
 */
export function asignarBox(paciente: Paciente, comando: ComandoAsignarBox): TransitionResult {
  const ctx = contextoComando(paciente, comando, 'asignar_box');
  const at = comando.at.toISOString();
  const comun = validarComun(ctx, paciente, at);
  if (comun !== null) {
    return comun;
  }
  if (paciente.estado === 'pendiente_de_box') {
    return rechazo(ctx, 'BOX_EN_TRAMITE');
  }
  return aplicarInicioAtencion(ctx, paciente, comando.box, at);
}

/**
 * `pendiente_de_box` → `en_atencion` con el box confirmado por el sistema de camas (`R5`/`CA5`).
 * Solo aplica a un paciente cuya solicitud de box está en trámite.
 */
export function confirmarAsignacionBox(
  paciente: Paciente,
  comando: ComandoAsignarBox,
): TransitionResult {
  const ctx = contextoComando(paciente, comando, 'confirmar_asignacion_box');
  const at = comando.at.toISOString();
  const comun = validarComun(ctx, paciente, at);
  if (comun !== null) {
    return comun;
  }
  if (paciente.estado !== 'pendiente_de_box') {
    return rechazo(ctx, 'SIN_SOLICITUD_BOX');
  }
  return aplicarInicioAtencion(ctx, paciente, comando.box, at);
}

export function unwrap(result: TransitionResult): TransitionSuccess {
  if (!result.ok) {
    throw result.error;
  }
  return { paciente: result.paciente, desde: result.desde, hacia: result.hacia };
}

function aplicarTriage(
  ctx: Contexto,
  paciente: Paciente,
  categoria: number,
  at: string,
): TransitionResult {
  if (paciente.estado !== 'en_espera' || paciente.categoria_triage !== undefined) {
    return rechazo(ctx, 'TRIAGE_REPETIDO');
  }
  return ok(paciente.estado, {
    ...paciente,
    categoria_triage: toCategoria(categoria),
    triage_at: at,
    ultimo_evento_at: at,
  });
}

function aplicarInicioAtencion(
  ctx: Contexto,
  paciente: Paciente,
  box: string,
  at: string,
): TransitionResult {
  if (paciente.categoria_triage === undefined) {
    return rechazo(ctx, 'SIN_TRIAGE');
  }
  if (paciente.estado === 'en_atencion') {
    return rechazo(ctx, 'ATENCION_DUPLICADA');
  }
  return ok(paciente.estado, {
    ...paciente,
    estado: 'en_atencion',
    atencion_at: at,
    box,
    ultimo_evento_at: at,
  });
}

function aplicarEgreso(
  ctx: Contexto,
  paciente: Paciente,
  tipoEgreso: TipoEgreso,
  at: string,
): TransitionResult {
  if (paciente.categoria_triage === undefined) {
    return rechazo(ctx, 'SIN_TRIAGE');
  }
  if (paciente.estado !== 'en_atencion') {
    return rechazo(ctx, 'SIN_ATENCION');
  }
  return ok(paciente.estado, {
    ...paciente,
    estado: 'de_alta',
    egreso_at: at,
    tipo_egreso: tipoEgreso,
    ultimo_evento_at: at,
  });
}

/** Reglas que aplican a cualquier evento sobre un paciente existente. */
function validarComun(ctx: Contexto, paciente: Paciente, at: string): TransitionResult | null {
  if (paciente.estado === 'de_alta') {
    return rechazo(ctx, 'PACIENTE_DE_ALTA');
  }
  if (Date.parse(at) < Date.parse(paciente.ultimo_evento_at)) {
    return rechazo(ctx, 'FECHA_ANTERIOR');
  }
  return null;
}

function nuevoPaciente(pacienteId: string, at: string): Paciente {
  return { paciente_id: pacienteId, estado: 'en_espera', llegada_at: at, ultimo_evento_at: at };
}

function contextoComando(
  paciente: Paciente,
  comando: ComandoInterno,
  accion: AccionTransicion,
): Contexto {
  if (Number.isNaN(comando.at.getTime())) {
    throw new DomainValidationError(`Fecha inválida en comando ${comando.event_id}`);
  }
  return { event_id: comando.event_id, paciente_id: paciente.paciente_id, accion, paciente };
}

function assertMismoPaciente(paciente: Paciente | undefined, pacienteId: string): void {
  if (paciente !== undefined && paciente.paciente_id !== pacienteId) {
    throw new DomainValidationError(
      `El evento de ${pacienteId} no corresponde al paciente ${paciente.paciente_id}`,
    );
  }
}

function ok(desde: EstadoPaciente | null, paciente: Paciente): TransitionResult {
  return { ok: true, paciente, desde, hacia: paciente.estado };
}

function rechazo(ctx: Contexto, reason: TransitionRejectReason): TransitionResult {
  return {
    ok: false,
    error: new DomainTransitionError({
      event_id: ctx.event_id,
      paciente_id: ctx.paciente_id,
      estado_actual: ctx.paciente?.estado ?? null,
      tipo_evento: ctx.accion,
      reason,
    }),
  };
}
