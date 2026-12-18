import {
  loadReglasEscalamiento,
  loadTiemposObjetivo,
  type ReglasEscalamiento,
  type TiemposObjetivo,
} from '../domain/index.js';

/** Parámetros de la cola leídos desde `input/` (sin valores hardcodeados). */
export interface QueuePolicy {
  readonly tiempos: TiemposObjetivo;
  readonly reglas: ReglasEscalamiento;
}

export interface LoadQueuePolicyOptions {
  readonly inputDir: string;
  readonly tiemposFileName?: string;
  readonly reglasFileName?: string;
}

export async function loadQueuePolicy(options: LoadQueuePolicyOptions): Promise<QueuePolicy> {
  const [tiempos, reglas] = await Promise.all([
    loadTiemposObjetivo({
      inputDir: options.inputDir,
      ...(options.tiemposFileName === undefined ? {} : { fileName: options.tiemposFileName }),
    }),
    loadReglasEscalamiento({
      inputDir: options.inputDir,
      ...(options.reglasFileName === undefined ? {} : { fileName: options.reglasFileName }),
    }),
  ]);
  return { tiempos, reglas };
}
