import { fastify, type FastifyInstance, type FastifyReply } from 'fastify';
import type { BoxesConfig, Clock, SistemaCamasConfig } from '../domain/index.js';
import { AlmacenAsignaciones } from './assignment-store.js';
import { type ControlFallas, PlanDeFallas } from './fault-plan.js';
import {
  AsignarRequestSchema,
  type AsignarResponse,
  type CodigoErrorCamas,
  type ErrorResponse,
  type EstadoResponse,
} from './schemas.js';

export interface SimuladorCamasOptions {
  readonly boxes: BoxesConfig;
  readonly config: SistemaCamasConfig;
  readonly seed: number;
  readonly fastMode: boolean;
  readonly clock: Clock;
  readonly logger?: boolean;
}

/** Controles de prueba del simulador (modos forzados de falla y latencia). */
export type SimuladorControl = ControlFallas;

export interface SimuladorCamas {
  readonly app: FastifyInstance;
  readonly control: SimuladorControl;
  /** Cancela los temporizadores en vuelo y cierra el servidor. */
  close(): Promise<void>;
}

type FinEspera = 'completada' | 'abortada' | 'cerrando';

interface EsperaEnVuelo {
  terminar(fin: FinEspera): void;
}

const MENSAJES: Record<CodigoErrorCamas, string> = {
  SOLICITUD_INVALIDA: 'Solicitud inválida',
  CARGA_EXCESIVA: 'Cuerpo de solicitud demasiado grande',
  NO_ENCONTRADO: 'Recurso no encontrado',
  CLAVE_EN_CONFLICTO: 'La clave ya fue usada por otro paciente',
  SIN_BOX_LIBRE: 'No hay boxes libres',
  NO_DISPONIBLE: 'Sistema de camas no disponible',
  ERROR_INTERNO: 'Error interno',
};

/**
 * Simulador independiente del sistema de camas (`R5`): `POST /asignar` y `GET /estado`.
 * Latencia y fallas siguen un plan reproducible con `seed`; con `fastMode` las esperas se dividen.
 */
export function crearSimuladorCamas(options: SimuladorCamasOptions): SimuladorCamas {
  const { simulador } = options.config;
  const plan = new PlanDeFallas({
    seed: options.seed,
    latenciaMinMs: simulador.latencia_min_ms,
    latenciaMaxMs: simulador.latencia_max_ms,
    unoDeCada: simulador.fallos.uno_de_cada,
    fastMode: options.fastMode,
    factorModoRapido: simulador.factor_modo_rapido,
  });
  const almacen = new AlmacenAsignaciones(options.boxes.boxes.map((box) => box.box_id));
  const esperas = new Set<EsperaEnVuelo>();
  const contadores = { solicitudes: 0, fallos: 0 };

  const app = fastify({ logger: options.logger ?? false, bodyLimit: simulador.body_limit_bytes });

  const cancelarEsperas = (): void => {
    for (const espera of [...esperas]) {
      espera.terminar('cerrando');
    }
  };
  app.addHook('preClose', (done) => {
    cancelarEsperas();
    done();
  });

  app.setErrorHandler((error: unknown, _request, reply) => {
    const status = statusDe(error);
    if (status === 413) {
      return enviarError(reply, 413, 'CARGA_EXCESIVA');
    }
    if (status !== undefined && status >= 400 && status < 500) {
      return enviarError(reply, 400, 'SOLICITUD_INVALIDA');
    }
    return enviarError(reply, 500, 'ERROR_INTERNO');
  });
  app.setNotFoundHandler((_request, reply) => enviarError(reply, 404, 'NO_ENCONTRADO'));

  app.post('/asignar', async (request, reply) => {
    const parsed = AsignarRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return enviarError(reply, 400, 'SOLICITUD_INVALIDA');
    }
    const { paciente_id: pacienteId, clave } = parsed.data;
    const consulta = almacen.consultarClave(pacienteId, clave);
    if (consulta.tipo === 'mismo_paciente') {
      return enviarAsignacion(reply, { paciente_id: pacienteId, box: consulta.asignacion.box });
    }
    if (consulta.tipo === 'otro_paciente') {
      return enviarError(reply, 409, 'CLAVE_EN_CONFLICTO');
    }

    contadores.solicitudes += 1;
    const paso = plan.siguiente();
    const fin = await esperar(paso.latenciaMs, reply, esperas);
    if (fin === 'abortada') {
      return reply;
    }
    if (fin === 'cerrando' || paso.falla) {
      contadores.fallos += 1;
      return enviarError(reply, 503, 'NO_DISPONIBLE');
    }
    const resultado = almacen.asignar(pacienteId, clave, options.clock.now().toISOString());
    if (!resultado.ok) {
      return enviarError(reply, 409, resultado.codigo);
    }
    return enviarAsignacion(reply, { paciente_id: pacienteId, box: resultado.asignacion.box });
  });

  app.get('/estado', (_request, reply) => {
    const estado: EstadoResponse = {
      asignaciones: almacen.listar(),
      boxes_libres: almacen.boxesLibres(),
      total_solicitudes: contadores.solicitudes,
      total_fallos: contadores.fallos,
    };
    return reply.code(200).send(estado);
  });

  return {
    app,
    control: plan,
    close: async () => {
      cancelarEsperas();
      await app.close();
    },
  };
}

/**
 * Espera `ms` con un temporizador rastreado. Termina antes si el cliente corta la conexión
 * (`abortada`: no se confirma nada) o si el servidor se cierra (`cerrando`).
 */
function esperar(ms: number, reply: FastifyReply, esperas: Set<EsperaEnVuelo>): Promise<FinEspera> {
  if (reply.raw.destroyed) {
    return Promise.resolve('abortada');
  }
  return new Promise((resolve) => {
    let terminada = false;
    const onClose = (): void => {
      if (!reply.raw.writableFinished) {
        espera.terminar('abortada');
      }
    };
    const espera: EsperaEnVuelo = {
      terminar: (fin) => {
        if (terminada) {
          return;
        }
        terminada = true;
        clearTimeout(timer);
        esperas.delete(espera);
        reply.raw.off('close', onClose);
        resolve(fin);
      },
    };
    const timer = setTimeout(() => {
      espera.terminar('completada');
    }, ms);
    reply.raw.once('close', onClose);
    esperas.add(espera);
  });
}

function enviarAsignacion(reply: FastifyReply, body: AsignarResponse): FastifyReply {
  return reply.code(200).send(body);
}

function enviarError(reply: FastifyReply, status: number, codigo: CodigoErrorCamas): FastifyReply {
  const body: ErrorResponse = { codigo, mensaje: MENSAJES[codigo] };
  return reply.code(status).send(body);
}

function statusDe(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'statusCode' in error) {
    const { statusCode } = error;
    return typeof statusCode === 'number' ? statusCode : undefined;
  }
  return undefined;
}
