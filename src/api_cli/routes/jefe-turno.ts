import type { FastifyPluginAsync } from 'fastify';
import type { AlertaSaturacion } from '../../alerting/index.js';
import { CATEGORIAS } from '../../domain/index.js';
import { enriquecerCola, type QueuePolicy } from '../../queue_engine/index.js';
import { docRuta, TAGS } from '../openapi.js';
import {
  AlertasQuerySchema,
  ConfigurarCategoriaBodySchema,
  PacienteParamsSchema,
  ReprocesarBodySchema,
} from '../schemas.js';
import { parsear } from '../validation.js';
import type { PuertoAlertas, PuertoBoxes, PuertoCamas, PuertoCola } from './tipos.js';

export interface RutasJefeTurnoOptions {
  readonly queueEngine: PuertoCola;
  readonly boxManager: PuertoBoxes;
  readonly bedAllocator: PuertoCamas;
  readonly alertManager: PuertoAlertas;
  readonly policy: QueuePolicy;
}

export const rutasJefeTurno: FastifyPluginAsync<RutasJefeTurnoOptions> = (app, opts) => {
  app.get(
    '/api/cola',
    {
      schema: docRuta({
        tag: TAGS.jefeTurno,
        summary: 'Quién sigue: MAIN_QUEUE en orden R3 con espera y exceso (aplica CA2)',
        respuestas: { 200: 'Cola ordenada' },
      }),
    },
    async () => {
      const cola = await opts.queueEngine.refrescarCola();
      return { total: cola.length, cola: enriquecerCola(cola, opts.policy) };
    },
  );

  app.get(
    '/api/boxes',
    {
      schema: docRuta({
        tag: TAGS.jefeTurno,
        summary: 'Inventario de boxes y pacientes pendiente_de_box (orden R3)',
        respuestas: { 200: 'Inventario' },
      }),
    },
    () => {
      const pendientes = opts.queueEngine
        .getCola()
        .filter((entry) => entry.estado === 'pendiente_de_box')
        .map((entry) => entry.paciente_id);
      return {
        boxes: opts.boxManager.listarBoxes().map(({ box_id, estado, paciente_id }) => ({
          box_id,
          estado,
          paciente_id: paciente_id ?? null,
        })),
        pendientes_de_box: { total: pendientes.length, pacientes: pendientes },
      };
    },
  );

  app.post(
    '/api/boxes/solicitar/:pacienteId',
    {
      schema: docRuta({
        tag: TAGS.jefeTurno,
        summary: 'Solicita box al sistema de camas (R5: 3 s, 2 reintentos; contingencia R6)',
        params: PacienteParamsSchema,
        respuestas: {
          200: 'Asignado o en contingencia (sigue pendiente_de_box)',
          400: 'Parámetro inválido',
          422: 'Rechazado (paciente inexistente, fuera de secuencia o sin box libre)',
        },
      }),
    },
    async (request, reply) => {
      const { pacienteId } = parsear(PacienteParamsSchema, request.params, 'Parámetros');
      const outcome = await opts.bedAllocator.solicitarBox(pacienteId);
      return reply.code(outcome.resultado === 'rechazado' ? 422 : 200).send(outcome);
    },
  );

  app.post(
    '/api/boxes/reprocesar-pendientes',
    {
      schema: docRuta({
        tag: TAGS.jefeTurno,
        summary: 'Reprocesa pendiente_de_box en orden R3 con su clave original',
        respuestas: { 200: 'Resultados del reproceso' },
      }),
    },
    async (request) => {
      parsear(ReprocesarBodySchema, request.body, 'Cuerpo');
      const resultados = await opts.bedAllocator.reprocesarPendientes();
      return { total: resultados.length, resultados };
    },
  );

  app.get(
    '/api/alertas',
    {
      schema: docRuta({
        tag: TAGS.jefeTurno,
        summary: 'Alertas R7 (Jefe de Turno) y operativas R6 (internas), sin mezclar canales',
        querystring: AlertasQuerySchema,
        respuestas: { 200: 'Alertas por canal', 400: 'Query inválida' },
      }),
    },
    async (request) => {
      const { canal } = parsear(AlertasQuerySchema, request.query, 'Query');
      const categorias = opts.alertManager.getCategoriasHabilitadas();
      return {
        categorias_habilitadas: categorias,
        ...(canal === 'R6'
          ? {}
          : { saturacion_r7: await opts.alertManager.getAlertasSaturacion() }),
        ...(canal === 'R7'
          ? {}
          : { operativas_r6: await opts.alertManager.getAlertasOperativas() }),
      };
    },
  );

  app.patch(
    '/api/alertas/config',
    {
      schema: docRuta({
        tag: TAGS.jefeTurno,
        summary: 'Configura en caliente las categorías habilitadas para R7',
        description:
          'Acepta `{ categoria, habilitada }` o `{ categorias_habilitadas }`. Ambas formas ' +
          'delegan en AlertManager.configurarCategoria (al habilitar reevalúa de inmediato).',
        body: ConfigurarCategoriaBodySchema,
        respuestas: { 200: 'Categorías habilitadas y alertas emitidas', 400: 'Cuerpo inválido' },
      }),
    },
    async (request) => {
      const body = parsear(ConfigurarCategoriaBodySchema, request.body, 'Configuración');
      const cambios =
        'categoria' in body
          ? [body]
          : CATEGORIAS.map((categoria) => ({
              categoria,
              habilitada: body.categorias_habilitadas.includes(categoria),
            }));
      const alertas: AlertaSaturacion[] = [];
      for (const cambio of cambios) {
        const resultado = await opts.alertManager.configurarCategoria(cambio);
        alertas.push(...resultado.alertas);
      }
      return {
        categorias_habilitadas: opts.alertManager.getCategoriasHabilitadas(),
        alertas_emitidas: alertas,
      };
    },
  );
  return Promise.resolve();
};
