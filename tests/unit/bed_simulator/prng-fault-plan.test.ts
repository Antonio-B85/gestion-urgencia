import { describe, expect, it } from 'vitest';
import {
  mulberry32,
  PlanDeFallas,
  type PasoSimulado,
  type PlanDeFallasOptions,
} from '../../../src/bed_simulator/index.js';

const opciones = (cambios: Partial<PlanDeFallasOptions> = {}): PlanDeFallasOptions => ({
  seed: 42,
  latenciaMinMs: 0,
  latenciaMaxMs: 6000,
  unoDeCada: 5,
  fastMode: false,
  factorModoRapido: 10,
  ...cambios,
});

function pasos(plan: PlanDeFallas, n: number): PasoSimulado[] {
  return Array.from({ length: n }, () => plan.siguiente());
}

describe('PRNG mulberry32', () => {
  it('repite la secuencia con la misma semilla y cambia con otra', () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    const c = mulberry32(8);
    const seqA = Array.from({ length: 20 }, () => a());
    expect(Array.from({ length: 20 }, () => b())).toEqual(seqA);
    expect(Array.from({ length: 20 }, () => c())).not.toEqual(seqA);
    expect(seqA.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  it('rechaza semillas no enteras', () => {
    expect(() => mulberry32(1.5)).toThrow(RangeError);
  });
});

describe('PlanDeFallas', () => {
  it('es reproducible con la misma semilla', () => {
    expect(pasos(new PlanDeFallas(opciones()), 50)).toEqual(
      pasos(new PlanDeFallas(opciones()), 50),
    );
  });

  it('falla exactamente 1 de cada 5 solicitudes (una por ventana)', () => {
    const secuencia = pasos(new PlanDeFallas(opciones({ seed: 123 })), 200);
    expect(secuencia.filter((p) => p.falla)).toHaveLength(40);
    for (let i = 0; i < 200; i += 5) {
      expect(secuencia.slice(i, i + 5).filter((p) => p.falla)).toHaveLength(1);
    }
  });

  it('mantiene la latencia dentro de [0, 6000] ms', () => {
    const secuencia = pasos(new PlanDeFallas(opciones()), 200);
    expect(secuencia.every((p) => p.latenciaMs >= 0 && p.latenciaMs <= 6000)).toBe(true);
  });

  it('divide la latencia por 10 en modo rápido', () => {
    const normal = pasos(new PlanDeFallas(opciones()), 30);
    const rapido = pasos(new PlanDeFallas(opciones({ fastMode: true })), 30);
    rapido.forEach((paso, i) => {
      expect(paso.latenciaMs).toBe(Math.floor((normal[i]?.latenciaMs ?? 0) / 10));
      expect(paso.falla).toBe(normal[i]?.falla);
    });
    expect(rapido.every((p) => p.latenciaMs <= 600)).toBe(true);
  });

  it('forzarFallas(n) hace fallar las próximas n solicitudes y luego vuelve al sorteo', () => {
    const plan = new PlanDeFallas(opciones());
    plan.forzarFallas(2);
    expect(pasos(plan, 2)).toEqual([
      { latenciaMs: 0, falla: true },
      { latenciaMs: 0, falla: true },
    ]);
    expect(plan.siguiente()).toEqual(new PlanDeFallas(opciones()).siguiente());
  });

  it('forzarLatencia(ms, n) fija la latencia sin dividir por el modo rápido', () => {
    const plan = new PlanDeFallas(opciones({ fastMode: true }));
    plan.forzarLatencia(900, 2);
    expect(pasos(plan, 2)).toEqual([
      { latenciaMs: 900, falla: false },
      { latenciaMs: 900, falla: false },
    ]);
    expect(plan.siguiente().latenciaMs).toBeLessThanOrEqual(600);
  });

  it('forzarSecuencia reproduce un guion exacto antes de volver al sorteo', () => {
    const plan = new PlanDeFallas(opciones({ fastMode: true }));
    const guion = [
      { latenciaMs: 1000, falla: false },
      { latenciaMs: 0, falla: true },
      { latenciaMs: 0, falla: false },
    ];
    plan.forzarSecuencia(guion);
    expect(pasos(plan, 3)).toEqual(guion);
    expect(plan.siguiente()).toEqual(new PlanDeFallas(opciones({ fastMode: true })).siguiente());
  });

  it('forzarCaida mantiene el 503 hasta restablecer()', () => {
    const plan = new PlanDeFallas(opciones());
    plan.forzarCaida(true);
    expect(pasos(plan, 10).every((p) => p.falla)).toBe(true);
    plan.restablecer();
    expect(pasos(plan, 5).filter((p) => p.falla)).toHaveLength(1);
  });

  it('valida sus parámetros', () => {
    expect(() => new PlanDeFallas(opciones({ unoDeCada: 0 }))).toThrow(RangeError);
    expect(() => new PlanDeFallas(opciones({ latenciaMinMs: 10, latenciaMaxMs: 5 }))).toThrow(
      RangeError,
    );
  });
});
