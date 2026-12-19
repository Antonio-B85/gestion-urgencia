import { type Clock, ManualClock, SystemClock } from '../domain/index.js';
import { buildApp } from './app.js';
import { crearSistema, depsApp } from './composition.js';
import {
  arranqueLimpio,
  type EnvConfig,
  INPUT_DIR,
  leerEnv,
  PROJECT_ROOT,
  resolverDataDir,
} from './config.js';
import { HttpValidationError } from './errors.js';

function crearReloj(env: EnvConfig): Clock {
  if (env.CLOCK_MODE === 'manual' && env.CLOCK_INICIO !== undefined) {
    return new ManualClock(env.CLOCK_INICIO);
  }
  return new SystemClock();
}

/** Servidor HTTP principal (`npm run dev` / `npm start`). */
async function main(): Promise<void> {
  const env = leerEnv(process.env);
  const clock = crearReloj(env);
  const clean = arranqueLimpio(process.argv.slice(2), env);
  const sistema = await crearSistema({
    inputDir: INPUT_DIR,
    dataDir: resolverDataDir(PROJECT_ROOT, env.DATA_DIR),
    clock,
    clean,
    ...(env.BED_SIMULATOR_URL === undefined ? {} : { bedBaseUrl: env.BED_SIMULATOR_URL }),
  });
  const app = await buildApp(depsApp(sistema, true));

  let cerrando = false;
  const cerrar = (): void => {
    if (cerrando) {
      return;
    }
    cerrando = true;
    app
      .close()
      .then(() => sistema.repo.persist())
      .then(
        () => process.exit(0),
        () => process.exit(1),
      );
  };
  process.once('SIGINT', cerrar);
  process.once('SIGTERM', cerrar);

  await app.listen({ host: env.HOST, port: env.PORT });
  app.log.info(
    {
      clock_mode: env.CLOCK_MODE,
      clean,
      archivado: sistema.archivo?.archivados ?? [],
      bed_simulator_url: sistema.bedSimulatorUrl,
    },
    'API de urgencias lista (Swagger UI en /docs)',
  );
}

main().catch((error: unknown) => {
  const mensaje =
    error instanceof HttpValidationError
      ? `${error.message}: ${error.issues.join('; ')}`
      : error instanceof Error
        ? error.message
        : 'error desconocido';
  process.stderr.write(`No se pudo iniciar la API: ${mensaje}\n`);
  process.exit(1);
});
