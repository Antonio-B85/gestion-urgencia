import { describe, expect, it } from 'vitest';
import {
  DomainValidationError,
  loadSistemaCamasConfig,
  parseSistemaCamasConfig,
  PathSecurityError,
} from '../../../src/domain/index.js';
import { INPUT_DIR } from '../../helpers/paths.js';

const base = {
  conector: { timeout_ms: 3000, reintentos_max: 2 },
  simulador: {
    puerto: 3001,
    latencia_min_ms: 0,
    latencia_max_ms: 6000,
    fallos: { uno_de_cada: 5 },
    factor_modo_rapido: 10,
    body_limit_bytes: 16384,
  },
};

describe('configuración del sistema de camas', () => {
  it('carga input/sistema_camas.json con los valores del contrato', async () => {
    const config = await loadSistemaCamasConfig({ inputDir: INPUT_DIR });
    expect(config.conector).toEqual({ timeout_ms: 3000, reintentos_max: 2 });
    expect(config.simulador).toMatchObject({
      puerto: 3001,
      latencia_min_ms: 0,
      latencia_max_ms: 6000,
      fallos: { uno_de_cada: 5 },
      factor_modo_rapido: 10,
      body_limit_bytes: 16384,
    });
  });

  it('acepta BOM y una configuración válida', () => {
    expect(parseSistemaCamasConfig(`\uFEFF${JSON.stringify(base)}`).conector.timeout_ms).toBe(3000);
  });

  it('rechaza claves extra', () => {
    const raw = JSON.stringify({ ...base, conector: { ...base.conector, extra: 1 } });
    expect(() => parseSistemaCamasConfig(raw)).toThrow(DomainValidationError);
  });

  it('rechaza latencias invertidas', () => {
    const raw = JSON.stringify({
      ...base,
      simulador: { ...base.simulador, latencia_min_ms: 7000 },
    });
    expect(() => parseSistemaCamasConfig(raw)).toThrow(DomainValidationError);
  });

  it('rechaza un timeout no positivo y JSON inválido', () => {
    const raw = JSON.stringify({ ...base, conector: { timeout_ms: 0, reintentos_max: 2 } });
    expect(() => parseSistemaCamasConfig(raw)).toThrow(DomainValidationError);
    expect(() => parseSistemaCamasConfig('{')).toThrow(DomainValidationError);
  });

  it('confina la ruta dentro de input/', async () => {
    await expect(
      loadSistemaCamasConfig({ inputDir: INPUT_DIR, fileName: '../package.json' }),
    ).rejects.toThrow(PathSecurityError);
  });
});
