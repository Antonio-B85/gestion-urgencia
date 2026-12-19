import { TIPOS_EVENTO } from '../domain/index.js';
import type { AuditEntry } from './schema.js';

/**
 * Correlación paciente ↔ registro de auditoría sin `paciente_id` en el esquema.
 *
 * Los formatos de `event_id` y de `details.notes` los escriben los módulos productores
 * (`ingestion`, `queue_engine`, `box_manager`, `bed_allocator`). Formato y parser se cambian
 * juntos: `tests/unit/audit/correlation.test.ts` verifica que estas constantes coinciden con
 * las exportadas por cada productor (no se importan aquí para no crear ciclos).
 */
export const AUDIT_EVENT_PREFIXES = {
  escalamiento: 'ESC-',
  solicitud: 'SOL-',
  asignacion: 'ASG-',
  camas: 'CAM-',
  despacho: 'DSP-',
  liberacion: 'LIB-',
} as const;

/** Prefijo de `details.notes` de las contingencias `R6` (`BOX_FALLIDO`). */
export const R6_NOTE_PREFIX = 'R6_CONTINGENCIA';

/** Prefijo de `details.notes` de los eventos rechazados por validación Zod. */
export const VALIDACION_NOTE_PREFIX = 'VALIDACION:';

/** Sufijo `-<ISO>` de `CAM-<pac>-<ISO>` (`Date#toISOString`, 24 caracteres). */
const SUFIJO_ISO = /-\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const TIPOS: ReadonlySet<string> = new Set(TIPOS_EVENTO);

/** Índice `event_id → paciente_id` armado con los registros de la ingesta. */
export type IndiceEventos = ReadonlyMap<string, string>;

function noVacio(valor: string | undefined): string | null {
  return valor === undefined || valor === '' || valor === '-' ? null : valor;
}

function despuesDePrefijo(valor: string, prefijo: string): string | null {
  return valor.startsWith(prefijo) ? noVacio(valor.slice(prefijo.length)) : null;
}

/** Texto entre la primera aparición de `inicio` y la última de `fin`. */
function entre(texto: string, inicio: string, fin: string): string | null {
  const desde = texto.indexOf(inicio);
  const hasta = texto.lastIndexOf(fin);
  if (desde === -1 || hasta === -1 || hasta < desde + inicio.length) {
    return null;
  }
  return noVacio(texto.slice(desde + inicio.length, hasta));
}

/** Ingesta `EVENTO_ACEPTADO`: `"<tipo> <pac>"` (ver `IngestionService`). */
export function parsearNotaTipoPaciente(notes: string | undefined): string | null {
  if (notes === undefined) {
    return null;
  }
  const espacio = notes.indexOf(' ');
  if (espacio === -1 || !TIPOS.has(notes.slice(0, espacio))) {
    return null;
  }
  return noVacio(notes.slice(espacio + 1));
}

/** Ingesta `EVENTO_DUPLICADO`: `"event_id ya procesado (<tipo> <pac>)"`. */
export function parsearNotaDuplicado(notes: string | undefined): string | null {
  const inicio = 'event_id ya procesado (';
  if (notes?.startsWith(inicio) !== true || !notes.endsWith(')')) {
    return null;
  }
  return parsearNotaTipoPaciente(notes.slice(inicio.length, -1));
}

/**
 * Ingesta `EVENTO_RECHAZADO` (`CA4`), mensaje de `DomainTransitionError`:
 * `"<reason>: Transición inválida (<reason>): '<tipo>' para <pac> en estado '<estado>' [<ev>]"`.
 */
export function parsearNotaRechazo(notes: string | undefined): string | null {
  if (notes === undefined || notes.startsWith(VALIDACION_NOTE_PREFIX)) {
    return null;
  }
  return entre(notes, "' para ", " en estado '");
}

/** `BOX_CONFLICTO`: `"BOX_OCUPADO: <box> ocupado por <pac>; …"` → ocupante desplazado. */
export function parsearOcupanteDesplazado(notes: string | undefined): string | null {
  if (notes === undefined) {
    return null;
  }
  const inicio = ' ocupado por ';
  const desde = notes.indexOf(inicio);
  const fin = desde === -1 ? -1 : notes.indexOf('; ', desde + inicio.length);
  return fin === -1 ? null : noVacio(notes.slice(desde + inicio.length, fin));
}

/** Liberación manual (`LIB-<box>-<ISO>`): `"liberación manual de <box> (<pac>)"`. */
export function parsearNotaLiberacionManual(notes: string | undefined): string | null {
  if (notes?.startsWith('liberación manual de ') !== true || !notes.endsWith(')')) {
    return null;
  }
  return entre(notes, ' (', ')');
}

/** Mensaje de `BoxOperationError`: `"… box <box>, paciente <pac> [<ev>]"` (`-` = ninguno). */
export function parsearNotaOperacionBox(notes: string | undefined): string | null {
  return notes === undefined ? null : entre(notes, ', paciente ', ' [');
}

/** `CAM-<pac>-<ISO>` (`BedAllocator`). */
export function pacienteDeEventoCamas(eventId: string): string | null {
  const resto = despuesDePrefijo(eventId, AUDIT_EVENT_PREFIXES.camas);
  return resto !== null && SUFIJO_ISO.test(resto) ? noVacio(resto.replace(SUFIJO_ISO, '')) : null;
}

/** Prefijos con el paciente embebido: `ASG-<pac>`, `SOL-<pac>`, `CAM-<pac>-<ISO>`. */
function pacienteDePrefijoBox(eventId: string): string | null {
  return (
    despuesDePrefijo(eventId, AUDIT_EVENT_PREFIXES.asignacion) ??
    despuesDePrefijo(eventId, AUDIT_EVENT_PREFIXES.solicitud) ??
    pacienteDeEventoCamas(eventId)
  );
}

/**
 * Índice `event_id → paciente_id` desde `EVENTO_ACEPTADO` y `EVENTO_RECHAZADO` (`CA4`).
 * Gana el primer registro de cada `event_id` (los duplicados no lo sobrescriben).
 */
export function construirIndiceEventos(registros: readonly AuditEntry[]): IndiceEventos {
  const indice = new Map<string, string>();
  for (const entry of registros) {
    const paciente =
      entry.action === 'EVENTO_ACEPTADO'
        ? parsearNotaTipoPaciente(entry.details.notes)
        : entry.action === 'EVENTO_RECHAZADO'
          ? parsearNotaRechazo(entry.details.notes)
          : null;
    if (paciente !== null && !indice.has(entry.event_id)) {
      indice.set(entry.event_id, paciente);
    }
  }
  return indice;
}

/** Paciente principal del registro según su acción (tabla en `.claude/rules/audit.md`). */
function pacientePrincipal(entry: AuditEntry, indice: IndiceEventos): string | null {
  const { event_id: eventId, details } = entry;
  switch (entry.action) {
    case 'EVENTO_ACEPTADO':
      return parsearNotaTipoPaciente(details.notes) ?? indice.get(eventId) ?? null;
    case 'EVENTO_DUPLICADO':
      return parsearNotaDuplicado(details.notes) ?? indice.get(eventId) ?? null;
    case 'EVENTO_RECHAZADO':
      return parsearNotaRechazo(details.notes) ?? indice.get(eventId) ?? null;
    case 'ESCALAMIENTO':
      return despuesDePrefijo(eventId, AUDIT_EVENT_PREFIXES.escalamiento);
    case 'BOX_SOLICITADO':
      return despuesDePrefijo(eventId, AUDIT_EVENT_PREFIXES.solicitud);
    case 'BOX_FALLIDO':
      return pacienteDeEventoCamas(eventId);
    case 'BOX_ASIGNADO':
    case 'BOX_CONFLICTO':
      return (
        indice.get(eventId) ?? despuesDePrefijo(eventId, AUDIT_EVENT_PREFIXES.asignacion) ?? null
      );
    case 'BOX_LIBERADO':
      return indice.get(eventId) ?? parsearNotaLiberacionManual(details.notes);
    case 'BOX_RECHAZADO':
      return pacienteDePrefijoBox(eventId) ?? parsearNotaOperacionBox(details.notes);
    case 'ALERTA_SATURACION':
      return null;
  }
}

/**
 * Pacientes a los que concierne un registro. `BOX_CONFLICTO` devuelve también al ocupante
 * desplazado; `ALERTA_SATURACION` y los rechazos por validación no conciernen a nadie.
 */
export function pacientesDeRegistro(entry: AuditEntry, indice: IndiceEventos): readonly string[] {
  const principal = pacientePrincipal(entry, indice);
  const desplazado =
    entry.action === 'BOX_CONFLICTO' ? parsearOcupanteDesplazado(entry.details.notes) : null;
  const pacientes = [principal, desplazado].filter((p): p is string => p !== null);
  return [...new Set(pacientes)];
}
