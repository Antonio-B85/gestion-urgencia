import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { INPUT_DIR } from '../../helpers/paths.js';
import { loadEventos, replayHasta } from '../../helpers/replay.js';

const DiaCompletoSchema = z.object({
  dia_completo: z.object({
    corte: z.string(),
    eventos_hasta_el_corte: z.number(),
    duplicados_ignorados: z.number(),
    rechazados: z.array(z.string()),
  }),
});

describe('aceptación: día completo hasta el corte (CA4)', () => {
  it('reproduce conteos, duplicados y rechazos esperados', async () => {
    const raw = await readFile(path.join(INPUT_DIR, 'ejemplos_aceptacion.json'), 'utf8');
    const esperado = DiaCompletoSchema.parse(JSON.parse(raw)).dia_completo;

    const resultado = replayHasta(await loadEventos(), esperado.corte);

    expect(resultado.lineas).toBe(esperado.eventos_hasta_el_corte);
    expect(resultado.duplicados).toBe(esperado.duplicados_ignorados);
    expect(resultado.rechazados.map((error) => error.event_id).sort()).toEqual(
      [...esperado.rechazados].sort(),
    );
  });

  it('procesa el día completo sin rechazos adicionales', async () => {
    const resultado = replayHasta(await loadEventos(), '2026-12-16T23:59');
    expect(resultado.rechazados.map((error) => error.event_id).sort()).toEqual(
      ['EV-0111', 'EV-9001', 'EV-9003', 'EV-9004'].sort(),
    );
    expect(resultado.duplicados).toBe(9);
  });
});
