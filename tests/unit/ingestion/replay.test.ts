import { describe, expect, it } from 'vitest';
import { ManualClock } from '../../../src/domain/index.js';
import {
  type IngestOutcome,
  type IngestorEventos,
  reproducirEventos,
  validarEvento,
} from '../../../src/ingestion/index.js';
import { fecha } from '../../helpers/pacientes.js';

/** Ingesta espía: registra la hora del reloj al recibir cada evento. */
function crearEspia(clock: ManualClock): {
  ingesta: IngestorEventos;
  vistos: { id: string | null; at: string }[];
} {
  const vistos: { id: string | null; at: string }[] = [];
  const procesados = new Set<string>();
  const ingesta: IngestorEventos = {
    ingestarEvento: (raw: unknown): Promise<IngestOutcome> => {
      const validado = validarEvento(raw);
      const at = clock.now().toISOString();
      if (!validado.ok) {
        vistos.push({ id: null, at });
        return Promise.resolve({ resultado: 'invalido', event_id: null, issues: ['x'] });
      }
      const { event_id: eventId, paciente_id: pacienteId } = validado.evento;
      vistos.push({ id: eventId, at });
      if (procesados.has(eventId)) {
        return Promise.resolve({ resultado: 'duplicado', event_id: eventId });
      }
      procesados.add(eventId);
      return Promise.resolve({
        resultado: 'aceptado',
        event_id: eventId,
        paciente_id: pacienteId,
        estado: 'en_espera',
      });
    },
  };
  return { ingesta, vistos };
}

const llegada = (id: string, fechaHora: string): string =>
  JSON.stringify({ event_id: id, paciente_id: `P-${id}`, tipo: 'llegada', fecha_hora: fechaHora });

describe('reproducirEventos (replay evento a evento)', () => {
  it('ordena cronológicamente y sitúa el reloj en la fecha_hora de cada evento', async () => {
    const clock = new ManualClock(fecha('2026-12-16T00:00'));
    const { ingesta, vistos } = crearEspia(clock);
    const report = await reproducirEventos({
      ingesta,
      reloj: clock,
      lineas: [llegada('E2', '2026-12-16T08:00'), llegada('E1', '2026-12-16T07:00')],
    });
    expect(vistos).toEqual([
      { id: 'E1', at: '2026-12-16T07:00:00.000Z' },
      { id: 'E2', at: '2026-12-16T08:00:00.000Z' },
    ]);
    expect(report).toMatchObject({ recibidos: 2, aceptados: 2, duplicados: 0, fuera_de_corte: 0 });
  });

  it('respeta el corte, cuenta duplicados y deja el reloj en `hasta`', async () => {
    const clock = new ManualClock(fecha('2026-12-16T00:00'));
    const { ingesta, vistos } = crearEspia(clock);
    const report = await reproducirEventos({
      ingesta,
      reloj: clock,
      lineas: [
        llegada('E1', '2026-12-16T07:00'),
        llegada('E1', '2026-12-16T07:00'),
        llegada('E3', '2026-12-16T13:00'),
      ],
      hasta: fecha('2026-12-16T12:00'),
    });
    expect(vistos.map((v) => v.id)).toEqual(['E1', 'E1']);
    expect(report).toMatchObject({ aceptados: 1, duplicados: 1, fuera_de_corte: 1 });
    expect(clock.now().toISOString()).toBe('2026-12-16T12:00:00.000Z');
  });

  it('entrega una sola vez las líneas inválidas a la ingesta para auditarlas', async () => {
    const clock = new ManualClock(fecha('2026-12-16T00:00'));
    const { ingesta, vistos } = crearEspia(clock);
    const report = await reproducirEventos({
      ingesta,
      reloj: clock,
      lineas: ['{ no es json', llegada('E1', '2026-12-16T07:00')],
    });
    expect(vistos.filter((v) => v.id === null)).toHaveLength(1);
    expect(report.invalidos).toHaveLength(1);
    expect(report.aceptados).toBe(1);
  });
});
