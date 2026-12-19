import { describe, expect, it } from 'vitest';
import {
  contarPorCategoria,
  debeEmitir,
  eventIdSaturacion,
  formatearNotaSaturacion,
  pacienteDeEventoCamas,
  parsearNotaSaturacion,
} from '../../../src/alerting/index.js';
import { fecha } from '../../helpers/pacientes.js';

const ULTIMA = '2026-12-16T10:00:00.000Z';

describe('formato y reglas puras de alertas', () => {
  it('límite de frecuencia: 59 min suprime, 60 min emite, sin previa emite', () => {
    expect(debeEmitir(undefined, fecha('2026-12-16T10:00'), 60)).toBe(true);
    expect(debeEmitir(ULTIMA, fecha('2026-12-16T10:59'), 60)).toBe(false);
    expect(debeEmitir(ULTIMA, fecha('2026-12-16T11:00'), 60)).toBe(true);
    expect(debeEmitir(ULTIMA, fecha('2026-12-16T13:00'), 60)).toBe(true);
  });

  it('una marca previa ilegible no bloquea la alerta', () => {
    expect(debeEmitir('no-es-fecha', fecha('2026-12-16T10:00'), 60)).toBe(true);
  });

  it('event_id ALT-R7-<CAT>-<ISO>', () => {
    expect(eventIdSaturacion('C3', fecha('2026-12-16T07:14'))).toBe(
      'ALT-R7-C3-2026-12-16T07:14:00.000Z',
    );
  });

  it('la nota R7 se formatea y se vuelve a leer sin pérdida', () => {
    const datos = { categoria: 'C4', pacientes_esperando: 7, umbral: 5 } as const;
    const nota = formatearNotaSaturacion(datos);
    expect(nota).toBe(
      'R7_SATURACION: C4 con 7 pacientes esperando en MAIN_QUEUE (umbral 5); destinatario JEFE_DE_TURNO',
    );
    expect(parsearNotaSaturacion(nota)).toEqual(datos);
    expect(parsearNotaSaturacion('R6_CONTINGENCIA: otra cosa')).toBeNull();
    expect(parsearNotaSaturacion(undefined)).toBeNull();
  });

  it('cuenta la cola por categoría efectiva', () => {
    const cola = {
      getCola: () => [
        { categoria_efectiva: 3 },
        { categoria_efectiva: 3 },
        { categoria_efectiva: 2 },
      ],
    };
    expect(contarPorCategoria(cola)).toEqual(
      new Map([
        ['C3', 2],
        ['C2', 1],
      ]),
    );
  });

  it('extrae el paciente de un event_id del conector de camas', () => {
    expect(pacienteDeEventoCamas('CAM-PAC-B-2026-12-16T10:00:00.000Z')).toBe('PAC-B');
    expect(pacienteDeEventoCamas('SOL-PAC-B')).toBeNull();
    expect(pacienteDeEventoCamas('CAM-PAC-B')).toBeNull();
  });
});
