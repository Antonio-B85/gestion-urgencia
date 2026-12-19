import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClienteCamas } from '../../src/bed_allocator/index.js';
import { ManualClock } from '../../src/domain/index.js';
import { ARCHIVO_DIR } from '../../src/storage/index.js';
import { crearAppDePrueba, json } from '../helpers/api.js';
import { fecha } from '../helpers/pacientes.js';
import { createTempDir, removeDir } from '../helpers/paths.js';

/** Sistema de camas que siempre asigna BOX-2 a la primera. */
const clienteOk: ClienteCamas = {
  asignar: () =>
    Promise.resolve({
      box: 'BOX-2',
      metricas: { intentos: 1, reintentos: 0, timeouts: 0, fallos_503: 0, errores_red: 0 },
    }),
};

const evento = (
  id: string,
  pacienteId: string,
  tipo: string,
  fechaHora: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  event_id: id,
  paciente_id: pacienteId,
  tipo,
  fecha_hora: fechaHora,
  ...extra,
});

const LOTE = [
  evento('R-1', 'PAC-R1', 'llegada', '2026-12-16T07:00'),
  evento('R-2', 'PAC-R1', 'triage', '2026-12-16T07:05', { categoria: 4 }),
  evento('R-3', 'PAC-R2', 'llegada', '2026-12-16T07:10'),
  evento('R-4', 'PAC-R2', 'triage', '2026-12-16T07:15', { categoria: 2 }),
  evento('R-5', 'PAC-R3', 'llegada', '2026-12-16T07:20'),
  evento('R-6', 'PAC-R3', 'triage', '2026-12-16T07:25', { categoria: 3 }),
];

describe('persistencia tras reinicio de la API', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('api-restart');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('una segunda instancia sobre el mismo data/ conserva cola, boxes y bitácora', async () => {
    const reloj1 = new ManualClock(fecha('2026-12-16T08:00'));
    const primera = await crearAppDePrueba(dir, reloj1, { cliente: clienteOk });
    const api1 = primera.app;
    expect(
      (await api1.inject({ method: 'POST', url: '/api/eventos/lote', payload: { eventos: LOTE } }))
        .statusCode,
    ).toBe(200);
    const solicitud = await api1.inject({ method: 'POST', url: '/api/boxes/solicitar/PAC-R2' });
    expect(json(solicitud)).toMatchObject({ resultado: 'asignado', box: 'BOX-2' });
    const avance = await api1.inject({
      method: 'POST',
      url: '/api/simulacion/avanzar-tiempo',
      payload: { minutos: 300 },
    });
    expect(avance.statusCode).toBe(200);

    const vistas = async (api: typeof api1): Promise<unknown[]> =>
      Promise.all(
        ['/api/cola', '/api/boxes', '/api/auditoria'].map(async (url) =>
          json(await api.inject({ method: 'GET', url })),
        ),
      );
    const antes = await vistas(api1);
    expect(antes[2]).toMatchObject({ lineas_corruptas: [] });
    await api1.close();

    const reloj2 = new ManualClock(reloj1.now());
    const segunda = await crearAppDePrueba(dir, reloj2, { cliente: clienteOk });
    expect(await vistas(segunda.app)).toEqual(antes);
    const auditoria = json(await segunda.app.inject({ method: 'GET', url: '/api/auditoria' }));
    expect(auditoria).toMatchObject({ lineas_corruptas: [] });
    await segunda.app.close();

    // Arranque limpio: archiva (sin truncar) y empieza vacío.
    const bitacoraPrevia = await readFile(segunda.sistema.audit.filePath, 'utf8');
    const snapshotPrevio = await readFile(segunda.sistema.repo.filePath, 'utf8');
    const limpia = await crearAppDePrueba(dir, new ManualClock(reloj1.now()), {
      cliente: clienteOk,
      clean: true,
    });
    expect(json(await limpia.app.inject({ method: 'GET', url: '/api/cola' }))).toMatchObject({
      total: 0,
    });
    expect(json(await limpia.app.inject({ method: 'GET', url: '/api/auditoria' }))).toMatchObject({
      total: 0,
    });
    const boxes = json(await limpia.app.inject({ method: 'GET', url: '/api/boxes' }));
    expect(JSON.stringify(boxes)).not.toContain('"ocupado"');

    const carpeta = limpia.sistema.archivo?.carpeta ?? '';
    expect(path.dirname(carpeta)).toBe(path.join(dir, ARCHIVO_DIR));
    expect((await readdir(carpeta)).sort()).toEqual(['audit.jsonl', 'state.snapshot.json']);
    expect(await readFile(path.join(carpeta, 'audit.jsonl'), 'utf8')).toBe(bitacoraPrevia);
    expect(await readFile(path.join(carpeta, 'state.snapshot.json'), 'utf8')).toBe(snapshotPrevio);
    await limpia.app.close();
  });
});
