import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryAuditLogger } from '../../../src/audit/index.js';
import { ManualClock } from '../../../src/domain/index.js';
import { IngestionService } from '../../../src/ingestion/index.js';
import { HybridStateRepository } from '../../../src/storage/index.js';
import { fecha } from '../../helpers/pacientes.js';
import { createTempDir, removeDir } from '../../helpers/paths.js';

const llegada = {
  event_id: 'EV-1',
  paciente_id: 'PAC-1',
  tipo: 'llegada',
  fecha_hora: '2026-12-16T08:00',
};
const triage = {
  event_id: 'EV-2',
  paciente_id: 'PAC-1',
  tipo: 'triage',
  fecha_hora: '2026-12-16T08:05',
  categoria: 3,
};
const atencion = {
  event_id: 'EV-3',
  paciente_id: 'PAC-1',
  tipo: 'inicio_atencion',
  fecha_hora: '2026-12-16T08:30',
  box: 'BOX-1',
};

describe('IngestionService', () => {
  let dir: string;
  let repo: HybridStateRepository;
  let audit: InMemoryAuditLogger;
  let service: IngestionService;

  beforeEach(async () => {
    dir = await createTempDir('ingesta');
    const clock = new ManualClock(fecha('2026-12-16T09:00'));
    repo = new HybridStateRepository({ dataDir: dir, clock });
    audit = new InMemoryAuditLogger(clock);
    service = new IngestionService({ repo, audit, operatorId: 'test' });
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  describe('idempotencia (CA3)', () => {
    it('ignora event_id repetidos dentro del mismo lote', async () => {
      const report = await service.ingestarLote([llegada, triage, llegada, triage]);
      expect(report).toMatchObject({ recibidos: 4, aceptados: 2, duplicados: 2 });
      expect(repo.listPacientes()).toHaveLength(1);
      expect(await audit.query({ action: 'EVENTO_DUPLICADO' })).toHaveLength(2);
    });

    it('ignora reenvíos individuales sin alterar transiciones', async () => {
      await service.ingestarLote([llegada, triage]);
      const antes = repo.getPaciente('PAC-1');

      expect(await service.ingestarEvento(triage)).toEqual({
        resultado: 'duplicado',
        event_id: 'EV-2',
      });
      expect(await service.ingestarEvento(JSON.stringify(llegada))).toMatchObject({
        resultado: 'duplicado',
      });
      expect(repo.getPaciente('PAC-1')).toEqual(antes);
      expect(repo.listPacientes()).toHaveLength(1);
    });

    it('persiste los event_id procesados en el snapshot', async () => {
      await service.ingestarEvento(llegada);
      const restaurado = new HybridStateRepository({
        dataDir: dir,
        clock: new ManualClock(fecha('2026-12-16T09:00')),
      });
      await restaurado.restore();
      expect(restaurado.isEventProcessed('EV-1')).toBe(true);
      expect(restaurado.getPaciente('PAC-1')?.estado).toBe('en_espera');
    });
  });

  describe('rechazos (CA4)', () => {
    it('no muta al paciente, marca el event_id y lo audita', async () => {
      await service.ingestarEvento(llegada);
      const outcome = await service.ingestarEvento(atencion);

      expect(outcome).toMatchObject({
        resultado: 'rechazado',
        event_id: 'EV-3',
        reason: 'SIN_TRIAGE',
      });
      expect(repo.getPaciente('PAC-1')?.estado).toBe('en_espera');
      expect(repo.isEventProcessed('EV-3')).toBe(true);
      expect(await audit.query({ action: 'EVENTO_RECHAZADO', event_id: 'EV-3' })).toHaveLength(1);

      expect(await service.ingestarEvento(atencion)).toMatchObject({ resultado: 'duplicado' });
    });
  });

  describe('validación', () => {
    it('reporta JSON y esquemas inválidos sin marcarlos como procesados', async () => {
      const report = await service.ingestarLote([
        '{ roto',
        { ...triage, event_id: 'EV-9', categoria: 7 },
        { foo: 'bar' },
      ]);
      expect(report.invalidos.map((i) => i.event_id)).toEqual([null, 'EV-9', null]);
      expect(repo.isEventProcessed('EV-9')).toBe(false);
      expect(await audit.query({ action: 'EVENTO_RECHAZADO', event_id: 'EV-9' })).toHaveLength(1);
    });
  });

  describe('orden cronológico en lotes', () => {
    it('procesa un lote desordenado en orden de fecha_hora', async () => {
      const report = await service.ingestarLote([atencion, triage, llegada]);
      expect(report).toMatchObject({ aceptados: 3, rechazados: [] });
      expect(repo.getPaciente('PAC-1')).toMatchObject({ estado: 'en_atencion', box: 'BOX-1' });
      const aceptados = await audit.query({ action: 'EVENTO_ACEPTADO' });
      expect(aceptados.map((e) => e.event_id)).toEqual(['EV-1', 'EV-2', 'EV-3']);
    });

    it('descarta eventos posteriores al corte sin marcarlos', async () => {
      const report = await service.ingestarLote([llegada, triage, atencion], {
        hasta: fecha('2026-12-16T08:10'),
      });
      expect(report).toMatchObject({ fuera_de_corte: 1, aceptados: 2 });
      expect(repo.isEventProcessed('EV-3')).toBe(false);
    });
  });
});
