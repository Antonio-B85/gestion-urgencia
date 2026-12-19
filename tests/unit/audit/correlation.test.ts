import { describe, expect, it } from 'vitest';
import {
  AUDIT_EVENT_PREFIXES,
  type AuditAction,
  type AuditDetails,
  type AuditEntry,
  construirIndiceEventos,
  pacientesDeRegistro,
  R6_NOTE_PREFIX,
} from '../../../src/audit/index.js';
import {
  CAMAS_EVENT_PREFIX,
  R6_PREFIX,
  SOLICITUD_EVENT_PREFIX,
  ASIGNACION_REMOTA_EVENT_PREFIX,
} from '../../../src/bed_allocator/index.js';
import {
  ASIGNACION_EVENT_PREFIX,
  DESPACHO_EVENT_PREFIX,
  LIBERACION_EVENT_PREFIX,
} from '../../../src/box_manager/index.js';
import { ESCALAMIENTO_EVENT_PREFIX } from '../../../src/queue_engine/index.js';

const ISO = '2026-12-16T10:00:00.000Z';

function registro(action: AuditAction, eventId: string, details: AuditDetails = {}): AuditEntry {
  return {
    timestamp: ISO,
    operator_id: 'test',
    event_id: eventId,
    queue: 'MAIN_QUEUE',
    action,
    details,
  };
}

const aceptado = (ev: string, tipo: string, pac: string): AuditEntry =>
  registro('EVENTO_ACEPTADO', ev, { notes: `${tipo} ${pac}` });

describe('contrato de prefijos con los módulos productores', () => {
  it('coinciden con las constantes exportadas', () => {
    expect(AUDIT_EVENT_PREFIXES).toEqual({
      escalamiento: ESCALAMIENTO_EVENT_PREFIX,
      solicitud: SOLICITUD_EVENT_PREFIX,
      asignacion: ASIGNACION_EVENT_PREFIX,
      camas: CAMAS_EVENT_PREFIX,
      despacho: DESPACHO_EVENT_PREFIX,
      liberacion: LIBERACION_EVENT_PREFIX,
    });
    expect(ASIGNACION_REMOTA_EVENT_PREFIX).toBe(AUDIT_EVENT_PREFIXES.asignacion);
    expect(R6_NOTE_PREFIX).toBe(R6_PREFIX);
  });
});

describe('pacientesDeRegistro', () => {
  const indice = construirIndiceEventos([
    aceptado('EV-1', 'inicio_atencion', 'PAC-201'),
    aceptado('EV-2', 'alta', 'PAC 9 con espacios'),
    registro('EVENTO_RECHAZADO', 'EV-3', {
      notes:
        "PACIENTE_INEXISTENTE: Transición inválida (PACIENTE_INEXISTENTE): 'alta' para PAC-20 en estado 'inexistente' [EV-3]",
    }),
  ]);
  const de = (entry: AuditEntry): readonly string[] => pacientesDeRegistro(entry, indice);

  it('ingesta: aceptado, duplicado, rechazo CA4 y validación', () => {
    expect(de(aceptado('EV-1', 'inicio_atencion', 'PAC-201'))).toEqual(['PAC-201']);
    expect(de(aceptado('EV-2', 'alta', 'PAC 9 con espacios'))).toEqual(['PAC 9 con espacios']);
    expect(
      de(
        registro('EVENTO_DUPLICADO', 'EV-1', {
          notes: 'event_id ya procesado (inicio_atencion PAC-201)',
        }),
      ),
    ).toEqual(['PAC-201']);
    expect(indice.get('EV-3')).toBe('PAC-20');
    expect(
      de(registro('EVENTO_RECHAZADO', 'EV-X', { notes: 'VALIDACION: paciente_id: requerido' })),
    ).toEqual([]);
  });

  it('prefijos de queue_engine y bed_allocator', () => {
    expect(de(registro('ESCALAMIENTO', 'ESC-PAC-204', { notes: 'escalada de C3 a C2' }))).toEqual([
      'PAC-204',
    ]);
    expect(de(registro('BOX_SOLICITADO', 'SOL-PAC-7'))).toEqual(['PAC-7']);
    expect(de(registro('BOX_FALLIDO', `CAM-PAC-7-${ISO}`))).toEqual(['PAC-7']);
    expect(de(registro('BOX_FALLIDO', 'CAM-PAC-7-sin-iso'))).toEqual([]);
  });

  it('asignaciones: hook EV-* por índice y comando ASG-<pac>', () => {
    expect(de(registro('BOX_ASIGNADO', 'EV-1', { notes: 'BOX-1 ocupado por PAC-201' }))).toEqual([
      'PAC-201',
    ]);
    expect(de(registro('BOX_ASIGNADO', 'ASG-PAC-5'))).toEqual(['PAC-5']);
  });

  it('BOX_CONFLICTO concierne al nuevo ocupante y al desplazado', () => {
    expect(
      de(
        registro('BOX_CONFLICTO', 'EV-1', {
          notes: 'BOX_OCUPADO: BOX-2 ocupado por PAC-100; se reasigna a PAC-201',
        }),
      ),
    ).toEqual(['PAC-201', 'PAC-100']);
    expect(
      de(
        registro('BOX_CONFLICTO', 'ASG-PAC-5', {
          notes: 'BOX_OCUPADO: BOX-2 ocupado por -; reasignado a PAC-5 por el sistema de camas',
        }),
      ),
    ).toEqual(['PAC-5']);
  });

  it('liberaciones: egreso por índice y liberación manual', () => {
    expect(de(registro('BOX_LIBERADO', 'EV-2'))).toEqual(['PAC 9 con espacios']);
    expect(
      de(
        registro('BOX_LIBERADO', `LIB-BOX-1-${ISO}`, {
          notes: 'liberación manual de BOX-1 (PAC-8)',
        }),
      ),
    ).toEqual(['PAC-8']);
  });

  it('BOX_RECHAZADO por prefijo o por el mensaje de BoxOperationError', () => {
    expect(de(registro('BOX_RECHAZADO', 'ASG-PAC-5'))).toEqual(['PAC-5']);
    expect(de(registro('BOX_RECHAZADO', `CAM-PAC-6-${ISO}`))).toEqual(['PAC-6']);
    expect(
      de(
        registro('BOX_RECHAZADO', `DSP-${ISO}`, {
          notes: `SIN_BOX_LIBRE: Operación de box rechazada (SIN_BOX_LIBRE): box -, paciente PAC-3 [DSP-${ISO}]`,
        }),
      ),
    ).toEqual(['PAC-3']);
    expect(
      de(
        registro('BOX_RECHAZADO', `DSP-${ISO}`, {
          notes: `COLA_VACIA: Operación de box rechazada (COLA_VACIA): box -, paciente - [DSP-${ISO}]`,
        }),
      ),
    ).toEqual([]);
  });

  it('alertas de saturación no conciernen a pacientes', () => {
    expect(de(registro('ALERTA_SATURACION', `ALT-R7-C3-${ISO}`, { notes: 'C3: 5 >= 5' }))).toEqual(
      [],
    );
  });

  it('sin falsos positivos por prefijo de id (PAC-20 frente a PAC-201)', () => {
    const entry = aceptado('EV-1', 'inicio_atencion', 'PAC-201');
    expect(de(entry)).not.toContain('PAC-20');
  });

  it('el índice conserva el primer registro de cada event_id', () => {
    const idx = construirIndiceEventos([
      aceptado('EV-9', 'llegada', 'PAC-A'),
      aceptado('EV-9', 'llegada', 'PAC-B'),
    ]);
    expect(idx.get('EV-9')).toBe('PAC-A');
  });
});
