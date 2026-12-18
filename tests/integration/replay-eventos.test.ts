import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FileAuditLogger } from '../../src/audit/index.js';
import { ManualClock } from '../../src/domain/index.js';
import { IngestionService, loadEventosJsonl } from '../../src/ingestion/index.js';
import { loadQueuePolicy, QueueEngine, type QueueEntry } from '../../src/queue_engine/index.js';
import { HybridStateRepository } from '../../src/storage/index.js';
import { fecha } from '../helpers/pacientes.js';
import { createTempDir, INPUT_DIR, removeDir } from '../helpers/paths.js';

const ColaEsperadaSchema = z.array(
  z.object({
    paciente_id: z.string(),
    categoria_efectiva: z.number(),
    escalada: z.boolean(),
    motivo: z.string().nullable().optional(),
  }),
);

const EjemplosSchema = z.object({
  criterios_1_y_2: z.object({ corte: z.string(), cola_esperada: ColaEsperadaSchema }),
  dia_completo: z.object({
    corte: z.string(),
    eventos_hasta_el_corte: z.number(),
    duplicados_ignorados: z.number(),
    rechazados: z.array(z.string()),
    cola_esperada: ColaEsperadaSchema,
  }),
});
type Ejemplos = z.infer<typeof EjemplosSchema>;

const LineaPacienteSchema = z.looseObject({ paciente_id: z.string() });

async function loadEjemplos(): Promise<Ejemplos> {
  const raw = await readFile(path.join(INPUT_DIR, 'ejemplos_aceptacion.json'), 'utf8');
  return EjemplosSchema.parse(JSON.parse(raw));
}

interface Sistema {
  readonly repo: HybridStateRepository;
  readonly audit: FileAuditLogger;
  readonly ingesta: IngestionService;
  readonly cola: QueueEngine;
}

async function crearSistema(dataDir: string, corte: string): Promise<Sistema> {
  const clock = new ManualClock(fecha(corte));
  const repo = new HybridStateRepository({ dataDir, clock });
  await repo.restore();
  const audit = new FileAuditLogger({ dataDir, clock });
  const policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
  const cola = new QueueEngine({ repo, audit, clock, policy, operatorId: 'replay' });
  const ingesta = new IngestionService({ repo, audit, operatorId: 'replay', escalador: cola });
  return { repo, audit, ingesta, cola };
}

const resumen = (cola: readonly QueueEntry[]): unknown[] =>
  cola.map(({ paciente_id, categoria_efectiva, escalada }) => ({
    paciente_id,
    categoria_efectiva,
    escalada,
  }));

describe('replay de input/eventos.jsonl', () => {
  let dir: string;
  let ejemplos: Ejemplos;
  let lineas: string[];

  beforeEach(async () => {
    dir = await createTempDir('replay');
    ejemplos = await loadEjemplos();
    lineas = await loadEventosJsonl({ inputDir: INPUT_DIR });
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('criterios 1 y 2: cola de PAC-101…104 a las 11:05', async () => {
    const { corte, cola_esperada } = ejemplos.criterios_1_y_2;
    const ids = new Set(['PAC-101', 'PAC-102', 'PAC-103', 'PAC-104']);
    const delCaso = lineas.filter((linea) =>
      ids.has(LineaPacienteSchema.parse(JSON.parse(linea)).paciente_id),
    );
    const sistema = await crearSistema(dir, corte);

    await sistema.ingesta.ingestarLote(delCaso, { hasta: fecha(corte) });

    const cola = sistema.cola.getCola();
    expect(
      cola.map(({ paciente_id, categoria_efectiva, escalada, motivo }) => ({
        paciente_id,
        categoria_efectiva,
        escalada,
        motivo,
      })),
    ).toEqual(cola_esperada);
  });

  it('día completo hasta las 12:00: conteos, rechazos, cola y auditoría', async () => {
    const esperado = ejemplos.dia_completo;
    const sistema = await crearSistema(dir, esperado.corte);

    const report = await sistema.ingesta.ingestarLote(lineas, { hasta: fecha(esperado.corte) });

    expect(report.recibidos - report.fuera_de_corte).toBe(esperado.eventos_hasta_el_corte);
    expect(report.invalidos).toEqual([]);
    expect(report.duplicados).toBe(esperado.duplicados_ignorados);
    expect(report.rechazados.map((r) => r.event_id).sort()).toEqual(
      [...esperado.rechazados].sort(),
    );
    expect(resumen(sistema.cola.getCola())).toEqual(esperado.cola_esperada);

    const escalados = esperado.cola_esperada.filter((p) => p.escalada).length;
    expect(report.escalamientos).toBeGreaterThanOrEqual(escalados);
    expect(await sistema.audit.query({ action: 'EVENTO_DUPLICADO' })).toHaveLength(
      esperado.duplicados_ignorados,
    );
    expect(await sistema.audit.query({ action: 'EVENTO_RECHAZADO' })).toHaveLength(
      esperado.rechazados.length,
    );
  });

  it('el snapshot restaura la misma cola y reingestar no cambia nada', async () => {
    const { corte, cola_esperada, eventos_hasta_el_corte } = ejemplos.dia_completo;
    const primero = await crearSistema(dir, corte);
    await primero.ingesta.ingestarLote(lineas, { hasta: fecha(corte) });

    const segundo = await crearSistema(dir, corte);
    expect(resumen(segundo.cola.getCola())).toEqual(cola_esperada);

    const report = await segundo.ingesta.ingestarLote(lineas, { hasta: fecha(corte) });
    expect(report).toMatchObject({
      aceptados: 0,
      duplicados: eventos_hasta_el_corte,
      rechazados: [],
      escalamientos: 0,
    });
    expect(resumen(segundo.cola.getCola())).toEqual(cola_esperada);
  });
});
