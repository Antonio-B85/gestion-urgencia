import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileAuditLogger } from '../../src/audit/index.js';
import { BoxManager } from '../../src/box_manager/index.js';
import { loadBoxesConfig, ManualClock } from '../../src/domain/index.js';
import { IngestionService } from '../../src/ingestion/index.js';
import { loadQueuePolicy, QueueEngine } from '../../src/queue_engine/index.js';
import { HybridStateRepository } from '../../src/storage/index.js';
import { fecha } from '../helpers/pacientes.js';
import { createTempDir, INPUT_DIR, removeDir } from '../helpers/paths.js';

interface Sistema {
  readonly clock: ManualClock;
  readonly repo: HybridStateRepository;
  readonly audit: FileAuditLogger;
  readonly ingesta: IngestionService;
  readonly cola: QueueEngine;
  readonly boxes: BoxManager;
}

async function crearSistema(dataDir: string, ahora: string): Promise<Sistema> {
  const clock = new ManualClock(fecha(ahora));
  const repo = new HybridStateRepository({ dataDir, clock });
  await repo.restore();
  const audit = new FileAuditLogger({ dataDir, clock });
  const policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
  const config = await loadBoxesConfig({ inputDir: INPUT_DIR });
  const cola = new QueueEngine({ repo, audit, clock, policy, operatorId: 'ciclo' });
  const boxes = new BoxManager({ repo, audit, clock, queue: cola, config, operatorId: 'ciclo' });
  await boxes.sincronizarInventario();
  const ingesta = new IngestionService({
    repo,
    audit,
    operatorId: 'ciclo',
    escalador: cola,
    boxes,
  });
  return { clock, repo, audit, ingesta, cola, boxes };
}

describe('ciclo completo de un box', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('ciclo-box');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('llegada → triage → cola → despacho → alta → box libre, con snapshot', async () => {
    const s = await crearSistema(dir, '2026-12-16T10:00');
    await s.ingesta.ingestarEvento({
      event_id: 'EV-1',
      paciente_id: 'PAC-1',
      tipo: 'llegada',
      fecha_hora: '2026-12-16T09:50',
    });
    await s.ingesta.ingestarEvento({
      event_id: 'EV-2',
      paciente_id: 'PAC-1',
      tipo: 'triage',
      fecha_hora: '2026-12-16T09:55',
      categoria: 2,
    });
    expect(s.cola.getCola().map((e) => e.paciente_id)).toEqual(['PAC-1']);

    const despacho = await s.boxes.despacharSiguiente();
    expect(despacho).toMatchObject({ resultado: 'asignado', box_id: 'BOX-1' });
    expect(s.cola.getCola()).toEqual([]);

    // Tras reiniciar, el box sigue ocupado por PAC-1.
    const reiniciado = await crearSistema(dir, '2026-12-16T10:30');
    expect(reiniciado.repo.getBox('BOX-1')).toMatchObject({
      estado: 'ocupado',
      paciente_id: 'PAC-1',
    });

    const alta = await reiniciado.ingesta.ingestarEvento({
      event_id: 'EV-3',
      paciente_id: 'PAC-1',
      tipo: 'alta',
      fecha_hora: '2026-12-16T10:30',
    });
    expect(alta).toMatchObject({ resultado: 'aceptado', estado: 'de_alta' });
    expect(reiniciado.repo.getBox('BOX-1')).toEqual({ box_id: 'BOX-1', estado: 'libre' });

    const final = await crearSistema(dir, '2026-12-16T10:31');
    expect(final.boxes.listarBoxes().every((box) => box.estado === 'libre')).toBe(true);
    expect(await final.audit.query({ action: 'BOX_ASIGNADO' })).toHaveLength(1);
    expect(await final.audit.query({ action: 'BOX_LIBERADO' })).toHaveLength(1);
  });
});
