import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type ContextoCli, ejecutarCli } from '../../src/api_cli/index.js';
import { createTempDir, INPUT_DIR, PROJECT_ROOT, removeDir } from '../helpers/paths.js';

const execFileAsync = promisify(execFile);

const EjemplosSchema = z.object({
  dia_completo: z.object({
    corte: z.string(),
    eventos_hasta_el_corte: z.number(),
    duplicados_ignorados: z.number(),
    rechazados: z.array(z.string()),
    cola_esperada: z.array(
      z.object({ paciente_id: z.string(), categoria_efectiva: z.number(), escalada: z.boolean() }),
    ),
    alertas_saturacion_a_lo_largo_del_dia: z.array(z.string()),
  }),
});

const ReporteSchema = z.looseObject({
  reloj: z.string(),
  eventos: z.looseObject({
    procesados: z.number(),
    duplicados: z.number(),
    rechazados: z.array(z.looseObject({ event_id: z.string() })),
    invalidos: z.array(z.unknown()),
  }),
  cola: z.array(
    z.looseObject({ paciente_id: z.string(), categoria: z.string(), escalado: z.boolean() }),
  ),
  alertas_r7: z.array(z.looseObject({ emitida_at: z.string(), categoria: z.string() })),
  metricas: z.looseObject({ ingesta: z.looseObject({ duplicados: z.number() }) }),
  lineas_corruptas: z.array(z.unknown()),
});

interface Captura {
  readonly ctx: ContextoCli;
  readonly salida: () => string;
  readonly errores: () => string;
}

function capturar(dataRoot: string): Captura {
  let salida = '';
  let errores = '';
  return {
    ctx: {
      projectRoot: PROJECT_ROOT,
      dataRoot,
      stdout: { write: (t: string) => (salida += t) },
      stderr: { write: (t: string) => (errores += t) },
    },
    salida: () => salida,
    errores: () => errores,
  };
}

describe('CLI procesar-lote', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('cli-lote');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('--hasta 2026-12-16T12:00:00Z reproduce input/ejemplos_aceptacion.json', async () => {
    const raw = await readFile(path.join(INPUT_DIR, 'ejemplos_aceptacion.json'), 'utf8');
    const esperado = EjemplosSchema.parse(JSON.parse(raw)).dia_completo;
    const captura = capturar(dir);

    const codigo = await ejecutarCli(
      ['--hasta', '2026-12-16T12:00:00Z', '--data-dir', 'corrida', '--json'],
      captura.ctx,
    );

    expect(captura.errores()).toBe('');
    expect(codigo).toBe(0);
    const reporte = ReporteSchema.parse(JSON.parse(captura.salida()));
    expect(reporte.reloj).toBe('2026-12-16T12:00:00.000Z');
    expect(reporte.eventos.procesados).toBe(esperado.eventos_hasta_el_corte);
    expect(reporte.eventos.duplicados).toBe(esperado.duplicados_ignorados);
    expect(reporte.metricas.ingesta.duplicados).toBe(esperado.duplicados_ignorados);
    expect(reporte.eventos.rechazados.map((r) => r.event_id)).toEqual(esperado.rechazados);
    expect(reporte.eventos.invalidos).toEqual([]);
    expect(reporte.lineas_corruptas).toEqual([]);
    expect(
      reporte.cola.map(({ paciente_id, categoria, escalado }) => ({
        paciente_id,
        categoria_efectiva: Number(categoria.slice(1)),
        escalada: escalado,
      })),
    ).toEqual(esperado.cola_esperada);
    const corte = esperado.corte;
    expect(reporte.alertas_r7.map((a) => a.emitida_at.slice(0, 16))).toEqual(
      esperado.alertas_saturacion_a_lo_largo_del_dia.filter((hora) => hora <= corte),
    );
    // Los archivos quedan confinados en dataRoot/corrida.
    await expect(readFile(path.join(dir, 'corrida', 'audit.jsonl'), 'utf8')).resolves.toContain(
      'EVENTO_ACEPTADO',
    );
  });

  it('sin --json imprime un resumen legible con la cola R3', async () => {
    const captura = capturar(dir);
    const codigo = await ejecutarCli(['--hasta', '2026-12-16T08:00'], captura.ctx);
    expect(codigo).toBe(0);
    expect(captura.salida()).toContain('Cola MAIN_QUEUE (R3):');
    expect(captura.salida()).toContain('Reloj: 2026-12-16T08:00:00.000Z');
  });

  it.each([
    [['--input', '../package.json'], 'Ruta insegura'],
    [['--input', '../../../../etc/passwd'], 'Ruta insegura'],
    [['--data-dir', '../../fuera'], 'Ruta insegura'],
    [['--input', 'input/no-existe.jsonl'], 'No se pudo leer'],
    [['--borrar-todo'], 'Argumentos inválidos'],
    [['--hasta', 'ayer'], 'Entrada inválida: Argumentos'],
  ])('rechaza %j con código 1 y mensaje sanitizado', async (argv, mensaje) => {
    const captura = capturar(dir);
    expect(await ejecutarCli(argv, captura.ctx)).toBe(1);
    expect(captura.errores()).toContain(mensaje);
    expect(captura.errores()).not.toContain(PROJECT_ROOT);
    expect(captura.salida()).toBe('');
  });

  it('el proceso real termina con código de salida 1 ante una ruta insegura', async () => {
    const resultado = await execFileAsync(
      process.execPath,
      ['--import', 'tsx', 'src/api_cli/cli.ts', '--input', '../fuera.jsonl'],
      { cwd: PROJECT_ROOT },
    ).then(
      () => ({ code: 0, stderr: '' }),
      (error: unknown) => z.looseObject({ code: z.number(), stderr: z.string() }).parse(error),
    );
    expect(resultado.code).toBe(1);
    expect(resultado.stderr).toContain('Ruta insegura');
  }, 30_000);
});
