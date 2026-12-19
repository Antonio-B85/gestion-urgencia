import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ManualClock, PathSecurityError } from '../../../src/domain/index.js';
import { ARCHIVO_DIR, archivarDatos } from '../../../src/storage/index.js';
import { fecha } from '../../helpers/pacientes.js';
import { createTempDir, removeDir } from '../../helpers/paths.js';

const ARCHIVOS = ['state.snapshot.json', 'audit.jsonl'];

describe('archivarDatos (arranque limpio sin truncar)', () => {
  let dir: string;
  const clock = new ManualClock(fecha('2026-12-16T12:00'));

  beforeEach(async () => {
    dir = await createTempDir('archivo');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('mueve los archivos existentes intactos a archivo/<ISO>/', async () => {
    await writeFile(path.join(dir, 'audit.jsonl'), '{"a":1}\n{"a":2}\n', 'utf8');
    await writeFile(path.join(dir, 'state.snapshot.json'), '{"v":2}', 'utf8');

    const resultado = await archivarDatos({ dataDir: dir, clock, archivos: ARCHIVOS });

    expect(resultado.archivados).toEqual(ARCHIVOS);
    expect(resultado.carpeta).toBe(path.join(dir, ARCHIVO_DIR, '2026-12-16T12-00-00-000Z'));
    const carpeta = resultado.carpeta ?? '';
    expect(await readFile(path.join(carpeta, 'audit.jsonl'), 'utf8')).toBe('{"a":1}\n{"a":2}\n');
    expect(await readFile(path.join(carpeta, 'state.snapshot.json'), 'utf8')).toBe('{"v":2}');
    expect((await readdir(dir)).sort()).toEqual([ARCHIVO_DIR]);
  });

  it('no crea carpeta si no hay nada y nunca reutiliza una carpeta previa', async () => {
    expect(await archivarDatos({ dataDir: dir, clock, archivos: ARCHIVOS })).toEqual({
      carpeta: null,
      archivados: [],
    });

    await writeFile(path.join(dir, 'audit.jsonl'), 'uno\n', 'utf8');
    const primero = await archivarDatos({ dataDir: dir, clock, archivos: ARCHIVOS });
    await writeFile(path.join(dir, 'audit.jsonl'), 'dos\n', 'utf8');
    const segundo = await archivarDatos({ dataDir: dir, clock, archivos: ARCHIVOS });

    expect(segundo.carpeta).not.toBe(primero.carpeta);
    expect(await readFile(path.join(primero.carpeta ?? '', 'audit.jsonl'), 'utf8')).toBe('uno\n');
    expect(await readFile(path.join(segundo.carpeta ?? '', 'audit.jsonl'), 'utf8')).toBe('dos\n');
  });

  it('rechaza nombres que escapan de dataDir', async () => {
    await expect(
      archivarDatos({ dataDir: dir, clock, archivos: ['../fuera.json'] }),
    ).rejects.toThrow(PathSecurityError);
  });
});
