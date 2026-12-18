import { describe, expect, it } from 'vitest';
import {
  asignarBox,
  aplicarEvento,
  aplicarEventoOrThrow,
  DomainTransitionError,
  type EventoClinico,
  type Paciente,
  revertirSolicitudBox,
  solicitarBox,
  type TransitionRejectReason,
  type TransitionResult,
} from '../../../src/domain/index.js';

const PAC = 'PAC-1';

const llegada: EventoClinico = {
  event_id: 'EV-1',
  paciente_id: PAC,
  tipo: 'llegada',
  fecha_hora: '2026-12-16T06:00',
};
const triage: EventoClinico = {
  event_id: 'EV-2',
  paciente_id: PAC,
  tipo: 'triage',
  fecha_hora: '2026-12-16T06:10',
  categoria: 3,
};
const inicio: EventoClinico = {
  event_id: 'EV-3',
  paciente_id: PAC,
  tipo: 'inicio_atencion',
  fecha_hora: '2026-12-16T06:30',
  box: 'BOX-2',
};
const alta: EventoClinico = {
  event_id: 'EV-4',
  paciente_id: PAC,
  tipo: 'alta',
  fecha_hora: '2026-12-16T07:00',
};
const hospitalizacion: EventoClinico = { ...alta, event_id: 'EV-5', tipo: 'hospitalizacion' };

function aplicarTodos(eventos: readonly EventoClinico[]): Paciente | undefined {
  let paciente: Paciente | undefined;
  for (const evento of eventos) {
    paciente = aplicarEventoOrThrow(paciente, evento).paciente;
  }
  return paciente;
}

function expectRechazo(result: TransitionResult, reason: TransitionRejectReason): void {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error).toBeInstanceOf(DomainTransitionError);
    expect(result.error.reason).toBe(reason);
  }
}

function enEstado(eventos: readonly EventoClinico[]): Paciente {
  const paciente = aplicarTodos(eventos);
  if (paciente === undefined) {
    throw new Error('Paciente no construido');
  }
  return paciente;
}

describe('máquina de estados: ciclo completo', () => {
  it('llegada → triage → inicio_atencion → alta', () => {
    const p1 = aplicarEventoOrThrow(undefined, llegada);
    expect(p1).toMatchObject({ desde: null, hacia: 'en_espera' });
    expect(p1.paciente.categoria_triage).toBeUndefined();

    const p2 = aplicarEventoOrThrow(p1.paciente, triage);
    expect(p2).toMatchObject({ desde: 'en_espera', hacia: 'en_espera' });
    expect(p2.paciente.categoria_triage).toBe('C3');

    const p3 = aplicarEventoOrThrow(p2.paciente, inicio);
    expect(p3.hacia).toBe('en_atencion');
    expect(p3.paciente.box).toBe('BOX-2');

    const p4 = aplicarEventoOrThrow(p3.paciente, alta);
    expect(p4.hacia).toBe('de_alta');
    expect(p4.paciente).toMatchObject({
      tipo_egreso: 'alta',
      llegada_at: '2026-12-16T06:00:00.000Z',
      triage_at: '2026-12-16T06:10:00.000Z',
      atencion_at: '2026-12-16T06:30:00.000Z',
      egreso_at: '2026-12-16T07:00:00.000Z',
    });
  });

  it('hospitalizacion también egresa a de_alta', () => {
    const paciente = enEstado([llegada, triage, inicio, hospitalizacion]);
    expect(paciente).toMatchObject({ estado: 'de_alta', tipo_egreso: 'hospitalizacion' });
  });

  it('no muta el paciente de entrada', () => {
    const antes = enEstado([llegada]);
    const copia = structuredClone(antes);
    aplicarEvento(antes, triage);
    expect(antes).toEqual(copia);
  });
});

describe('máquina de estados: flujo pendiente_de_box', () => {
  const at = new Date('2026-12-16T06:20:00.000Z');

  it('en_espera triado → pendiente_de_box → en_atencion', () => {
    const triado = enEstado([llegada, triage]);
    const pendiente = solicitarBox(triado, { event_id: 'REQ-1', at });
    expect(pendiente.ok && pendiente.hacia).toBe('pendiente_de_box');
    if (!pendiente.ok) return;
    expectRechazo(solicitarBox(pendiente.paciente, { event_id: 'REQ-2', at }), 'BOX_YA_SOLICITADO');
    expect(aplicarEventoOrThrow(pendiente.paciente, inicio).hacia).toBe('en_atencion');
  });

  it('revertir devuelve a en_espera', () => {
    const triado = enEstado([llegada, triage]);
    const pendiente = solicitarBox(triado, { event_id: 'REQ-1', at });
    if (!pendiente.ok) throw pendiente.error;
    const revertido = revertirSolicitudBox(pendiente.paciente, { event_id: 'REQ-1', at });
    expect(revertido.ok && revertido.hacia).toBe('en_espera');
    expectRechazo(revertirSolicitudBox(triado, { event_id: 'REQ-3', at }), 'SIN_SOLICITUD_BOX');
  });

  it('no solicita box sin triage', () => {
    expectRechazo(solicitarBox(enEstado([llegada]), { event_id: 'REQ-1', at }), 'SIN_TRIAGE');
  });
});

describe('máquina de estados: asignar_box (comando interno)', () => {
  const at = new Date('2026-12-16T06:40:00.000Z');
  const comando = { event_id: 'ASG-PAC-1', at, box: 'BOX-4' };

  it('en_espera triado → en_atencion con box y hora del comando', () => {
    const result = asignarBox(enEstado([llegada, triage]), comando);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result).toMatchObject({ desde: 'en_espera', hacia: 'en_atencion' });
    expect(result.paciente).toMatchObject({
      box: 'BOX-4',
      atencion_at: '2026-12-16T06:40:00.000Z',
      ultimo_evento_at: '2026-12-16T06:40:00.000Z',
    });
  });

  it('rechaza sin triage, en trámite, en atención, de alta y con fecha anterior', () => {
    expectRechazo(asignarBox(enEstado([llegada]), comando), 'SIN_TRIAGE');
    const pendiente = solicitarBox(enEstado([llegada, triage]), { event_id: 'REQ-1', at });
    if (!pendiente.ok) throw pendiente.error;
    expectRechazo(asignarBox(pendiente.paciente, comando), 'BOX_EN_TRAMITE');
    expectRechazo(asignarBox(enEstado([llegada, triage, inicio]), comando), 'ATENCION_DUPLICADA');
    expectRechazo(
      asignarBox(enEstado([llegada, triage, inicio, alta]), comando),
      'PACIENTE_DE_ALTA',
    );
    expectRechazo(
      asignarBox(enEstado([llegada, triage]), {
        ...comando,
        at: new Date('2026-12-16T06:01:00.000Z'),
      }),
      'FECHA_ANTERIOR',
    );
  });
});

describe('máquina de estados: rechazos CA4', () => {
  it.each<[string, readonly EventoClinico[], EventoClinico, TransitionRejectReason]>([
    ['alta sin llegada', [], alta, 'PACIENTE_INEXISTENTE'],
    ['triage sin llegada', [], triage, 'PACIENTE_INEXISTENTE'],
    ['llegada duplicada', [llegada], { ...llegada, event_id: 'EV-9' }, 'LLEGADA_DUPLICADA'],
    ['inicio_atencion sin triage', [llegada], inicio, 'SIN_TRIAGE'],
    ['alta sin triage', [llegada], alta, 'SIN_TRIAGE'],
    ['triage repetido', [llegada, triage], { ...triage, event_id: 'EV-9' }, 'TRIAGE_REPETIDO'],
    ['alta sin atención', [llegada, triage], alta, 'SIN_ATENCION'],
    [
      'atención duplicada',
      [llegada, triage, inicio],
      { ...inicio, event_id: 'EV-9' },
      'ATENCION_DUPLICADA',
    ],
    [
      'evento tras de_alta',
      [llegada, triage, inicio, alta],
      { ...alta, event_id: 'EV-9' },
      'PACIENTE_DE_ALTA',
    ],
    [
      'llegada tras de_alta',
      [llegada, triage, inicio, alta],
      { ...llegada, event_id: 'EV-9', fecha_hora: '2026-12-16T08:00' },
      'PACIENTE_DE_ALTA',
    ],
    [
      'fecha anterior',
      [llegada, triage],
      { ...inicio, fecha_hora: '2026-12-16T06:05' },
      'FECHA_ANTERIOR',
    ],
  ])('%s', (_nombre, previos, evento, reason) => {
    expectRechazo(aplicarEvento(aplicarTodos(previos), evento), reason);
  });

  it('aplicarEventoOrThrow lanza DomainTransitionError con contexto', () => {
    expect(() => aplicarEventoOrThrow(undefined, alta)).toThrow(DomainTransitionError);
    const result = aplicarEvento(undefined, alta);
    if (result.ok) throw new Error('Debía rechazarse');
    expect(result.error).toMatchObject({
      event_id: 'EV-4',
      paciente_id: PAC,
      estado_actual: null,
      tipo_evento: 'alta',
    });
  });

  describe('casos de input/ejemplos_aceptacion.json', () => {
    it('EV-9001: alta de PAC-240 sin llegada ni triage', () => {
      const ev: EventoClinico = {
        event_id: 'EV-9001',
        paciente_id: 'PAC-240',
        tipo: 'alta',
        fecha_hora: '2026-12-16T09:00',
      };
      expectRechazo(aplicarEvento(undefined, ev), 'PACIENTE_INEXISTENTE');
    });

    it('EV-9003 y EV-0111: PAC-241 sin triage y con segunda llegada', () => {
      const pac241 = enEstado([
        {
          event_id: 'EV-9002',
          paciente_id: 'PAC-241',
          tipo: 'llegada',
          fecha_hora: '2026-12-16T09:10',
        },
      ]);
      expectRechazo(
        aplicarEvento(pac241, {
          event_id: 'EV-9003',
          paciente_id: 'PAC-241',
          tipo: 'inicio_atencion',
          fecha_hora: '2026-12-16T09:20',
          box: 'BOX-2',
        }),
        'SIN_TRIAGE',
      );
      expectRechazo(
        aplicarEvento(pac241, {
          event_id: 'EV-0111',
          paciente_id: 'PAC-241',
          tipo: 'llegada',
          fecha_hora: '2026-12-16T10:09',
        }),
        'LLEGADA_DUPLICADA',
      );
    });

    it('EV-9004: triage de PAC-242 antes de su llegada', () => {
      const ev: EventoClinico = {
        event_id: 'EV-9004',
        paciente_id: 'PAC-242',
        tipo: 'triage',
        fecha_hora: '2026-12-16T09:30',
        categoria: 3,
      };
      expectRechazo(aplicarEvento(undefined, ev), 'PACIENTE_INEXISTENTE');
    });
  });
});
