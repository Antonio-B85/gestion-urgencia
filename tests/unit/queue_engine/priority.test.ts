import { describe, expect, it } from 'vitest';
import { categoriaEfectiva, estaEnCola, ordenarR3 } from '../../../src/queue_engine/index.js';
import { pacienteEnAtencion, pacienteSinTriage, pacienteTriado } from '../../helpers/pacientes.js';

const D = '2026-12-16';

describe('ordenarR3 (CA1)', () => {
  it('ordena C1–C5 por menor categoría primero', () => {
    const cola = ordenarR3([
      pacienteTriado('P5', 'C5', `${D}T08:00`),
      pacienteTriado('P3', 'C3', `${D}T09:00`),
      pacienteTriado('P1', 'C1', `${D}T10:00`),
      pacienteTriado('P4', 'C4', `${D}T07:00`),
      pacienteTriado('P2', 'C2', `${D}T11:00`),
    ]);
    expect(cola.map((p) => p.paciente_id)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5']);
  });

  it('a igual categoría, mayor espera (triage más antiguo) primero', () => {
    const cola = ordenarR3([
      pacienteTriado('B', 'C3', `${D}T10:30`),
      pacienteTriado('A', 'C3', `${D}T09:15`),
      pacienteTriado('C', 'C3', `${D}T11:00`),
    ]);
    expect(cola.map((p) => p.paciente_id)).toEqual(['A', 'B', 'C']);
  });

  it('usa la categoría efectiva de un paciente escalado', () => {
    const escalado = {
      ...pacienteTriado('ESC', 'C4', `${D}T07:00`),
      escalamiento: { categoria_efectiva: 'C3' as const, at: `${D}T11:05:00.000Z`, motivo: 'x' },
    };
    const cola = ordenarR3([pacienteTriado('N', 'C3', `${D}T10:00`), escalado]);
    expect(cola.map((p) => p.paciente_id)).toEqual(['ESC', 'N']);
    expect(cola[0] && categoriaEfectiva(cola[0])).toBe('C3');
  });

  it('incluye pendiente_de_box y excluye sin triage, en_atencion y de_alta', () => {
    const deAlta = {
      ...pacienteEnAtencion('ALTA', 'C2', `${D}T08:00`),
      estado: 'de_alta' as const,
      egreso_at: `${D}T09:00:00.000Z`,
      tipo_egreso: 'alta' as const,
    };
    const pacientes = [
      pacienteTriado('PB', 'C4', `${D}T08:00`, 'pendiente_de_box'),
      pacienteSinTriage('ST', `${D}T08:00`),
      pacienteEnAtencion('AT', 'C1', `${D}T08:00`),
      deAlta,
    ];
    expect(pacientes.filter(estaEnCola).map((p) => p.paciente_id)).toEqual(['PB']);
  });
});
