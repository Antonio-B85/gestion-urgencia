import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AlertingValidationError } from '../../../src/alerting/index.js';
import {
  agregarEsperando,
  crearSistemaAlertas,
  type SistemaAlertas,
} from '../../helpers/alerting.js';
import { pacienteEnAtencion, pacienteSinTriage, pacienteTriado } from '../../helpers/pacientes.js';
import { createTempDir, removeDir } from '../../helpers/paths.js';

describe('AlertManager', () => {
  let dir: string;
  let s: SistemaAlertas;

  beforeEach(async () => {
    dir = await createTempDir('alertas');
    s = await crearSistemaAlertas({ dir, ahora: '2026-12-16T10:00' });
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  describe('disparo de saturación (R7)', () => {
    it('4 pacientes en C3 no alertan; el 5.º por triage directo emite exactamente 1', async () => {
      agregarEsperando(s.repo, 'C3', 'C3', 4, '2026-12-16T09:30');
      expect(await s.alertas.evaluarSaturacion()).toEqual([]);

      s.repo.savePaciente(pacienteTriado('PAC-5', 'C3', '2026-12-16T09:50'));
      const alertas = await s.alertas.evaluarSaturacion();

      expect(alertas).toEqual([
        {
          canal: 'JEFE_DE_TURNO',
          tipo: 'R7_SATURACION',
          event_id: 'ALT-R7-C3-2026-12-16T10:00:00.000Z',
          categoria: 'C3',
          pacientes_esperando: 5,
          umbral: 5,
          emitida_at: '2026-12-16T10:00:00.000Z',
        },
      ]);
      expect(s.notificador.recibidas).toEqual(alertas);
      const auditadas = await s.audit.query({ action: 'ALERTA_SATURACION' });
      expect(auditadas).toHaveLength(1);
      expect(auditadas[0]).toMatchObject({
        event_id: 'ALT-R7-C3-2026-12-16T10:00:00.000Z',
        queue: 'MAIN_QUEUE',
      });
      expect(auditadas[0]?.details.notes).toContain('C3 con 5 pacientes');
      expect(s.repo.getLastAlert('C3')).toBe('2026-12-16T10:00:00.000Z');
      expect(await s.alertas.getAlertasSaturacion()).toEqual(alertas);
    });

    it('el 5.º paciente llega a C3 por escalamiento desde C4', async () => {
      agregarEsperando(s.repo, 'C3', 'C3', 4, '2026-12-16T09:30');
      s.repo.savePaciente(pacienteTriado('PAC-C4', 'C4', '2026-12-16T06:00'));
      await s.cola.evaluarEscalamientos();
      expect(await s.alertas.evaluarSaturacion()).toEqual([]);

      s.clock.advanceMinutes(1);
      expect(await s.cola.evaluarEscalamientos()).toHaveLength(1);
      const alertas = await s.alertas.evaluarSaturacion();

      expect(alertas).toHaveLength(1);
      expect(alertas[0]).toMatchObject({ categoria: 'C3', pacientes_esperando: 5 });
      expect(s.notificador.recibidas).toHaveLength(1);
    });

    it('cuenta pendiente_de_box e ignora pacientes sin triage o en atención', async () => {
      agregarEsperando(s.repo, 'ESP', 'C3', 3, '2026-12-16T09:30');
      agregarEsperando(s.repo, 'PEN', 'C3', 1, '2026-12-16T09:30', 'pendiente_de_box');
      s.repo.savePaciente(pacienteSinTriage('SIN', '2026-12-16T09:40'));
      s.repo.savePaciente(pacienteEnAtencion('ATE', 'C3', '2026-12-16T09:40'));
      expect(await s.alertas.evaluarSaturacion()).toEqual([]);

      agregarEsperando(s.repo, 'PEN2', 'C3', 1, '2026-12-16T09:45', 'pendiente_de_box');
      expect(await s.alertas.evaluarSaturacion()).toHaveLength(1);
    });
  });

  describe('supresión temporal (máximo 1 alerta por hora)', () => {
    it('no reenvía durante 59 min y vuelve a alertar a los 60 min', async () => {
      agregarEsperando(s.repo, 'A', 'C3', 5, '2026-12-16T09:55');
      expect(await s.alertas.evaluarSaturacion()).toHaveLength(1);

      for (const minuto of [10, 30, 59]) {
        s.clock.set(new Date(`2026-12-16T10:${String(minuto).padStart(2, '0')}:00.000Z`));
        s.repo.savePaciente(pacienteTriado(`NUEVO-${String(minuto)}`, 'C3', '2026-12-16T10:00'));
        expect(await s.alertas.evaluarSaturacion()).toEqual([]);
      }

      s.clock.set(new Date('2026-12-16T11:00:00.000Z'));
      const segunda = await s.alertas.evaluarSaturacion();
      expect(segunda).toEqual([
        expect.objectContaining({
          categoria: 'C3',
          pacientes_esperando: 8,
          emitida_at: '2026-12-16T11:00:00.000Z',
        }),
      ]);
      expect(s.notificador.recibidas).toHaveLength(2);
      expect(await s.audit.query({ action: 'ALERTA_SATURACION' })).toHaveLength(2);
    });

    it('con la ventana cumplida pero bajo el umbral no alerta', async () => {
      agregarEsperando(s.repo, 'A', 'C3', 5, '2026-12-16T09:55');
      await s.alertas.evaluarSaturacion();
      s.repo.savePaciente(pacienteEnAtencion('A-1', 'C3', '2026-12-16T09:55'));
      s.clock.advanceMinutes(60);
      expect(await s.alertas.evaluarSaturacion()).toEqual([]);
    });

    it('dos evaluaciones simultáneas emiten una sola alerta', async () => {
      agregarEsperando(s.repo, 'A', 'C3', 5, '2026-12-16T09:55');
      const [a, b] = await Promise.all([
        s.alertas.evaluarSaturacion(),
        s.alertas.evaluarSaturacion(),
      ]);
      expect([...a, ...b]).toHaveLength(1);
      expect(s.notificador.recibidas).toHaveLength(1);
    });
  });

  describe('configuración dinámica C1–C5', () => {
    it('por defecto solo C3 está habilitada', async () => {
      expect(s.alertas.getCategoriasHabilitadas()).toEqual(['C3']);
      agregarEsperando(s.repo, 'C1', 'C1', 5, '2026-12-16T09:59');
      agregarEsperando(s.repo, 'C2', 'C2', 5, '2026-12-16T09:55');
      agregarEsperando(s.repo, 'C4', 'C4', 5, '2026-12-16T09:00');
      agregarEsperando(s.repo, 'C5', 'C5', 5, '2026-12-16T09:00');
      expect(await s.alertas.evaluarSaturacion()).toEqual([]);
      expect(s.notificador.recibidas).toEqual([]);
    });

    it('habilitar C2 y C4 dispara de inmediato si ya superan el umbral', async () => {
      agregarEsperando(s.repo, 'C2', 'C2', 5, '2026-12-16T09:55');
      agregarEsperando(s.repo, 'C4', 'C4', 6, '2026-12-16T09:00');

      const c2 = await s.alertas.configurarCategoria({ categoria: 'C2', habilitada: true });
      expect(c2.habilitadas).toEqual(['C2', 'C3']);
      expect(c2.alertas).toEqual([expect.objectContaining({ categoria: 'C2' })]);

      const c4 = await s.alertas.configurarCategoria({ categoria: 'C4', habilitada: true });
      expect(c4.habilitadas).toEqual(['C2', 'C3', 'C4']);
      expect(c4.alertas).toEqual([
        expect.objectContaining({ categoria: 'C4', pacientes_esperando: 6 }),
      ]);
      expect(s.notificador.recibidas.map((a) => a.categoria)).toEqual(['C2', 'C4']);
    });

    it('desactivar C3 detiene sus alertas', async () => {
      agregarEsperando(s.repo, 'A', 'C3', 5, '2026-12-16T09:55');
      const resultado = await s.alertas.configurarCategoria({ categoria: 'C3', habilitada: false });
      expect(resultado).toEqual({ habilitadas: [], alertas: [] });
      expect(await s.alertas.evaluarSaturacion()).toEqual([]);
      expect(s.notificador.recibidas).toEqual([]);
    });

    it.each([
      [{ categoria: 'C6', habilitada: true }],
      [{ categoria: 'C3' }],
      [{ categoria: 'C3', habilitada: 'si' }],
      [{ categoria: 'C3', habilitada: true, extra: 1 }],
      [null],
    ])('rechaza entrada inválida %j', async (raw) => {
      await expect(s.alertas.configurarCategoria(raw)).rejects.toThrow(AlertingValidationError);
      expect(s.alertas.getCategoriasHabilitadas()).toEqual(['C3']);
    });
  });

  describe('separación R7 vs R6', () => {
    it('una contingencia de camas y un pendiente_de_box son alertas internas, no R7', async () => {
      s.repo.savePaciente(pacienteTriado('PAC-B', 'C3', '2026-12-16T09:00', 'pendiente_de_box'));
      await s.audit.append({
        operator_id: 'camas',
        event_id: 'CAM-PAC-B-2026-12-16T10:00:00.000Z',
        queue: 'MAIN_QUEUE',
        action: 'BOX_FALLIDO',
        details: {
          assigned: false,
          new_state: 'pendiente_de_box',
          notes: 'R6_CONTINGENCIA: sistema de camas sin respuesta para PAC-B',
        },
      });

      expect(await s.alertas.evaluarSaturacion()).toEqual([]);
      expect(await s.alertas.getAlertasOperativas()).toEqual([
        {
          canal: 'INTERNO',
          tipo: 'R6_CONTINGENCIA_CAMAS',
          event_id: 'CAM-PAC-B-2026-12-16T10:00:00.000Z',
          paciente_id: 'PAC-B',
          registrada_at: '2026-12-16T10:00:00.000Z',
          detalle: 'R6_CONTINGENCIA: sistema de camas sin respuesta para PAC-B',
        },
        {
          canal: 'INTERNO',
          tipo: 'R6_PENDIENTE_DE_BOX',
          paciente_id: 'PAC-B',
          categoria_efectiva: 'C3',
          desde: '2026-12-16T09:00:00.000Z',
        },
      ]);
      expect(await s.alertas.getAlertasSaturacion()).toEqual([]);
      expect(s.notificador.recibidas).toEqual([]);
    });

    it('la vista unificada ordena ambos canales por instante', async () => {
      agregarEsperando(s.repo, 'A', 'C3', 5, '2026-12-16T09:55', 'pendiente_de_box');
      await s.alertas.evaluarSaturacion();
      const historial = await s.alertas.getHistorial();
      expect(historial.map((a) => a.tipo)).toEqual([
        ...Array<string>(5).fill('R6_PENDIENTE_DE_BOX'),
        'R7_SATURACION',
      ]);
      expect(historial.filter((a) => a.canal === 'JEFE_DE_TURNO')).toHaveLength(1);
    });
  });
});
