import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DomainValidationError,
  loadTiemposObjetivo,
  PathSecurityError,
  tiempoObjetivoMinutos,
} from '../../../src/domain/index.js';
import { createTempDir, INPUT_DIR, removeDir } from '../../helpers/paths.js';

describe('loadTiemposObjetivo', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('tiempos');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('carga y valida el archivo real de input/', async () => {
    const tiempos = await loadTiemposObjetivo({ inputDir: INPUT_DIR });
    expect(tiempos.objetivo).toEqual({ C1: 0, C2: 10, C3: 60, C4: 120, C5: 240 });
    expect(tiempoObjetivoMinutos(tiempos, 'C4')).toBe(120);
  });

  it('rechaza path traversal', async () => {
    await expect(
      loadTiemposObjetivo({ inputDir: INPUT_DIR, fileName: '../package.json' }),
    ).rejects.toBeInstanceOf(PathSecurityError);
  });

  it('rechaza JSON inválido', async () => {
    await writeFile(path.join(dir, 't.json'), '{ roto', 'utf8');
    await expect(loadTiemposObjetivo({ inputDir: dir, fileName: 't.json' })).rejects.toBeInstanceOf(
      DomainValidationError,
    );
  });

  it('rechaza categorías faltantes o valores negativos', async () => {
    const incompleto = { unidad: 'min', objetivo: { C1: 0, C2: 10, C3: 60, C4: 120 } };
    await writeFile(path.join(dir, 'a.json'), JSON.stringify(incompleto), 'utf8');
    await expect(loadTiemposObjetivo({ inputDir: dir, fileName: 'a.json' })).rejects.toBeInstanceOf(
      DomainValidationError,
    );

    const negativo = { unidad: 'min', objetivo: { C1: -1, C2: 10, C3: 60, C4: 120, C5: 240 } };
    await writeFile(path.join(dir, 'b.json'), JSON.stringify(negativo), 'utf8');
    await expect(loadTiemposObjetivo({ inputDir: dir, fileName: 'b.json' })).rejects.toBeInstanceOf(
      DomainValidationError,
    );
  });

  it('informa archivo inexistente como error de validación', async () => {
    await expect(
      loadTiemposObjetivo({ inputDir: dir, fileName: 'no-existe.json' }),
    ).rejects.toBeInstanceOf(DomainValidationError);
  });
});
