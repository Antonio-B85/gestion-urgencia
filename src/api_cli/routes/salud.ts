import type { FastifyPluginAsync } from 'fastify';
import { type Clock, ManualClock } from '../../domain/index.js';
import { type QueuePolicy, resumirCola } from '../../queue_engine/index.js';
import { docRuta, TAGS } from '../openapi.js';
import type { PuertoAlertas, PuertoBoxes, PuertoCola } from './tipos.js';

export interface RutasSaludOptions {
  readonly clock: Clock;
  readonly queueEngine: PuertoCola;
  readonly boxManager: PuertoBoxes;
  readonly alertManager: PuertoAlertas;
  readonly policy: QueuePolicy;
  readonly bedSimulatorUrl: string;
}

export function modoReloj(clock: Clock): 'manual' | 'system' {
  return clock instanceof ManualClock ? 'manual' : 'system';
}

export const rutasSalud: FastifyPluginAsync<RutasSaludOptions> = (app, opts) => {
  app.get(
    '/health',
    {
      schema: docRuta({
        tag: TAGS.salud,
        summary: 'Estado del servicio, hora del Clock y modo de reloj',
        respuestas: { 200: 'Servicio operativo' },
      }),
    },
    () => ({
      status: 'ok',
      timestamp: opts.clock.now().toISOString(),
      clock_mode: modoReloj(opts.clock),
      bed_simulator_url: opts.bedSimulatorUrl,
    }),
  );

  app.get(
    '/api/estado',
    {
      schema: docRuta({
        tag: TAGS.salud,
        summary: 'Resumen operativo: cola por categoría, excedidos, boxes y alertas R7',
        respuestas: { 200: 'Resumen en tiempo real' },
      }),
    },
    async () => {
      const boxes = opts.boxManager.listarBoxes();
      const ocupados = boxes.filter((box) => box.estado === 'ocupado').length;
      const alertas = await opts.alertManager.getAlertasSaturacion();
      return {
        timestamp: opts.clock.now().toISOString(),
        cola: resumirCola(opts.queueEngine.getCola(), opts.policy),
        boxes: { total: boxes.length, libres: boxes.length - ocupados, ocupados },
        alertas_saturacion_emitidas: alertas.length,
      };
    },
  );
  return Promise.resolve();
};
