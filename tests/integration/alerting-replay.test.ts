import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AlertManager, loadAlertasSaturacionConfig } from '../../src/alerting/index.js';
import { InMemoryAuditLogger } from '../../src/audit/index.js';
import { BoxManager } from '../../src/box_manager/index.js';
import {
  type EventoClinico,
  loadBoxesConfig,
  ManualClock,
  parseFechaHora,
} from '../../src/domain/index.js';
import {
  IngestionService,
  loadEventosJsonl,
  ordenarCronologicamente,
  validarEvento,
} from '../../src/ingestion/index.js';
import { loadQueuePolicy, QueueEngine } from '../../src/queue_engine/index.js';
import { HybridStateRepository } from '../../src/storage/index.js';
import { NotificadorEspia } from '../helpers/alerting.js';
import { createTempDir, INPUT_DIR, removeDir } from '../helpers/paths.js';

const EjemplosSchema = z.object({
  dia_completo: z.object({
    corte: z.string(),
    cola_esperada: z.array(
      z.object({ paciente_id: z.string(), categoria_efectiva: z.number(), escalada: z.boolean() }),
    ),
    alertas_saturacion_a_lo_largo_del_dia: z.array(z.string()),
  }),
});
type DiaCompleto = z.infer<typeof EjemplosSchema>['dia_completo'];

async function loadDiaCompleto(): Promise<DiaCompleto> {
  const raw = await readFile(path.join(INPUT_DIR, 'ejemplos_aceptacion.json'), 'utf8');
  return EjemplosSchema.parse(JSON.parse(raw)).dia_completo;
}

async function loadEventosOrdenados(): Promise<EventoClinico[]> {
  const lineas = await loadEventosJsonl({ inputDir: INPUT_DIR });
  const eventos = lineas.map((linea) => {
    const result = validarEvento(linea);
    if (!result.ok) {
      throw result.error;
    }
    return result.evento;
  });
  return ordenarCronologicamente(eventos);
}

/** `YYYY-MM-DDTHH:mm`, el formato de `input/ejemplos_aceptacion.json`. */
const minuto = (iso: string): string => iso.slice(0, 16);

describe('alertas de saturación R7 contra input/eventos.jsonl', () => {
  let dir: string;
  let esperado: DiaCompleto;
  let eventos: EventoClinico[];

  beforeEach(async () => {
    dir = await createTempDir('alertas-replay');
    esperado = await loadDiaCompleto();
    eventos = await loadEventosOrdenados();
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  /** Replay evento a evento con el reloj en la `fecha_hora` de cada evento. */
  async function replay(hasta?: string): Promise<{
    alertas: AlertManager;
    cola: QueueEngine;
    notificador: NotificadorEspia;
  }> {
    const clock = new ManualClock(parseFechaHora(eventos[0]?.fecha_hora ?? '2026-12-16T06:00'));
    const repo = new HybridStateRepository({ dataDir: dir, clock });
    const audit = new InMemoryAuditLogger(clock);
    const policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
    const cola = new QueueEngine({ repo, audit, clock, policy, operatorId: 'replay' });
    const boxesConfig = await loadBoxesConfig({ inputDir: INPUT_DIR });
    const boxes = new BoxManager({
      repo,
      audit,
      clock,
      queue: cola,
      config: boxesConfig,
      operatorId: 'replay',
    });
    await boxes.sincronizarInventario();
    const notificador = new NotificadorEspia();
    const alertas = new AlertManager({
      repo,
      audit,
      clock,
      cola,
      config: await loadAlertasSaturacionConfig({ inputDir: INPUT_DIR }),
      operatorId: 'replay',
      notificador,
    });
    const ingesta = new IngestionService({
      repo,
      audit,
      operatorId: 'replay',
      escalador: cola,
      boxes,
      saturacion: alertas,
    });
    const limite = hasta === undefined ? undefined : parseFechaHora(hasta).getTime();
    for (const evento of eventos) {
      const at = parseFechaHora(evento.fecha_hora);
      if (limite !== undefined && at.getTime() > limite) {
        break;
      }
      clock.set(at);
      await ingesta.ingestarEvento(evento);
    }
    if (hasta !== undefined) {
      clock.set(parseFechaHora(hasta));
    }
    return { alertas, cola, notificador };
  }

  it('hasta las 12:00: alertas y cola coinciden con ejemplos_aceptacion.json', async () => {
    const { alertas, cola, notificador } = await replay(esperado.corte);

    const horas = (await alertas.getAlertasSaturacion()).map((a) => minuto(a.emitida_at));
    const esperadas = esperado.alertas_saturacion_a_lo_largo_del_dia.filter(
      (hora) => hora <= esperado.corte,
    );
    expect(esperadas).toEqual([
      '2026-12-16T07:14',
      '2026-12-16T08:18',
      '2026-12-16T10:06',
      '2026-12-16T11:08',
    ]);
    expect(horas).toEqual(esperadas);
    expect(notificador.recibidas.map((a) => minuto(a.emitida_at))).toEqual(esperadas);
    expect(notificador.recibidas.every((a) => a.categoria === 'C3')).toBe(true);

    expect(
      cola.getCola().map(({ paciente_id, categoria_efectiva, escalada }) => ({
        paciente_id,
        categoria_efectiva,
        escalada,
      })),
    ).toEqual(esperado.cola_esperada);
  });

  it('día completo: las 11 alertas de saturación esperadas', async () => {
    const { alertas } = await replay();
    const horas = (await alertas.getAlertasSaturacion()).map((a) => minuto(a.emitida_at));
    expect(horas).toEqual(esperado.alertas_saturacion_a_lo_largo_del_dia);
  });
});
