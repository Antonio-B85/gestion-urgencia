import path from 'node:path';
import { ManualClock, PathSecurityError, resolveWithin } from '../domain/index.js';
import {
  IngestionReadError,
  loadEventosJsonl,
  primerInstante,
  reproducirEventos,
} from '../ingestion/index.js';
import { enriquecerCola, type FilaColaVista } from '../queue_engine/index.js';
import { crearSistema } from './composition.js';
import { type CliArgs, DATA_ROOT, leerArgsCli, PROJECT_ROOT, resolverDataDir } from './config.js';
import { HttpValidationError, mapearError } from './errors.js';

export interface SalidaCli {
  write(texto: string): unknown;
}

export interface ContextoCli {
  /** Raíz contra la que se confina `--input` (y de donde se lee `input/`). */
  readonly projectRoot: string;
  /** Raíz contra la que se confina `--data-dir`. */
  readonly dataRoot: string;
  readonly stdout: SalidaCli;
  readonly stderr: SalidaCli;
}

const CONTEXTO_POR_DEFECTO: ContextoCli = {
  projectRoot: PROJECT_ROOT,
  dataRoot: DATA_ROOT,
  stdout: process.stdout,
  stderr: process.stderr,
};

/**
 * `npm run procesar-lote -- [--input <ruta>] [--hasta <ISO>] [--data-dir <ruta>] [--clean] [--json]`.
 * Devuelve el código de salida: `0` éxito, `1` argumentos inválidos, ruta insegura o error.
 */
export async function ejecutarCli(
  argv: readonly string[],
  ctx: ContextoCli = CONTEXTO_POR_DEFECTO,
): Promise<number> {
  try {
    const args = leerArgsCli(argv);
    const reporte = await procesarLote(args, ctx);
    ctx.stdout.write(
      args.json ? `${JSON.stringify(reporte, null, 2)}\n` : formatearReporte(reporte),
    );
    return 0;
  } catch (error: unknown) {
    ctx.stderr.write(`Error: ${mensajeCli(error)}\n`);
    return 1;
  }
}

async function procesarLote(args: CliArgs, ctx: ContextoCli): Promise<ReporteLote> {
  const inputPath = resolveWithin(ctx.projectRoot, args.input);
  const dataDir = resolverDataDir(ctx.dataRoot, args['data-dir']);
  const lineas = await loadEventosJsonl({
    inputDir: path.dirname(inputPath),
    fileName: path.basename(inputPath),
  });
  const inicio = args.hasta ?? primerInstante(lineas);
  if (inicio === null) {
    throw new HttpValidationError('El archivo no contiene eventos válidos ni se indicó --hasta');
  }
  const clock = new ManualClock(inicio);
  const sistema = await crearSistema({
    inputDir: path.join(ctx.projectRoot, 'input'),
    dataDir,
    clock,
    clean: args.clean,
    operatorId: 'cli',
  });
  const replay = await reproducirEventos({
    ingesta: sistema.ingestion,
    reloj: clock,
    lineas,
    ...(args.hasta === undefined ? {} : { hasta: args.hasta }),
  });
  const { metricas, lineas_corruptas } = await sistema.auditorService.getMetricasAuditoria();
  return {
    reloj: clock.now().toISOString(),
    eventos: {
      recibidos: replay.recibidos,
      fuera_de_corte: replay.fuera_de_corte,
      procesados: replay.aceptados + replay.duplicados + replay.rechazados.length,
      aceptados: replay.aceptados,
      duplicados: replay.duplicados,
      rechazados: replay.rechazados.map(({ event_id, reason }) => ({ event_id, reason })),
      invalidos: replay.invalidos.map(({ event_id, issues }) => ({ event_id, issues })),
    },
    cola: enriquecerCola(sistema.queueEngine.getCola(), sistema.policy),
    escalamientos: metricas.escalamientos,
    boxes: sistema.boxManager.listarBoxes(),
    alertas_r7: await sistema.alertManager.getAlertasSaturacion(),
    metricas,
    lineas_corruptas,
    archivado: sistema.archivo?.archivados ?? [],
  };
}

type ReporteLote = {
  readonly reloj: string;
  readonly eventos: {
    readonly recibidos: number;
    readonly fuera_de_corte: number;
    readonly procesados: number;
    readonly aceptados: number;
    readonly duplicados: number;
    readonly rechazados: readonly { event_id: string; reason: string }[];
    readonly invalidos: readonly { event_id: string | null; issues: string[] }[];
  };
  readonly cola: readonly FilaColaVista[];
} & Record<string, unknown>;

function formatearReporte(reporte: ReporteLote): string {
  const { eventos } = reporte;
  const lineas = [
    `Reloj: ${reporte.reloj}`,
    `Eventos: ${String(eventos.recibidos)} recibidos, ${String(eventos.procesados)} procesados, ` +
      `${String(eventos.aceptados)} aceptados, ${String(eventos.duplicados)} duplicados, ` +
      `${String(eventos.rechazados.length)} rechazados, ${String(eventos.invalidos.length)} inválidos, ` +
      `${String(eventos.fuera_de_corte)} fuera de corte`,
    `Rechazados: ${eventos.rechazados.map((r) => `${r.event_id} (${r.reason})`).join(', ') || '-'}`,
    '',
    'Cola MAIN_QUEUE (R3):',
    ...reporte.cola.map(
      (f) =>
        `  ${String(f.posicion).padStart(2)}. ${f.paciente_id.padEnd(10)} ${f.categoria} ` +
        `${f.estado.padEnd(16)} espera ${String(f.tiempo_espera_minutos).padStart(4)} min / ` +
        `objetivo ${String(f.tiempo_objetivo_minutos)}${f.excedido ? '  EXCEDIDO' : ''}` +
        (f.escalado ? '  ESCALADO' : ''),
    ),
    '',
    'Use --json para el reporte completo (boxes, alertas R7 y métricas de auditoría).',
  ];
  return `${lineas.join('\n')}\n`;
}

/** Mensaje de error para consola: sin stack ni rutas absolutas. */
function mensajeCli(error: unknown): string {
  if (error instanceof HttpValidationError) {
    return [error.message, ...error.issues].join('; ');
  }
  if (error instanceof PathSecurityError) {
    return 'Ruta insegura: debe quedar dentro del proyecto (--input) o de data/ (--data-dir)';
  }
  if (error instanceof IngestionReadError) {
    return 'No se pudo leer el archivo de eventos indicado en --input';
  }
  return mapearError(error).cuerpo.mensaje;
}

const esPuntoDeEntrada =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === import.meta.filename;

if (esPuntoDeEntrada) {
  void ejecutarCli(process.argv.slice(2)).then((codigo) => {
    process.exitCode = codigo;
  });
}
