import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileAuditLogger } from '../../src/audit/index.js';
import {
  type AsignacionRemota,
  BedAllocator,
  BedClientError,
  type ClienteCamas,
} from '../../src/bed_allocator/index.js';
import { BoxManager } from '../../src/box_manager/index.js';
import { loadBoxesConfig, type ManualClock } from '../../src/domain/index.js';
import { agregarEsperando, crearSistemaAlertas } from '../helpers/alerting.js';
import { pacienteTriado } from '../helpers/pacientes.js';
import { createTempDir, INPUT_DIR, removeDir } from '../helpers/paths.js';

/** Sistema de camas caído: agota reintentos con `HTTP_503`. */
class CamasCaidas implements ClienteCamas {
  asignar(): Promise<AsignacionRemota> {
    return Promise.reject(
      new BedClientError('sistema de camas caído', {
        kind: 'HTTP_503',
        metricas: { intentos: 3, reintentos: 2, timeouts: 0, fallos_503: 3, errores_red: 0 },
      }),
    );
  }
}

describe('alertas de saturación con persistencia real', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('alertas-persistencia');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  const conArchivo = {
    audit: (clock: ManualClock) => new FileAuditLogger({ dataDir: dir, clock }),
  };

  it('la supresión de 60 min sobrevive al reinicio (Snapshot v2)', async () => {
    const s1 = await crearSistemaAlertas({ dir, ahora: '2026-12-16T10:00', ...conArchivo });
    agregarEsperando(s1.repo, 'A', 'C3', 5, '2026-12-16T09:50');
    expect(await s1.alertas.evaluarSaturacion()).toHaveLength(1);

    const s2 = await crearSistemaAlertas({ dir, ahora: '2026-12-16T10:30', ...conArchivo });
    expect(s2.repo.getLastAlert('C3')).toBe('2026-12-16T10:00:00.000Z');
    expect(s2.cola.getCola()).toHaveLength(5);
    expect(await s2.alertas.evaluarSaturacion()).toEqual([]);

    s2.clock.set(new Date('2026-12-16T10:59:00.000Z'));
    expect(await s2.alertas.evaluarSaturacion()).toEqual([]);

    s2.clock.set(new Date('2026-12-16T11:00:00.000Z'));
    expect(await s2.alertas.evaluarSaturacion()).toEqual([
      expect.objectContaining({ categoria: 'C3', emitida_at: '2026-12-16T11:00:00.000Z' }),
    ]);

    const s3 = await crearSistemaAlertas({ dir, ahora: '2026-12-16T11:05', ...conArchivo });
    expect(s3.repo.getLastAlert('C3')).toBe('2026-12-16T11:00:00.000Z');
    expect((await s3.alertas.getAlertasSaturacion()).map((a) => a.emitida_at)).toEqual([
      '2026-12-16T10:00:00.000Z',
      '2026-12-16T11:00:00.000Z',
    ]);
  });

  it('las categorías habilitadas en caliente vuelven al valor por defecto al reiniciar', async () => {
    const s1 = await crearSistemaAlertas({ dir, ahora: '2026-12-16T10:00' });
    await s1.alertas.configurarCategoria({ categoria: 'C4', habilitada: true });
    await s1.repo.persist();
    const s2 = await crearSistemaAlertas({ dir, ahora: '2026-12-16T10:05' });
    expect(s2.alertas.getCategoriasHabilitadas()).toEqual(['C3']);
  });

  it('R6: un fallo de camas agotado queda en el historial interno sin alerta R7', async () => {
    const s = await crearSistemaAlertas({ dir, ahora: '2026-12-16T10:00' });
    const boxes = new BoxManager({
      repo: s.repo,
      audit: s.audit,
      clock: s.clock,
      queue: s.cola,
      config: await loadBoxesConfig({ inputDir: INPUT_DIR }),
      operatorId: 'test',
    });
    await boxes.sincronizarInventario();
    const camas = new BedAllocator({
      repo: s.repo,
      audit: s.audit,
      clock: s.clock,
      cliente: new CamasCaidas(),
      boxes,
      cola: s.cola,
      operatorId: 'test',
    });
    s.repo.savePaciente(pacienteTriado('PAC-B', 'C3', '2026-12-16T09:30'));

    expect(await camas.solicitarBox('PAC-B')).toMatchObject({ resultado: 'contingencia' });
    expect(await s.alertas.evaluarSaturacion()).toEqual([]);

    const operativas = await s.alertas.getAlertasOperativas();
    expect(operativas.map((a) => [a.tipo, a.paciente_id])).toEqual([
      ['R6_CONTINGENCIA_CAMAS', 'PAC-B'],
      ['R6_PENDIENTE_DE_BOX', 'PAC-B'],
    ]);
    expect(new Set(operativas.map((a) => a.canal))).toEqual(new Set(['INTERNO']));
    expect(await s.alertas.getAlertasSaturacion()).toEqual([]);
    expect(await s.audit.query({ action: 'ALERTA_SATURACION' })).toEqual([]);
    expect(s.notificador.recibidas).toEqual([]);
  });
});
