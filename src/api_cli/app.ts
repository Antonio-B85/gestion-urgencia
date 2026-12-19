import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import { mapearError } from './errors.js';
import { TAGS_OPENAPI } from './openapi.js';
import { rutasAuditoria } from './routes/auditoria.js';
import { rutasEventos } from './routes/eventos.js';
import { rutasJefeTurno } from './routes/jefe-turno.js';
import { rutasSalud } from './routes/salud.js';
import { rutasSimulacion } from './routes/simulacion.js';
import type { DepsApp } from './routes/tipos.js';

export type { DepsApp } from './routes/tipos.js';

/** Límite por defecto para comandos individuales (el lote declara el suyo). */
export const BODY_LIMIT_DEFECTO = 16 * 1024;

const VERSION_API = '0.7.0';

/**
 * Fábrica de la API (sin abrir sockets): recibe los servicios ya construidos para poder
 * probarse con `fastify.inject()`. No contiene reglas de negocio: valida con Zod, delega
 * y mapea errores tipados a HTTP sin exponer stack traces.
 */
export async function buildApp(deps: DepsApp): Promise<FastifyInstance> {
  const app = Fastify({ bodyLimit: BODY_LIMIT_DEFECTO, logger: deps.opciones.logger ?? false });

  // Zod es la única validación de entrada; los `schema` de ruta solo documentan OpenAPI.
  app.setValidatorCompiler(() => (data: unknown) => ({ value: data }));
  app.setSerializerCompiler(() => (data: unknown) => JSON.stringify(data));

  app.setErrorHandler((error, request, reply) => {
    const { status, cuerpo } = mapearError(error);
    if (status >= 500) {
      request.log.error({ err: error }, 'Error no controlado');
    }
    return reply.code(status).send(cuerpo);
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ codigo: 'NO_ENCONTRADO', mensaje: 'Recurso no encontrado' }),
  );

  await app.register(fastifySwagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'Gestión de Urgencias — API',
        description:
          'Quién sigue y a quién se le pasó el tiempo. Ejemplos con datos reales de ' +
          'input/eventos.jsonl (2026-12-16).',
        version: VERSION_API,
      },
      tags: TAGS_OPENAPI,
    },
  });
  await app.register(fastifySwaggerUi, { routePrefix: '/docs' });

  app.get('/openapi.json', { schema: { hide: true } }, () => app.swagger());

  await app.register(rutasSalud, {
    clock: deps.clock,
    queueEngine: deps.queueEngine,
    boxManager: deps.boxManager,
    alertManager: deps.alertManager,
    policy: deps.policy,
    bedSimulatorUrl: deps.opciones.bedSimulatorUrl,
  });
  await app.register(rutasEventos, {
    ingestion: deps.ingestion,
    alertManager: deps.alertManager,
  });
  await app.register(rutasJefeTurno, {
    queueEngine: deps.queueEngine,
    boxManager: deps.boxManager,
    bedAllocator: deps.bedAllocator,
    alertManager: deps.alertManager,
    policy: deps.policy,
  });
  // Perfil Auditor: el plugin recibe únicamente el lector de auditoría.
  await app.register(rutasAuditoria, { auditor: deps.auditorService });
  await app.register(rutasSimulacion, {
    clock: deps.clock,
    queueEngine: deps.queueEngine,
    alertManager: deps.alertManager,
    repository: deps.repository,
    policy: deps.policy,
  });

  await app.ready();
  return app;
}
