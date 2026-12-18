import { describe, expect, it } from 'vitest';
import {
  parseEventoLinea,
  parseFechaHora,
  toCategoria,
  toNumeroCategoria,
} from '../../../src/domain/index.js';
import { loadEventos } from '../../helpers/replay.js';

const base = { event_id: 'EV-1', paciente_id: 'PAC-1', fecha_hora: '2026-12-16T06:00' };

function linea(obj: Record<string, unknown>): string {
  return JSON.stringify(obj);
}

describe('EventoClinico', () => {
  it('parsea las 311 líneas de input/eventos.jsonl', async () => {
    const eventos = await loadEventos();
    expect(eventos).toHaveLength(311);
    const triage = eventos.find((evento) => evento.event_id === 'EV-0005');
    expect(triage).toEqual({
      event_id: 'EV-0005',
      paciente_id: 'PAC-201',
      tipo: 'triage',
      fecha_hora: '2026-12-16T06:12',
      categoria: 3,
    });
  });

  it('acepta cada tipo con sus campos', () => {
    expect(parseEventoLinea(linea({ ...base, tipo: 'llegada' })).ok).toBe(true);
    expect(parseEventoLinea(linea({ ...base, tipo: 'triage', categoria: 1 })).ok).toBe(true);
    expect(parseEventoLinea(linea({ ...base, tipo: 'inicio_atencion', box: 'BOX-1' })).ok).toBe(
      true,
    );
    expect(parseEventoLinea(linea({ ...base, tipo: 'alta' })).ok).toBe(true);
    expect(parseEventoLinea(linea({ ...base, tipo: 'hospitalizacion' })).ok).toBe(true);
  });

  it.each([
    ['categoria 0', { ...base, tipo: 'triage', categoria: 0 }],
    ['categoria 6', { ...base, tipo: 'triage', categoria: 6 }],
    ['categoria texto', { ...base, tipo: 'triage', categoria: '3' }],
    ['box ausente', { ...base, tipo: 'inicio_atencion' }],
    ['fecha con segundos', { ...base, tipo: 'llegada', fecha_hora: '2026-12-16T06:00:00' }],
    ['fecha inexistente', { ...base, tipo: 'llegada', fecha_hora: '2026-02-30T06:00' }],
    ['tipo desconocido', { ...base, tipo: 'traslado' }],
    ['campo extra', { ...base, tipo: 'llegada', categoria: 3 }],
  ])('rechaza %s', (_nombre, obj) => {
    expect(parseEventoLinea(linea(obj)).ok).toBe(false);
  });

  it('rechaza JSON mal formado sin lanzar', () => {
    expect(parseEventoLinea('{ no json').ok).toBe(false);
  });
});

describe('conversores', () => {
  it('convierte fecha_hora de forma determinista', () => {
    expect(parseFechaHora('2026-12-16T11:05').toISOString()).toBe('2026-12-16T11:05:00.000Z');
  });

  it('convierte categorías numéricas e internas', () => {
    expect(toCategoria(3)).toBe('C3');
    expect(toNumeroCategoria('C5')).toBe(5);
    expect(() => toCategoria(0)).toThrow();
    expect(() => toCategoria(2.5)).toThrow();
  });
});
