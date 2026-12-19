import type { FastifyPluginAsync } from 'fastify';
import { docRuta, TAGS } from '../openapi.js';
import {
  AuditoriaQuerySchema,
  EventoParamsSchema,
  MetricasQuerySchema,
  PacienteParamsSchema,
} from '../schemas.js';
import { parsear } from '../validation.js';
import type { LectorAuditoria } from './tipos.js';

/**
 * Invariante de seguridad: este plugin recibe **solo** el lector de auditoría
 * (`AuditorService`, sobre `ReadOnlyAuditLog`) y registra **solo** rutas `GET`.
 */
export interface RutasAuditoriaOptions {
  readonly auditor: LectorAuditoria;
}

const PREFIJO = '/api/auditoria';

export const rutasAuditoria: FastifyPluginAsync<RutasAuditoriaOptions> = (app, opts) => {
  const { auditor } = opts;

  app.get(
    PREFIJO,
    {
      schema: docRuta({
        tag: TAGS.auditor,
        summary: 'Consulta la bitácora con filtros combinados (AND) y paginación',
        querystring: AuditoriaQuerySchema,
        respuestas: { 200: '{ total, registros, lineas_corruptas }', 400: 'Filtro inválido' },
      }),
    },
    async (request) => {
      const filtro = parsear(AuditoriaQuerySchema, request.query, 'Filtro de auditoría');
      const { registros, lineas_corruptas } = await auditor.consultar(filtro);
      return { total: registros.length, registros, lineas_corruptas };
    },
  );

  app.get(
    `${PREFIJO}/pacientes/:pacienteId`,
    {
      schema: docRuta({
        tag: TAGS.auditor,
        summary: 'Línea de tiempo inmutable de un paciente (incluye BOX_CONFLICTO)',
        params: PacienteParamsSchema,
        respuestas: { 200: 'Historial del paciente', 400: 'Parámetro inválido' },
      }),
    },
    async (request) => {
      const { pacienteId } = parsear(PacienteParamsSchema, request.params, 'Parámetros');
      const resultado = await auditor.getHistorialPaciente(pacienteId);
      return { total: resultado.registros.length, ...resultado };
    },
  );

  app.get(
    `${PREFIJO}/eventos/:eventId`,
    {
      schema: docRuta({
        tag: TAGS.auditor,
        summary: 'Registros de un event_id (original, duplicados CA3, rechazos CA4)',
        params: EventoParamsSchema,
        respuestas: { 200: 'Historial del evento', 400: 'Parámetro inválido' },
      }),
    },
    async (request) => {
      const { eventId } = parsear(EventoParamsSchema, request.params, 'Parámetros');
      const resultado = await auditor.getHistorialEvento(eventId);
      return { total: resultado.registros.length, ...resultado };
    },
  );

  app.get(
    `${PREFIJO}/metricas`,
    {
      schema: docRuta({
        tag: TAGS.auditor,
        summary: 'Métricas de la bitácora: acciones, CA2, camas/R6 e ingesta',
        querystring: MetricasQuerySchema,
        respuestas: { 200: '{ metricas, lineas_corruptas }', 400: 'Ventana inválida' },
      }),
    },
    async (request) => {
      const ventana = parsear(MetricasQuerySchema, request.query, 'Ventana temporal');
      return auditor.getMetricasAuditoria(ventana);
    },
  );
  return Promise.resolve();
};
