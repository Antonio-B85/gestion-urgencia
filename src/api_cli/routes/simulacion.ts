import type { FastifyPluginAsync } from 'fastify';
import { type Clock, ManualClock } from '../../domain/index.js';
import { avanzarTiempo, enriquecerCola, type QueuePolicy } from '../../queue_engine/index.js';
import { ClockModeError } from '../errors.js';
import { docRuta, TAGS } from '../openapi.js';
import { AvanzarTiempoBodySchema } from '../schemas.js';
import { parsear } from '../validation.js';
import type { PuertoAlertas, PuertoCola, PuertoRepositorio } from './tipos.js';

export interface RutasSimulacionOptions {
  readonly clock: Clock;
  readonly queueEngine: PuertoCola;
  readonly alertManager: PuertoAlertas;
  readonly repository: PuertoRepositorio;
  readonly policy: QueuePolicy;
}

export const rutasSimulacion: FastifyPluginAsync<RutasSimulacionOptions> = (app, opts) => {
  app.post(
    '/api/simulacion/avanzar-tiempo',
    {
      schema: docRuta({
        tag: TAGS.simulacion,
        summary: 'Avanza el ManualClock y aplica escalamientos CA2 y saturación R7',
        description: 'Solo con CLOCK_MODE=manual; con SystemClock responde 409.',
        body: AvanzarTiempoBodySchema,
        respuestas: {
          200: 'Nueva hora, escalamientos y cola',
          400: 'Cuerpo inválido',
          409: 'El servidor usa SystemClock',
        },
      }),
    },
    async (request) => {
      const reloj = opts.clock;
      if (!(reloj instanceof ManualClock)) {
        throw new ClockModeError(
          'El servidor usa SystemClock: arranque con CLOCK_MODE=manual para avanzar el tiempo',
        );
      }
      const body = parsear(AvanzarTiempoBodySchema, request.body, 'Avance de tiempo');
      const resultado = await avanzarTiempo(
        {
          reloj,
          cola: opts.queueEngine,
          repo: opts.repository,
          saturacion: opts.alertManager,
        },
        'minutos' in body ? { minutos: body.minutos } : { hasta: new Date(body.hasta) },
      );
      return {
        desde: resultado.desde,
        ahora: resultado.ahora,
        escalamientos: resultado.escalamientos.map(({ paciente_id, escalamiento }) => ({
          paciente_id,
          categoria_efectiva: escalamiento.categoria_efectiva,
          motivo: escalamiento.motivo,
        })),
        alertas_emitidas: resultado.alertas_emitidas,
        cola: enriquecerCola(resultado.cola, opts.policy),
      };
    },
  );
  return Promise.resolve();
};
