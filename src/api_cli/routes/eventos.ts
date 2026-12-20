import type { FastifyPluginAsync } from 'fastify';
import { docRuta, TAGS } from '../openapi.js';
import { parsearLoteJsonl, TIPOS_JSONL } from '../jsonl.js';
import { EventoBodySchema, LoteBodySchema } from '../schemas.js';
import { parsear } from '../validation.js';
import type { PuertoAlertas, PuertoIngesta } from './tipos.js';

export const BODY_LIMIT_LOTE = 256 * 1024;

export interface RutasEventosOptions {
  readonly ingestion: PuertoIngesta;
  readonly alertManager: PuertoAlertas;
}

export const rutasEventos: FastifyPluginAsync<RutasEventosOptions> = async (app, opts) => {
  app.post(
    '/api/eventos',
    {
      schema: docRuta({
        tag: TAGS.triage,
        summary: 'Ingesta de un evento clínico (idempotente por event_id)',
        body: EventoBodySchema,
        respuestas: {
          201: 'ACEPTADO',
          200: 'DUPLICADO (CA3): sin mutación',
          400: 'Evento inválido',
          422: 'Rechazado por secuencia (CA4), auditado',
        },
      }),
    },
    async (request, reply) => {
      const evento = parsear(EventoBodySchema, request.body, 'Evento clínico');
      const outcome = await opts.ingestion.ingestarEvento(evento);
      switch (outcome.resultado) {
        case 'aceptado':
          return reply.code(201).send({
            estado: 'ACEPTADO',
            duplicado: false,
            event_id: outcome.event_id,
            paciente_id: outcome.paciente_id,
            estado_paciente: outcome.estado,
          });
        case 'duplicado':
          return reply
            .code(200)
            .send({ estado: 'DUPLICADO', duplicado: true, event_id: outcome.event_id });
        case 'rechazado':
          return reply.code(422).send({
            estado: 'RECHAZADO',
            codigo: outcome.reason,
            mensaje: outcome.mensaje,
            event_id: outcome.event_id,
          });
        case 'invalido':
          return reply.code(400).send({
            codigo: 'VALIDACION',
            mensaje: 'Evento clínico inválido',
            detalles: outcome.issues,
          });
      }
    },
  );

  // Sub-plugin encapsulado: el parser JSONL solo aplica al lote (el resto sigue con 415).
  await app.register(rutaLote, opts);
};

const EJEMPLO_JSONL =
  '{"event_id":"EV-DEMO-1","paciente_id":"PAC-101","tipo":"llegada","fecha_hora":"2026-12-16T07:00"}\n' +
  '{"event_id":"EV-DEMO-2","paciente_id":"PAC-101","tipo":"triage","fecha_hora":"2026-12-16T07:05","categoria":3}';

const rutaLote: FastifyPluginAsync<RutasEventosOptions> = (app, opts) => {
  app.addContentTypeParser(
    [...TIPOS_JSONL],
    { parseAs: 'string', bodyLimit: BODY_LIMIT_LOTE },
    (_request, body, done) => {
      try {
        done(null, parsearLoteJsonl(typeof body === 'string' ? body : body.toString('utf8')));
      } catch (error) {
        done(error instanceof Error ? error : new Error('JSONL inválido'), undefined);
      }
    },
  );

  app.post(
    '/api/eventos/lote',
    {
      bodyLimit: BODY_LIMIT_LOTE,
      schema: docRuta({
        tag: TAGS.triage,
        summary: 'Ingesta por lote (orden cronológico, idempotencia, escalamientos y R7)',
        description:
          'Admite eventos desordenados, repetidos e inválidos. Límite de cuerpo: 256 KiB ' +
          '(cabe el input/eventos.jsonl completo). Content-Type: application/json con ' +
          '{ eventos: [...] }, o text/plain / application/x-ndjson pegando el JSONL crudo ' +
          '(una línea JSON por evento).',
        body: LoteBodySchema,
        bodyJsonl: { tipos: TIPOS_JSONL, ejemplo: EJEMPLO_JSONL },
        respuestas: { 200: 'Conteo consolidado', 400: 'Lote inválido', 413: 'Lote > 256 KiB' },
      }),
    },
    async (request) => {
      const { eventos } = parsear(LoteBodySchema, request.body, 'Lote de eventos');
      const antes = (await opts.alertManager.getAlertasSaturacion()).length;
      const report = await opts.ingestion.ingestarLote(eventos);
      const despues = (await opts.alertManager.getAlertasSaturacion()).length;
      return {
        total: report.recibidos,
        aceptados: report.aceptados,
        duplicados: report.duplicados,
        rechazos_secuencia: report.rechazados.length,
        rechazos_validacion: report.invalidos.length,
        escalamientos: report.escalamientos,
        alertas_emitidas: despues - antes,
        rechazados: report.rechazados.map(({ event_id, reason }) => ({ event_id, reason })),
        invalidos: report.invalidos.map(({ event_id, issues }) => ({ event_id, issues })),
      };
    },
  );
  return Promise.resolve();
};
