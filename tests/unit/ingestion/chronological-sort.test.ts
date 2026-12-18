import { describe, expect, it } from 'vitest';
import type { EventoClinico } from '../../../src/domain/index.js';
import { ordenarCronologicamente } from '../../../src/ingestion/index.js';

const llegada = (event_id: string, fecha_hora: string): EventoClinico => ({
  event_id,
  paciente_id: `PAC-${event_id}`,
  tipo: 'llegada',
  fecha_hora,
});

describe('ordenarCronologicamente', () => {
  it('ordena por fecha_hora ascendente sin mutar la entrada', () => {
    const entrada = [
      llegada('C', '2026-12-16T10:00'),
      llegada('A', '2026-12-16T08:00'),
      llegada('B', '2026-12-16T09:00'),
    ];
    const copia = [...entrada];
    expect(ordenarCronologicamente(entrada).map((e) => e.event_id)).toEqual(['A', 'B', 'C']);
    expect(entrada).toEqual(copia);
  });

  it('conserva el orden de llegada en empates', () => {
    const entrada = [
      llegada('X2', '2026-12-16T09:00'),
      llegada('Y', '2026-12-16T08:00'),
      llegada('X1', '2026-12-16T09:00'),
      llegada('X3', '2026-12-16T09:00'),
    ];
    expect(ordenarCronologicamente(entrada).map((e) => e.event_id)).toEqual([
      'Y',
      'X2',
      'X1',
      'X3',
    ]);
  });
});
