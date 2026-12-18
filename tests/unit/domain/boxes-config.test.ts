import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BoxStateSchema,
  DomainValidationError,
  loadBoxesConfig,
  PathSecurityError,
} from '../../../src/domain/index.js';
import { createTempDir, INPUT_DIR, removeDir } from '../../helpers/paths.js';

describe('loadBoxesConfig', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('boxes');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  async function cargar(contenido: unknown): Promise<unknown> {
    await writeFile(path.join(dir, 'b.json'), JSON.stringify(contenido), 'utf8');
    return loadBoxesConfig({ inputDir: dir, fileName: 'b.json' });
  }

  it('carga el inventario real de input/ en orden', async () => {
    const config = await loadBoxesConfig({ inputDir: INPUT_DIR });
    expect(config.boxes.map((box) => box.box_id)).toEqual([
      'BOX-1',
      'BOX-2',
      'BOX-3',
      'BOX-4',
      'BOX-5',
      'BOX-6',
      'BOX-7',
      'BOX-8',
    ]);
  });

  it('rechaza ids repetidos, campos desconocidos e inventario vacío', async () => {
    await expect(cargar({ boxes: [{ box_id: 'A' }, { box_id: 'A' }] })).rejects.toBeInstanceOf(
      DomainValidationError,
    );
    await expect(cargar({ boxes: [{ box_id: 'A', tipo: 'x' }] })).rejects.toBeInstanceOf(
      DomainValidationError,
    );
    await expect(cargar({ boxes: [{ box_id: 'A' }], extra: 1 })).rejects.toBeInstanceOf(
      DomainValidationError,
    );
    await expect(cargar({ boxes: [] })).rejects.toBeInstanceOf(DomainValidationError);
  });

  it('rechaza JSON inválido y archivo inexistente', async () => {
    await writeFile(path.join(dir, 'roto.json'), '{ roto', 'utf8');
    await expect(loadBoxesConfig({ inputDir: dir, fileName: 'roto.json' })).rejects.toBeInstanceOf(
      DomainValidationError,
    );
    await expect(loadBoxesConfig({ inputDir: dir })).rejects.toBeInstanceOf(DomainValidationError);
  });

  it('rechaza path traversal', async () => {
    await expect(
      loadBoxesConfig({ inputDir: INPUT_DIR, fileName: '../package.json' }),
    ).rejects.toBeInstanceOf(PathSecurityError);
  });
});

describe('BoxStateSchema', () => {
  const at = '2026-12-16T08:00:00.000Z';

  it('acepta libre sin ocupante y ocupado con ocupante', () => {
    expect(BoxStateSchema.safeParse({ box_id: 'BOX-1', estado: 'libre' }).success).toBe(true);
    expect(
      BoxStateSchema.safeParse({
        box_id: 'BOX-1',
        estado: 'ocupado',
        paciente_id: 'PAC-1',
        ocupado_desde: at,
      }).success,
    ).toBe(true);
  });

  it('rechaza estados incoherentes', () => {
    expect(BoxStateSchema.safeParse({ box_id: 'BOX-1', estado: 'ocupado' }).success).toBe(false);
    expect(
      BoxStateSchema.safeParse({ box_id: 'BOX-1', estado: 'libre', paciente_id: 'PAC-1' }).success,
    ).toBe(false);
  });
});
