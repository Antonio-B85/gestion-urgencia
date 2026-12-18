import { describe, expect, it } from 'vitest';
import { confirmarAsignacionBox, type Paciente } from '../../../src/domain/index.js';
import { fecha, pacienteEnAtencion, pacienteTriado } from '../../helpers/pacientes.js';

const comando = (at: string, box = 'BOX-3'): { event_id: string; at: Date; box: string } => ({
  event_id: 'ASG-PAC-1',
  at: fecha(at),
  box,
});

describe('confirmarAsignacionBox', () => {
  it('pendiente_de_box → en_atencion con el box confirmado', () => {
    const paciente = pacienteTriado('PAC-1', 'C3', '2026-12-16T10:00', 'pendiente_de_box');
    const result = confirmarAsignacionBox(paciente, comando('2026-12-16T10:05'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.desde).toBe('pendiente_de_box');
    expect(result.hacia).toBe('en_atencion');
    expect(result.paciente).toMatchObject({
      estado: 'en_atencion',
      box: 'BOX-3',
      atencion_at: '2026-12-16T10:05:00.000Z',
      ultimo_evento_at: '2026-12-16T10:05:00.000Z',
    });
  });

  it('no muta la entrada', () => {
    const paciente = pacienteTriado('PAC-1', 'C3', '2026-12-16T10:00', 'pendiente_de_box');
    const copia = structuredClone(paciente);
    confirmarAsignacionBox(paciente, comando('2026-12-16T10:05'));
    expect(paciente).toEqual(copia);
  });

  it.each<[string, Paciente]>([
    ['en_espera', pacienteTriado('PAC-1', 'C3', '2026-12-16T10:00')],
    ['en_atencion', pacienteEnAtencion('PAC-1', 'C3', '2026-12-16T10:00')],
  ])('rechaza SIN_SOLICITUD_BOX desde %s', (_estado, paciente) => {
    const result = confirmarAsignacionBox(paciente, comando('2026-12-16T10:05'));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.reason).toBe('SIN_SOLICITUD_BOX');
    expect(result.error.tipo_evento).toBe('confirmar_asignacion_box');
  });

  it('rechaza PACIENTE_DE_ALTA', () => {
    const paciente: Paciente = {
      ...pacienteEnAtencion('PAC-1', 'C3', '2026-12-16T10:00'),
      estado: 'de_alta',
      egreso_at: '2026-12-16T10:30:00.000Z',
      tipo_egreso: 'alta',
    };
    const result = confirmarAsignacionBox(paciente, comando('2026-12-16T11:00'));
    expect(result.ok ? null : result.error.reason).toBe('PACIENTE_DE_ALTA');
  });

  it('rechaza FECHA_ANTERIOR', () => {
    const paciente = pacienteTriado('PAC-1', 'C3', '2026-12-16T10:00', 'pendiente_de_box');
    const result = confirmarAsignacionBox(paciente, comando('2026-12-16T09:00'));
    expect(result.ok ? null : result.error.reason).toBe('FECHA_ANTERIOR');
  });
});
