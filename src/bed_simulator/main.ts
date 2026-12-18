import path from 'node:path';
import { z } from 'zod';
import {
  formatZodIssues,
  loadBoxesConfig,
  loadSistemaCamasConfig,
  SystemClock,
} from '../domain/index.js';
import { crearSimuladorCamas } from './server.js';

/** Overrides opcionales por entorno; el resto sale de `input/sistema_camas.json`. */
const EnvSchema = z.object({
  BED_SIM_PORT: z.coerce.number().int().min(0).max(65_535).optional(),
  BED_SIM_SEED: z.coerce.number().int().optional(),
  BED_SIM_FAST: z.enum(['0', '1']).optional(),
});

const HOST = '127.0.0.1';
const INPUT_DIR = path.resolve(import.meta.dirname, '..', '..', 'input');

async function main(): Promise<void> {
  const env = EnvSchema.safeParse(process.env);
  if (!env.success) {
    throw new Error(`Variables de entorno inválidas: ${formatZodIssues(env.error).join('; ')}`);
  }
  const clock = new SystemClock();
  const [config, boxes] = await Promise.all([
    loadSistemaCamasConfig({ inputDir: INPUT_DIR }),
    loadBoxesConfig({ inputDir: INPUT_DIR }),
  ]);
  const seed = env.data.BED_SIM_SEED ?? clock.now().getTime() % 0x1_0000_0000;
  const fastMode = env.data.BED_SIM_FAST === '1';
  const port = env.data.BED_SIM_PORT ?? config.simulador.puerto;

  const simulador = crearSimuladorCamas({ boxes, config, seed, fastMode, clock, logger: true });
  const cerrar = (): void => {
    simulador.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGINT', cerrar);
  process.once('SIGTERM', cerrar);

  await simulador.app.listen({ host: HOST, port });
  simulador.app.log.info({ seed, fastMode }, 'Simulador de camas listo');
}

main().catch((error: unknown) => {
  process.stderr.write(`No se pudo iniciar el simulador de camas: ${String(error)}\n`);
  process.exit(1);
});
