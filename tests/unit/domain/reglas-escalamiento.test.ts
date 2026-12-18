import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  categoriaSuperior,
  DomainValidationError,
  loadReglasEscalamiento,
  PathSecurityError,
} from '../../../src/domain/index.js';
import { createTempDir, INPUT_DIR, removeDir } from '../../helpers/paths.js';

describe('loadReglasEscalamiento', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('reglas');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('carga y valida el archivo real de input/', async () => {
    const reglas = await loadReglasEscalamiento({ inputDir: INPUT_DIR });
    expect(reglas.factor_umbral).toBe(2);
    expect(reglas.categoria_tope).toBe('C2');
  });

  it('rechaza path traversal', async () => {
    await expect(
      loadReglasEscalamiento({ inputDir: INPUT_DIR, fileName: '../package.json' }),
    ).rejects.toBeInstanceOf(PathSecurityError);
  });

  it('rechaza JSON inválido, factor no positivo y categoría desconocida', async () => {
    const casos = {
      'a.json': '{ roto',
      'b.json': JSON.stringify({ factor_umbral: 0, categoria_tope: 'C2' }),
      'c.json': JSON.stringify({ factor_umbral: 2, categoria_tope: 'C9' }),
    };
    for (const [fileName, contenido] of Object.entries(casos)) {
      await writeFile(path.join(dir, fileName), contenido, 'utf8');
      await expect(loadReglasEscalamiento({ inputDir: dir, fileName })).rejects.toBeInstanceOf(
        DomainValidationError,
      );
    }
  });
});

describe('categoriaSuperior', () => {
  it('sube un nivel y devuelve null para C1', () => {
    expect(categoriaSuperior('C5')).toBe('C4');
    expect(categoriaSuperior('C2')).toBe('C1');
    expect(categoriaSuperior('C1')).toBeNull();
  });
});
