import { z } from 'zod';
import { ESTADOS_PACIENTE, type EstadoPaciente, EstadoPacienteSchema } from '../domain/index.js';
import { dentroDeVentana } from './audit-logger.js';
import { R6_NOTE_PREFIX, VALIDACION_NOTE_PREFIX } from './correlation.js';
import {
  AUDIT_ACTIONS,
  type AuditAction,
  AuditActionSchema,
  type AuditEntry,
  type FiltroTemporal,
} from './schema.js';

/** Clave de escalamiento cuyo motivo no sigue el formato `"escalada de Cx a Cy…"`. */
export const ESCALAMIENTO_DESCONOCIDO = 'desconocido';

export interface MetricasEscalamientos {
  readonly total: number;
  /** Conteo por transición, p. ej. `{ "C4→C3": 2 }`. */
  readonly por_transicion: Readonly<Record<string, number>>;
}

export interface MetricasCamas {
  /** `BOX_SOLICITADO`: equivale a las transiciones a `pendiente_de_box`. */
  readonly solicitudes: number;
  readonly asignaciones: number;
  readonly conflictos: number;
  readonly fallos: number;
  readonly contingencias_r6: number;
  readonly rechazos: number;
  readonly liberaciones: number;
}

export interface MetricasIngesta {
  readonly aceptados: number;
  readonly duplicados: number;
  readonly rechazos_secuencia: number;
  readonly rechazos_validacion: number;
}

/** Métricas derivadas de la bitácora (cálculo puro y determinista). */
export interface MetricasAuditoria {
  readonly total_registros: number;
  readonly por_accion: Readonly<Record<AuditAction, number>>;
  readonly por_nuevo_estado: Readonly<Record<EstadoPaciente, number>>;
  readonly escalamientos: MetricasEscalamientos;
  readonly camas: MetricasCamas;
  readonly ingesta: MetricasIngesta;
  readonly alertas_saturacion: number;
}

const MOTIVO_ESCALAMIENTO = /^escalada de (C\d) a (C\d)\b/;

const ConteoSchema = z.number().int().nonnegative();
const PorAccionSchema = z.record(AuditActionSchema, ConteoSchema);
const PorEstadoSchema = z.record(EstadoPacienteSchema, ConteoSchema);

/** Conteo con todas las claves presentes (0 por defecto), en el orden de `claves`. */
function contarPorClave(claves: readonly string[], valores: readonly string[]): object {
  const conteo = new Map<string, number>(claves.map((clave) => [clave, 0]));
  for (const valor of valores) {
    conteo.set(valor, (conteo.get(valor) ?? 0) + 1);
  }
  return Object.fromEntries(conteo);
}

function transicionEscalamiento(entry: AuditEntry): string {
  const match = MOTIVO_ESCALAMIENTO.exec(entry.details.notes ?? '');
  const desde = match?.[1];
  const hacia = match?.[2];
  return desde === undefined || hacia === undefined
    ? ESCALAMIENTO_DESCONOCIDO
    : `${desde}→${hacia}`;
}

function metricasEscalamientos(escalamientos: readonly AuditEntry[]): MetricasEscalamientos {
  const porTransicion: Record<string, number> = {};
  for (const clave of escalamientos.map(transicionEscalamiento)) {
    porTransicion[clave] = (porTransicion[clave] ?? 0) + 1;
  }
  const ordenado = Object.fromEntries(
    Object.entries(porTransicion).sort(([a], [b]) => a.localeCompare(b)),
  );
  return { total: escalamientos.length, por_transicion: ordenado };
}

function empiezaCon(entry: AuditEntry, prefijo: string): boolean {
  return entry.details.notes?.startsWith(prefijo) === true;
}

/**
 * Agrega los registros dentro de la ventana inclusiva `filtroTemporal`.
 * Todas las acciones y estados aparecen con conteo (0 si no hubo registros).
 */
export function calcularMetricasAuditoria(
  registros: readonly AuditEntry[],
  filtroTemporal: FiltroTemporal = {},
): MetricasAuditoria {
  const enVentana = registros.filter((entry) => dentroDeVentana(entry, filtroTemporal));
  const porAccion = PorAccionSchema.parse(
    contarPorClave(
      AUDIT_ACTIONS,
      enVentana.map((entry) => entry.action),
    ),
  );
  const nuevosEstados = enVentana.flatMap((entry) =>
    entry.details.new_state === undefined ? [] : [entry.details.new_state],
  );
  const deAccion = (action: AuditAction): AuditEntry[] =>
    enVentana.filter((entry) => entry.action === action);
  const rechazos = deAccion('EVENTO_RECHAZADO');
  const rechazosValidacion = rechazos.filter((e) => empiezaCon(e, VALIDACION_NOTE_PREFIX)).length;
  return {
    total_registros: enVentana.length,
    por_accion: porAccion,
    por_nuevo_estado: PorEstadoSchema.parse(contarPorClave(ESTADOS_PACIENTE, nuevosEstados)),
    escalamientos: metricasEscalamientos(deAccion('ESCALAMIENTO')),
    camas: {
      solicitudes: porAccion.BOX_SOLICITADO,
      asignaciones: porAccion.BOX_ASIGNADO,
      conflictos: porAccion.BOX_CONFLICTO,
      fallos: porAccion.BOX_FALLIDO,
      contingencias_r6: deAccion('BOX_FALLIDO').filter((e) => empiezaCon(e, R6_NOTE_PREFIX)).length,
      rechazos: porAccion.BOX_RECHAZADO,
      liberaciones: porAccion.BOX_LIBERADO,
    },
    ingesta: {
      aceptados: porAccion.EVENTO_ACEPTADO,
      duplicados: porAccion.EVENTO_DUPLICADO,
      rechazos_secuencia: rechazos.length - rechazosValidacion,
      rechazos_validacion: rechazosValidacion,
    },
    alertas_saturacion: porAccion.ALERTA_SATURACION,
  };
}
