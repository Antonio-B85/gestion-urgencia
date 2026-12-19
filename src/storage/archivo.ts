import { mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { type Clock, hasErrorCode, resolveWithin } from '../domain/index.js';

export const ARCHIVO_DIR = 'archivo';
const MAX_INTENTOS_CARPETA = 100;

export interface ArchivarDatosOptions {
  readonly dataDir: string;
  readonly clock: Clock;
  /** Nombres de archivo dentro de `dataDir` (p. ej. `state.snapshot.json`, `audit.jsonl`). */
  readonly archivos: readonly string[];
}

export interface ResultadoArchivo {
  /** Carpeta creada, o `null` si no había nada que archivar. */
  readonly carpeta: string | null;
  readonly archivados: string[];
}

/**
 * Arranque limpio sin destruir datos: mueve (`fs.rename`) los archivos existentes a
 * `dataDir/archivo/<ISO>/`. Nunca trunca ni borra; la bitácora conserva su contenido
 * íntegro en la carpeta de archivo. Todas las rutas se confinan con `resolveWithin`.
 */
export async function archivarDatos(options: ArchivarDatosOptions): Promise<ResultadoArchivo> {
  const origenes = options.archivos.map((nombre) => ({
    nombre,
    ruta: resolveWithin(options.dataDir, nombre),
  }));
  const existentes: typeof origenes = [];
  for (const origen of origenes) {
    if (await existe(origen.ruta)) {
      existentes.push(origen);
    }
  }
  if (existentes.length === 0) {
    return { carpeta: null, archivados: [] };
  }
  const carpeta = await crearCarpetaUnica(options.dataDir, options.clock);
  for (const origen of existentes) {
    await rename(origen.ruta, resolveWithin(carpeta, path.basename(origen.nombre)));
  }
  return { carpeta, archivados: existentes.map((origen) => origen.nombre) };
}

async function existe(ruta: string): Promise<boolean> {
  try {
    await stat(ruta);
    return true;
  } catch (error: unknown) {
    if (hasErrorCode(error, 'ENOENT')) {
      return false;
    }
    throw error;
  }
}

/** Crea `archivo/<ISO>` (o `<ISO>-n` si ya existe) sin reutilizar carpetas previas. */
async function crearCarpetaUnica(dataDir: string, clock: Clock): Promise<string> {
  const base = resolveWithin(dataDir, ARCHIVO_DIR);
  await mkdir(base, { recursive: true });
  const sello = clock.now().toISOString().replace(/[:.]/g, '-');
  for (let intento = 0; intento < MAX_INTENTOS_CARPETA; intento += 1) {
    const nombre = intento === 0 ? sello : `${sello}-${String(intento)}`;
    const carpeta = resolveWithin(base, nombre);
    try {
      await mkdir(carpeta);
      return carpeta;
    } catch (error: unknown) {
      if (!hasErrorCode(error, 'EEXIST')) {
        throw error;
      }
    }
  }
  throw new Error(`No se pudo crear una carpeta de archivo única en ${base}`);
}
