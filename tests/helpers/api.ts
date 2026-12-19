import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import {
  buildApp,
  type CrearSistemaOptions,
  crearSistema,
  depsApp,
  type Sistema,
} from '../../src/api_cli/index.js';
import type { Clock } from '../../src/domain/index.js';
import { INPUT_DIR } from './paths.js';

export interface AppDePrueba {
  readonly sistema: Sistema;
  readonly app: FastifyInstance;
}

export type OpcionesExtra = Partial<Omit<CrearSistemaOptions, 'inputDir' | 'dataDir' | 'clock'>>;

/** Sistema real sobre un `dataDir` temporal + app Fastify lista para `inject()`. */
export async function crearAppDePrueba(
  dataDir: string,
  clock: Clock,
  extra: OpcionesExtra = {},
): Promise<AppDePrueba> {
  const sistema = await crearSistema({
    inputDir: INPUT_DIR,
    dataDir,
    clock,
    operatorId: 'test-api',
    // Puerto reservado "discard": cualquier llamada real falla rápido si no se sobrescribe.
    bedBaseUrl: 'http://127.0.0.1:9',
    ...extra,
  });
  const app = await buildApp(depsApp(sistema));
  return { sistema, app };
}

/** Cuerpo JSON de una respuesta de `inject()` como `unknown` (se valida en cada prueba). */
export function json(res: LightMyRequestResponse): unknown {
  return res.json<unknown>();
}
