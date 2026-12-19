import { beforeAll, describe, expect, it } from 'vitest';
import {
  enriquecerCola,
  loadQueuePolicy,
  type QueueEntry,
  type QueuePolicy,
  resumirCola,
} from '../../../src/queue_engine/index.js';
import { INPUT_DIR } from '../../helpers/paths.js';

function entry(
  posicion: number,
  id: string,
  categoria: number,
  espera: number,
  extra: Partial<QueueEntry> = {},
): QueueEntry {
  return {
    posicion,
    paciente_id: id,
    estado: 'en_espera',
    categoria_triage: categoria,
    categoria_efectiva: categoria,
    escalada: false,
    motivo: null,
    triage_at: '2026-12-16T07:00:00.000Z',
    espera_minutos: espera,
    ...extra,
  };
}

describe('vista de cola para el Jefe de Turno', () => {
  let policy: QueuePolicy;

  beforeAll(async () => {
    policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
  });

  it('usa el objetivo de la categoría efectiva y marca excedido con desigualdad estricta', () => {
    const objetivoC3 = policy.tiempos.objetivo.C3;
    const filas = enriquecerCola(
      [
        entry(1, 'A', 3, objetivoC3),
        entry(2, 'B', 3, objetivoC3 + 1),
        entry(3, 'C', 4, 10, { categoria_efectiva: 3, escalada: true, motivo: 'm' }),
      ],
      policy,
    );
    expect(filas.map((f) => [f.paciente_id, f.categoria, f.excedido])).toEqual([
      ['A', 'C3', false],
      ['B', 'C3', true],
      ['C', 'C3', false],
    ]);
    expect(filas[0]).toMatchObject({
      tiempo_objetivo_minutos: objetivoC3,
      box_asignado: null,
      escalado: false,
    });
    expect(filas[2]).toMatchObject({
      categoria_triage: 'C4',
      escalado: true,
      motivo_escalamiento: 'm',
    });
  });

  it('resume conteos por categoría, excedidos y pendientes de box', () => {
    const resumen = resumirCola(
      [
        entry(1, 'A', 1, 0),
        entry(2, 'B', 3, policy.tiempos.objetivo.C3 + 5, { estado: 'pendiente_de_box' }),
        entry(3, 'C', 3, 0),
      ],
      policy,
    );
    expect(resumen).toEqual({
      total: 3,
      por_categoria: { C1: 1, C2: 0, C3: 2, C4: 0, C5: 0 },
      excedidos: 1,
      pendientes_de_box: 1,
    });
  });
});
