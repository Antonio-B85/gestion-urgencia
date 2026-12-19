import { z } from 'zod';
import { formatZodIssues } from '../domain/index.js';
import { aplicarConsulta, parseAuditQuery, type ReadOnlyAuditLog } from './audit-logger.js';
import { construirIndiceEventos, pacientesDeRegistro } from './correlation.js';
import { type DeepReadonly, deepFreeze } from './deep-freeze.js';
import { AuditValidationError } from './errors.js';
import { calcularMetricasAuditoria, type MetricasAuditoria } from './metrics.js';
import {
  type AuditEntry,
  type AuditReadResult,
  type FiltroTemporal,
  FiltroTemporalSchema,
  type LineaCorrupta,
} from './schema.js';

export type RegistroAuditoria = DeepReadonly<AuditEntry>;

/** Respuesta de las consultas del Auditor: copias congeladas, sin referencias internas. */
export interface ResultadoAuditoria {
  readonly registros: readonly RegistroAuditoria[];
  readonly lineas_corruptas: readonly DeepReadonly<LineaCorrupta>[];
}

export interface ResultadoMetricas {
  readonly metricas: DeepReadonly<MetricasAuditoria>;
  readonly lineas_corruptas: readonly DeepReadonly<LineaCorrupta>[];
}

const IdentificadorSchema = z.string().min(1).max(256);

function validar<T>(schema: z.ZodType<T>, valor: unknown, mensaje: string): T {
  const result = schema.safeParse(valor);
  if (!result.success) {
    throw new AuditValidationError(mensaje, formatZodIssues(result.error));
  }
  return result.data;
}

/** Orden cronológico estable: `timestamp` y, ante empate, posición en la bitácora. */
export function ordenarRegistrosCronologicamente(registros: readonly AuditEntry[]): AuditEntry[] {
  return registros
    .map((entry, posicion) => ({ entry, posicion, instante: Date.parse(entry.timestamp) }))
    .sort((a, b) => a.instante - b.instante || a.posicion - b.posicion)
    .map(({ entry }) => entry);
}

/**
 * Servicio del perfil Auditor (Supervisor): **estrictamente de solo lectura**.
 * Recibe un `ReadOnlyAuditLog`, lo guarda en un campo privado y no expone `append`.
 * Lee de forma tolerante (`leerHistorial`) e informa las líneas corruptas omitidas.
 */
export class AuditorService {
  readonly #fuente: ReadOnlyAuditLog;

  constructor(fuente: ReadOnlyAuditLog) {
    this.#fuente = fuente;
  }

  /** Filtros combinados y paginación sobre el orden cronológico estable. */
  async consultar(filtro: unknown = {}): Promise<ResultadoAuditoria> {
    const criterios = parseAuditQuery(filtro);
    const { registros, lineas_corruptas } = await this.#leer();
    return congelar(aplicarConsulta(registros, criterios), lineas_corruptas);
  }

  /** Historia inmutable de un paciente, incluidos los conflictos en que fue desplazado. */
  async getHistorialPaciente(pacienteId: unknown): Promise<ResultadoAuditoria> {
    const id = validar(IdentificadorSchema, pacienteId, 'paciente_id inválido');
    const { registros, lineas_corruptas } = await this.#leer();
    const indice = construirIndiceEventos(registros);
    const delPaciente = registros.filter((entry) =>
      pacientesDeRegistro(entry, indice).includes(id),
    );
    return congelar(delPaciente, lineas_corruptas);
  }

  /** Todos los registros de un `event_id`: original, duplicados `R1`, rechazos y hooks de box. */
  async getHistorialEvento(eventId: unknown): Promise<ResultadoAuditoria> {
    const id = validar(IdentificadorSchema, eventId, 'event_id inválido');
    const { registros, lineas_corruptas } = await this.#leer();
    return congelar(
      registros.filter((entry) => entry.event_id === id),
      lineas_corruptas,
    );
  }

  /** Métricas derivadas de la bitácora dentro de la ventana inclusiva indicada. */
  async getMetricasAuditoria(filtroTemporal: unknown = {}): Promise<ResultadoMetricas> {
    const ventana: FiltroTemporal = validar(
      FiltroTemporalSchema,
      filtroTemporal,
      'Filtro temporal inválido',
    );
    const { registros, lineas_corruptas } = await this.#leer();
    return deepFreeze({
      metricas: calcularMetricasAuditoria(registros, ventana),
      lineas_corruptas: structuredClone(lineas_corruptas),
    });
  }

  async #leer(): Promise<AuditReadResult> {
    const { registros, lineas_corruptas } = await this.#fuente.leerHistorial();
    return { registros: ordenarRegistrosCronologicamente(registros), lineas_corruptas };
  }
}

function congelar(
  registros: readonly AuditEntry[],
  lineasCorruptas: readonly LineaCorrupta[],
): ResultadoAuditoria {
  return deepFreeze({
    registros: structuredClone([...registros]),
    lineas_corruptas: structuredClone([...lineasCorruptas]),
  });
}
