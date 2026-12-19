import { describe, expect, it } from 'vitest';
import {
  loadAlertasSaturacionConfig,
  parseAlertasSaturacionConfig,
} from '../../../src/alerting/index.js';
import { DomainValidationError, PathSecurityError } from '../../../src/domain/index.js';
import { INPUT_DIR } from '../../helpers/paths.js';

const base = {
  umbral_pacientes: 5,
  ventana_supresion_minutos: 60,
  categorias_habilitadas_por_defecto: ['C3'],
};

const parse = (value: unknown): unknown => parseAlertasSaturacionConfig(JSON.stringify(value));

describe('configuración de alertas de saturación (R7)', () => {
  it('carga input/alertas_saturacion.json: umbral 5, ventana 60 min y solo C3', async () => {
    const config = await loadAlertasSaturacionConfig({ inputDir: INPUT_DIR });
    expect(config).toMatchObject(base);
  });

  it('acepta BOM y una configuración sin nota', () => {
    expect(parseAlertasSaturacionConfig(`\uFEFF${JSON.stringify(base)}`)).toEqual(base);
  });

  it('acepta una lista vacía y varias categorías', () => {
    expect(parse({ ...base, categorias_habilitadas_por_defecto: [] })).toMatchObject({
      categorias_habilitadas_por_defecto: [],
    });
    expect(parse({ ...base, categorias_habilitadas_por_defecto: ['C1', 'C5'] })).toMatchObject({
      categorias_habilitadas_por_defecto: ['C1', 'C5'],
    });
  });

  it.each([
    ['clave extra', { ...base, extra: true }],
    ['umbral 0', { ...base, umbral_pacientes: 0 }],
    ['umbral negativo', { ...base, umbral_pacientes: -1 }],
    ['umbral decimal', { ...base, umbral_pacientes: 4.5 }],
    ['ventana 0', { ...base, ventana_supresion_minutos: 0 }],
    ['ventana como texto', { ...base, ventana_supresion_minutos: '60' }],
    ['categoría inexistente', { ...base, categorias_habilitadas_por_defecto: ['C6'] }],
    ['categoría numérica', { ...base, categorias_habilitadas_por_defecto: [3] }],
    ['categorías duplicadas', { ...base, categorias_habilitadas_por_defecto: ['C3', 'C3'] }],
    ['falta el umbral', { ventana_supresion_minutos: 60, categorias_habilitadas_por_defecto: [] }],
  ])('rechaza %s', (_caso, value) => {
    expect(() => parse(value)).toThrow(DomainValidationError);
  });

  it('rechaza JSON inválido', () => {
    expect(() => parseAlertasSaturacionConfig('{')).toThrow(DomainValidationError);
  });

  it('falla con error tipado si el archivo no existe', async () => {
    await expect(
      loadAlertasSaturacionConfig({ inputDir: INPUT_DIR, fileName: 'no-existe.json' }),
    ).rejects.toThrow(DomainValidationError);
  });

  it('confina la ruta dentro de input/', async () => {
    await expect(
      loadAlertasSaturacionConfig({ inputDir: INPUT_DIR, fileName: '../package.json' }),
    ).rejects.toThrow(PathSecurityError);
  });
});
