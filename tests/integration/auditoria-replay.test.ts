import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditorService, FileAuditLogger } from '../../src/audit/index.js';
import { BedAllocator, BedClientError, type ClienteCamas } from '../../src/bed_allocator/index.js';
import { BoxManager } from '../../src/box_manager/index.js';
import { loadBoxesConfig, ManualClock } from '../../src/domain/index.js';
import { IngestionService, loadEventosJsonl } from '../../src/ingestion/index.js';
import { loadQueuePolicy, QueueEngine } from '../../src/queue_engine/index.js';
import { HybridStateRepository } from '../../src/storage/index.js';
import { fecha } from '../helpers/pacientes.js';
import { createTempDir, INPUT_DIR, removeDir } from '../helpers/paths.js';

const EjemplosSchema = z.object({
  dia_completo: z.object({
    corte: z.string(),
    duplicados_ignorados: z.number(),
    rechazados: z.array(z.string()),
    cola_esperada: z.array(z.object({ paciente_id: z.string(), escalada: z.boolean() })),
  }),
});

const LineaSchema = z.looseObject({ event_id: z.string(), paciente_id: z.string() });

/** Cliente de camas que siempre agota sus reintentos por timeout (`R6` / `CA6`). */
const clienteCaido: ClienteCamas = {
  asignar: () =>
    Promise.reject(
      new BedClientError('sin respuesta', {
        kind: 'TIMEOUT',
        metricas: { intentos: 3, reintentos: 2, timeouts: 3, fallos_503: 0, errores_red: 0 },
      }),
    ),
};

interface Sistema {
  readonly audit: FileAuditLogger;
  readonly ingesta: IngestionService;
  readonly camas: BedAllocator;
}

async function crearSistema(dataDir: string, corte: string): Promise<Sistema> {
  const clock = new ManualClock(fecha(corte));
  const repo = new HybridStateRepository({ dataDir, clock });
  await repo.restore();
  const audit = new FileAuditLogger({ dataDir, clock });
  const policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
  const config = await loadBoxesConfig({ inputDir: INPUT_DIR });
  const cola = new QueueEngine({ repo, audit, clock, policy, operatorId: 'auditoria' });
  const boxes = new BoxManager({
    repo,
    audit,
    clock,
    queue: cola,
    config,
    operatorId: 'auditoria',
  });
  await boxes.sincronizarInventario();
  const ingesta = new IngestionService({
    repo,
    audit,
    operatorId: 'auditoria',
    escalador: cola,
    boxes,
  });
  const camas = new BedAllocator({
    repo,
    audit,
    clock,
    cliente: clienteCaido,
    boxes,
    cola,
    operatorId: 'auditoria',
  });
  return { audit, ingesta, camas };
}

describe('auditoría sobre los registros reales del replay', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('auditoria-replay');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('hasta las 12:00: métricas, historiales por evento y por paciente', async () => {
    const raw = await readFile(path.join(INPUT_DIR, 'ejemplos_aceptacion.json'), 'utf8');
    const esperado = EjemplosSchema.parse(JSON.parse(raw)).dia_completo;
    const lineas = await loadEventosJsonl({ inputDir: INPUT_DIR });
    const sistema = await crearSistema(dir, esperado.corte);

    const report = await sistema.ingesta.ingestarLote(lineas, { hasta: fecha(esperado.corte) });
    const auditor = new AuditorService(sistema.audit);
    const { metricas, lineas_corruptas } = await auditor.getMetricasAuditoria();

    expect(lineas_corruptas).toEqual([]);
    expect(metricas.ingesta).toMatchObject({
      duplicados: esperado.duplicados_ignorados,
      rechazos_secuencia: esperado.rechazados.length,
      rechazos_validacion: 0,
    });
    expect(metricas.escalamientos.total).toBe(report.escalamientos);
    expect(metricas.escalamientos.total).toBeGreaterThanOrEqual(
      esperado.cola_esperada.filter((p) => p.escalada).length,
    );
    // 14 BOX_OCUPADO (ver replay-eventos.test.ts) + egresos sin box de los desplazados.
    const ocupados = await auditor.consultar({ action: 'BOX_CONFLICTO', notes: 'BOX_OCUPADO' });
    const egresos = await auditor.consultar({ action: 'BOX_CONFLICTO', notes: 'EGRESO_SIN_BOX' });
    expect(ocupados.registros).toHaveLength(14);
    expect(metricas.camas).toMatchObject({
      conflictos: ocupados.registros.length + egresos.registros.length,
      contingencias_r6: 0,
      solicitudes: 0,
    });

    // R1 / CA3: cada duplicado se ve junto a su procesamiento original.
    const duplicados = await auditor.consultar({ action: 'EVENTO_DUPLICADO' });
    expect(duplicados.registros).toHaveLength(esperado.duplicados_ignorados);
    for (const dup of duplicados.registros) {
      const { registros } = await auditor.getHistorialEvento(dup.event_id);
      expect(registros.map((e) => e.action)).toContain('EVENTO_DUPLICADO');
      expect(registros.length).toBeGreaterThanOrEqual(2);
    }

    // CA4: cada rechazo esperado queda auditado bajo su event_id.
    for (const eventId of esperado.rechazados) {
      const { registros } = await auditor.getHistorialEvento(eventId);
      expect(registros.map((e) => e.action)).toContain('EVENTO_RECHAZADO');
    }

    // CA2: PAC-204 (escalado) tiene llegada, triage y escalamiento en ese orden.
    const pac204 = await auditor.getHistorialPaciente('PAC-204');
    const acciones = pac204.registros.map((e) => `${e.action}:${e.details.notes ?? ''}`);
    const llegada = acciones.findIndex((a) => a.startsWith('EVENTO_ACEPTADO:llegada'));
    const triage = acciones.findIndex((a) => a.startsWith('EVENTO_ACEPTADO:triage'));
    const escalamiento = acciones.findIndex((a) => a.startsWith('ESCALAMIENTO:'));
    expect(llegada).toBeGreaterThanOrEqual(0);
    expect(triage).toBeGreaterThan(llegada);
    expect(escalamiento).toBeGreaterThan(triage);

    // BOX_CONFLICTO de EV-0015: aparece para el nuevo ocupante y para el desplazado.
    const linea = lineas
      .map((l) => LineaSchema.parse(JSON.parse(l)))
      .find((l) => l.event_id === 'EV-0015');
    const conflicto = (await auditor.getHistorialEvento('EV-0015')).registros.find(
      (e) => e.action === 'BOX_CONFLICTO',
    );
    const desplazado = /ocupado por (.+?);/.exec(conflicto?.details.notes ?? '')?.[1];
    expect(linea).toBeDefined();
    expect(desplazado).toBeDefined();
    for (const pacienteId of [linea?.paciente_id ?? '', desplazado ?? '']) {
      const { registros } = await auditor.getHistorialPaciente(pacienteId);
      expect(registros).toContainEqual(conflicto);
    }
  });

  it('R6 / CA6: una contingencia de camas se refleja en métricas e historial', async () => {
    const sistema = await crearSistema(dir, '2026-12-16T10:00');
    await sistema.ingesta.ingestarEvento({
      event_id: 'LLE-R6',
      paciente_id: 'PAC-R6',
      tipo: 'llegada',
      fecha_hora: '2026-12-16T09:40',
    });
    await sistema.ingesta.ingestarEvento({
      event_id: 'TRI-R6',
      paciente_id: 'PAC-R6',
      tipo: 'triage',
      fecha_hora: '2026-12-16T09:45',
      categoria: 3,
    });

    const resultado = await sistema.camas.solicitarBox('PAC-R6');
    expect(resultado).toMatchObject({ resultado: 'contingencia', motivo: 'TIMEOUT' });

    const auditor = new AuditorService(sistema.audit);
    const { metricas } = await auditor.getMetricasAuditoria();
    expect(metricas.camas).toMatchObject({
      solicitudes: 1,
      fallos: 1,
      contingencias_r6: 1,
      asignaciones: 0,
    });
    const { registros } = await auditor.getHistorialPaciente('PAC-R6');
    expect(registros.map((e) => e.action)).toEqual([
      'EVENTO_ACEPTADO',
      'EVENTO_ACEPTADO',
      'BOX_SOLICITADO',
      'BOX_FALLIDO',
    ]);
    expect(registros[2]?.event_id).toBe('SOL-PAC-R6');
    expect(registros[3]?.event_id.startsWith('CAM-PAC-R6-')).toBe(true);
  });
});
