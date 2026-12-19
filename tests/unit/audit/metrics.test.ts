import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTIONS,
  type AuditAction,
  type AuditDetails,
  type AuditEntry,
  calcularMetricasAuditoria,
} from '../../../src/audit/index.js';
import { ESTADOS_PACIENTE } from '../../../src/domain/index.js';

function registro(
  action: AuditAction,
  details: AuditDetails = {},
  timestamp = '2026-12-16T10:00:00.000Z',
): AuditEntry {
  return { timestamp, operator_id: 't', event_id: 'EV-1', queue: 'MAIN_QUEUE', action, details };
}

const registros: AuditEntry[] = [
  registro('EVENTO_ACEPTADO', { new_state: 'en_espera', notes: 'llegada PAC-1' }),
  registro('EVENTO_ACEPTADO', { new_state: 'en_espera', notes: 'triage PAC-1' }),
  registro('EVENTO_DUPLICADO', { notes: 'event_id ya procesado (triage PAC-1)' }),
  registro('EVENTO_RECHAZADO', { notes: "FECHA_ANTERIOR: Transición inválida … 'alta' para X" }),
  registro('EVENTO_RECHAZADO', { notes: 'VALIDACION: tipo inválido' }),
  registro('ESCALAMIENTO', { notes: 'escalada de C4 a C3: espera 245 min > 2 x 120 min' }),
  registro('ESCALAMIENTO', { notes: 'escalada de C4 a C3: espera 250 min > 2 x 120 min' }),
  registro('ESCALAMIENTO', { notes: 'escalada de C3 a C2: espera 121 min > 2 x 60 min' }),
  registro('ESCALAMIENTO', { notes: 'motivo libre' }),
  registro('BOX_SOLICITADO', { new_state: 'pendiente_de_box' }, '2026-12-16T11:00:00.000Z'),
  registro(
    'BOX_FALLIDO',
    { assigned: false, new_state: 'pendiente_de_box', notes: 'R6_CONTINGENCIA: sin respuesta' },
    '2026-12-16T11:05:00.000Z',
  ),
  registro('BOX_FALLIDO', { notes: 'otro fallo' }, '2026-12-16T11:06:00.000Z'),
  registro('BOX_ASIGNADO', { box: 'BOX-1', new_state: 'en_atencion' }, '2026-12-16T12:00:00.000Z'),
  registro('BOX_CONFLICTO', { box: 'BOX-1' }, '2026-12-16T12:00:00.000Z'),
  registro('BOX_LIBERADO', { box: 'BOX-1', new_state: 'de_alta' }, '2026-12-16T12:30:00.000Z'),
  registro('BOX_RECHAZADO', { assigned: false }, '2026-12-16T12:31:00.000Z'),
  registro('ALERTA_SATURACION', { notes: 'C3' }, '2026-12-16T12:32:00.000Z'),
];

describe('calcularMetricasAuditoria', () => {
  it('cuenta exactamente CA2, R6/CA6, CA3 y CA4', () => {
    const m = calcularMetricasAuditoria(registros);
    expect(m.total_registros).toBe(registros.length);
    expect(m.escalamientos).toEqual({
      total: 4,
      por_transicion: { 'C3→C2': 1, 'C4→C3': 2, desconocido: 1 },
    });
    expect(m.camas).toEqual({
      solicitudes: 1,
      asignaciones: 1,
      conflictos: 1,
      fallos: 2,
      contingencias_r6: 1,
      rechazos: 1,
      liberaciones: 1,
    });
    expect(m.ingesta).toEqual({
      aceptados: 2,
      duplicados: 1,
      rechazos_secuencia: 1,
      rechazos_validacion: 1,
    });
    expect(m.alertas_saturacion).toBe(1);
    expect(m.por_nuevo_estado).toEqual({
      en_espera: 2,
      pendiente_de_box: 2,
      en_atencion: 1,
      de_alta: 1,
    });
  });

  it('todas las acciones y estados aparecen con 0 en una bitácora vacía', () => {
    const m = calcularMetricasAuditoria([]);
    expect(Object.keys(m.por_accion)).toEqual([...AUDIT_ACTIONS]);
    expect(Object.values(m.por_accion).every((n) => n === 0)).toBe(true);
    expect(Object.keys(m.por_nuevo_estado)).toEqual([...ESTADOS_PACIENTE]);
    expect(m.escalamientos).toEqual({ total: 0, por_transicion: {} });
  });

  it('la ventana temporal es inclusiva en ambos extremos', () => {
    const m = calcularMetricasAuditoria(registros, {
      desde: '2026-12-16T11:05:00.000Z',
      hasta: '2026-12-16T12:00:00Z',
    });
    expect(m.total_registros).toBe(4);
    expect(m.camas).toMatchObject({ fallos: 2, asignaciones: 1, conflictos: 1, solicitudes: 0 });
    expect(m.escalamientos.total).toBe(0);
  });

  it('es pura: no muta la entrada y repite el resultado', () => {
    const copia = structuredClone(registros);
    expect(calcularMetricasAuditoria(registros)).toEqual(calcularMetricasAuditoria(registros));
    expect(registros).toEqual(copia);
  });
});
