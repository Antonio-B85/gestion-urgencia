import { readdir, readFile, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ManualClock, type Paciente, PathSecurityError } from '../../../src/domain/index.js';
import {
  HybridStateRepository,
  SnapshotCorruptError,
  StateSnapshotSchema,
  StateValidationError,
} from '../../../src/storage/index.js';
import { createTempDir, removeDir } from '../../helpers/paths.js';

const enEspera: Paciente = {
  paciente_id: 'PAC-201',
  estado: 'en_espera',
  llegada_at: '2026-12-16T06:00:00.000Z',
  categoria_triage: 'C3',
  triage_at: '2026-12-16T06:12:00.000Z',
  ultimo_evento_at: '2026-12-16T06:12:00.000Z',
};
const deAlta: Paciente = {
  paciente_id: 'PAC-203',
  estado: 'de_alta',
  llegada_at: '2026-12-16T06:09:00.000Z',
  categoria_triage: 'C2',
  triage_at: '2026-12-16T06:13:00.000Z',
  atencion_at: '2026-12-16T06:18:00.000Z',
  box: 'BOX-2',
  egreso_at: '2026-12-16T07:00:00.000Z',
  tipo_egreso: 'hospitalizacion',
  ultimo_evento_at: '2026-12-16T07:00:00.000Z',
};

describe('HybridStateRepository', () => {
  let dir: string;
  let clock: ManualClock;
  let repo: HybridStateRepository;

  beforeEach(async () => {
    dir = await createTempDir('storage');
    clock = new ManualClock(new Date('2026-12-16T12:00:00.000Z'));
    repo = new HybridStateRepository({ dataDir: dir, clock });
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('sin snapshot arranca limpio', async () => {
    expect(await repo.restore()).toEqual({ source: 'empty' });
    expect(repo.listPacientes()).toEqual([]);
  });

  it('persiste de forma atómica y restaura validando con Zod', async () => {
    repo.savePaciente(enEspera);
    repo.savePaciente(deAlta);
    repo.markEventProcessed('EV-0001');
    repo.setLastAlert('C3', '2026-12-16T11:08:00.000Z');
    await repo.persist();

    expect(await readdir(dir)).toEqual(['state.snapshot.json']);
    const persisted = StateSnapshotSchema.parse(JSON.parse(await readFile(repo.filePath, 'utf8')));
    expect(persisted.saved_at).toBe('2026-12-16T12:00:00.000Z');

    const otro = new HybridStateRepository({ dataDir: dir, clock });
    expect(await otro.restore()).toEqual({ source: 'snapshot' });
    expect(otro.getPaciente('PAC-201')).toEqual(enEspera);
    expect(otro.listPacientes('de_alta')).toEqual([deAlta]);
    expect(otro.isEventProcessed('EV-0001')).toBe(true);
    expect(otro.isEventProcessed('EV-0002')).toBe(false);
    expect(otro.getLastAlert('C3')).toBe('2026-12-16T11:08:00.000Z');
    expect(otro.getLastAlert('C1')).toBeUndefined();
  });

  it('reemplaza un snapshot previo y tolera persistencias concurrentes', async () => {
    repo.savePaciente(enEspera);
    await repo.persist();
    repo.savePaciente(deAlta);
    await Promise.all([repo.persist(), repo.persist()]);
    const otro = new HybridStateRepository({ dataDir: dir, clock });
    await otro.restore();
    expect(otro.listPacientes()).toHaveLength(2);
    expect(await readdir(dir)).toEqual(['state.snapshot.json']);
  });

  it('ignora un .tmp huérfano', async () => {
    await writeFile(repo.tmpPath, '{ basura', 'utf8');
    expect(await repo.restore()).toEqual({ source: 'empty' });
  });

  it('snapshot corrupto o fuera de esquema → SnapshotCorruptError', async () => {
    await writeFile(repo.filePath, '{ roto', 'utf8');
    await expect(repo.restore()).rejects.toBeInstanceOf(SnapshotCorruptError);

    await writeFile(repo.filePath, JSON.stringify({ version: 2 }), 'utf8');
    await expect(repo.restore()).rejects.toBeInstanceOf(SnapshotCorruptError);

    const incoherente = {
      version: 1,
      saved_at: '2026-12-16T12:00:00.000Z',
      pacientes: [{ ...enEspera, estado: 'en_atencion' }],
      processed_event_ids: [],
      last_alert_by_categoria: {},
    };
    await writeFile(repo.filePath, JSON.stringify(incoherente), 'utf8');
    await expect(repo.restore()).rejects.toBeInstanceOf(SnapshotCorruptError);
  });

  describe('boxes (snapshot v2)', () => {
    const enAtencion: Paciente = {
      ...enEspera,
      estado: 'en_atencion',
      atencion_at: '2026-12-16T07:00:00.000Z',
      box: 'BOX-1',
      ultimo_evento_at: '2026-12-16T07:00:00.000Z',
    };
    const ocupado = {
      box_id: 'BOX-1',
      estado: 'ocupado' as const,
      paciente_id: 'PAC-201',
      ocupado_desde: '2026-12-16T07:00:00.000Z',
    };
    const base = {
      saved_at: '2026-12-16T12:00:00.000Z',
      processed_event_ids: [],
      last_alert_by_categoria: {},
    };

    it('persiste y restaura boxes con copias defensivas', async () => {
      repo.savePaciente(enAtencion);
      repo.saveBox(ocupado);
      repo.saveBox({ box_id: 'BOX-2', estado: 'libre' });
      await repo.persist();

      const otro = new HybridStateRepository({ dataDir: dir, clock });
      await otro.restore();
      expect(otro.getBox('BOX-1')).toEqual(ocupado);
      expect(otro.listBoxes()).toHaveLength(2);

      const leido = otro.getBox('BOX-2');
      if (leido === undefined) throw new Error('No encontrado');
      leido.estado = 'ocupado';
      expect(otro.getBox('BOX-2')).toEqual({ box_id: 'BOX-2', estado: 'libre' });
      otro.deleteBox('BOX-2');
      expect(otro.getBox('BOX-2')).toBeUndefined();
    });

    it('valida boxes al guardar', () => {
      expect(() => {
        repo.saveBox({ box_id: 'BOX-1', estado: 'ocupado' });
      }).toThrow(StateValidationError);
    });

    it('rechaza snapshots con boxes incoherentes', async () => {
      const casos = [
        { pacientes: [enEspera], boxes: [ocupado] },
        { pacientes: [enAtencion], boxes: [{ ...ocupado, box_id: 'BOX-2' }] },
        {
          pacientes: [enAtencion],
          boxes: [
            { box_id: 'BOX-1', estado: 'libre' },
            { box_id: 'BOX-1', estado: 'libre' },
          ],
        },
      ];
      for (const caso of casos) {
        await writeFile(repo.filePath, JSON.stringify({ version: 2, ...base, ...caso }), 'utf8');
        await expect(repo.restore()).rejects.toBeInstanceOf(SnapshotCorruptError);
      }
    });

    it('migra un snapshot v1 reconstruyendo la ocupación (gana el más reciente)', async () => {
      const anterior: Paciente = {
        ...enAtencion,
        paciente_id: 'PAC-300',
        atencion_at: '2026-12-16T06:30:00.000Z',
        ultimo_evento_at: '2026-12-16T06:30:00.000Z',
      };
      const v1 = { version: 1, ...base, pacientes: [enAtencion, anterior, deAlta] };
      await writeFile(repo.filePath, JSON.stringify(v1), 'utf8');

      expect(await repo.restore()).toEqual({ source: 'snapshot' });
      expect(repo.listBoxes()).toEqual([ocupado]);
      expect(repo.toSnapshot().version).toBe(2);
    });
  });

  it('valida pacientes al guardar', () => {
    const invalido = { ...enEspera, estado: 'de_alta' as const };
    expect(() => {
      repo.savePaciente(invalido);
    }).toThrow(StateValidationError);
  });

  it('entrega copias defensivas', () => {
    const original = structuredClone(enEspera);
    repo.savePaciente(original);
    original.estado = 'de_alta';
    const leido = repo.getPaciente('PAC-201');
    if (leido === undefined) throw new Error('No encontrado');
    leido.box = 'BOX-9';
    expect(repo.getPaciente('PAC-201')).toEqual(enEspera);
  });

  it('rechaza rutas fuera de data/', () => {
    expect(
      () => new HybridStateRepository({ dataDir: dir, clock, fileName: '../state.json' }),
    ).toThrow(PathSecurityError);
  });
});
