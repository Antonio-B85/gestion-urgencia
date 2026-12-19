import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, depsApp } from '../../../src/api_cli/index.js';
import { ManualClock, SystemClock } from '../../../src/domain/index.js';
import { crearAppDePrueba, json } from '../../helpers/api.js';
import { fecha } from '../../helpers/pacientes.js';
import { createTempDir, removeDir } from '../../helpers/paths.js';

const LLEGADA = {
  event_id: 'EV-T1',
  paciente_id: 'PAC-101',
  tipo: 'llegada',
  fecha_hora: '2026-12-16T07:00',
};

describe('validación y endurecimiento de la frontera HTTP', () => {
  let dir: string;
  let app: FastifyInstance;

  beforeEach(async () => {
    dir = await createTempDir('api-validacion');
    ({ app } = await crearAppDePrueba(dir, new ManualClock(fecha('2026-12-16T07:00'))));
  });

  afterEach(async () => {
    await app.close();
    await removeDir(dir);
  });

  it('400 ante campos extra en el evento (z.strictObject) y nada se audita', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/eventos',
      payload: { ...LLEGADA, inyectado: true },
    });
    expect(res.statusCode).toBe(400);
    expect(json(res)).toMatchObject({ codigo: 'VALIDACION' });
    const auditoria = await app.inject({ method: 'GET', url: '/api/auditoria' });
    expect(json(auditoria)).toMatchObject({ total: 0 });
  });

  it('400 ante query params desconocidos o inválidos', async () => {
    const casos = [
      '/api/alertas?canal=R9',
      '/api/alertas?otro=1',
      '/api/auditoria?limit=abc',
      '/api/auditoria?limit=0',
      '/api/auditoria?desconocido=x',
      '/api/auditoria?action=BORRAR',
      '/api/auditoria/metricas?desde=ayer',
    ];
    for (const url of casos) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(400);
    }
  });

  it('400 ante cuerpos inválidos en lote, configuración y avance de tiempo', async () => {
    const casos: [string, string, unknown][] = [
      ['POST', '/api/eventos/lote', { eventos: [] }],
      ['POST', '/api/eventos/lote', { eventos: [LLEGADA], extra: 1 }],
      ['PATCH', '/api/alertas/config', { categoria: 'C9', habilitada: true }],
      [
        'PATCH',
        '/api/alertas/config',
        { categoria: 'C3', habilitada: true, categorias_habilitadas: [] },
      ],
      ['POST', '/api/simulacion/avanzar-tiempo', { minutos: 0 }],
      ['POST', '/api/simulacion/avanzar-tiempo', { minutos: 5, hasta: '2026-12-16T08:00:00Z' }],
      ['POST', '/api/simulacion/avanzar-tiempo', { hasta: '2026-12-16T08:00' }],
      ['POST', '/api/boxes/reprocesar-pendientes', { forzar: true }],
    ];
    for (const [method, url, payload] of casos) {
      const res = await app.inject({
        method: method === 'PATCH' ? 'PATCH' : 'POST',
        url,
        payload: JSON.stringify(payload),
        headers: { 'content-type': 'application/json' },
      });
      expect(res.statusCode, `${method} ${url} ${JSON.stringify(payload)}`).toBe(400);
    }
  });

  it('400 ante JSON mal formado y 413 si se supera el bodyLimit de 16 KiB', async () => {
    const roto = await app.inject({
      method: 'POST',
      url: '/api/eventos',
      payload: '{"event_id": ',
      headers: { 'content-type': 'application/json' },
    });
    expect(roto.statusCode).toBe(400);
    expect(json(roto)).toMatchObject({ codigo: 'JSON_INVALIDO' });

    const grande = await app.inject({
      method: 'POST',
      url: '/api/eventos',
      payload: { ...LLEGADA, paciente_id: 'x'.repeat(17 * 1024) },
    });
    expect(grande.statusCode).toBe(413);
  });

  it('404 con cuerpo genérico para rutas inexistentes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/no-existe' });
    expect(res.statusCode).toBe(404);
    expect(json(res)).toEqual({ codigo: 'NO_ENCONTRADO', mensaje: 'Recurso no encontrado' });
  });

  it('422 al solicitar box para un paciente inexistente', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/boxes/solicitar/PAC-NADIE' });
    expect(res.statusCode).toBe(422);
    expect(json(res)).toMatchObject({ resultado: 'rechazado', reason: 'PACIENTE_INEXISTENTE' });
  });
});

describe('modo de reloj y errores internos', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempDir('api-reloj');
  });

  afterEach(async () => {
    await removeDir(dir);
  });

  it('409 al avanzar el tiempo con SystemClock', async () => {
    const { app } = await crearAppDePrueba(dir, new SystemClock());
    const res = await app.inject({
      method: 'POST',
      url: '/api/simulacion/avanzar-tiempo',
      payload: { minutos: 10 },
    });
    expect(res.statusCode).toBe(409);
    expect(json(res)).toMatchObject({ codigo: 'MODO_RELOJ' });
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(json(health)).toMatchObject({ status: 'ok', clock_mode: 'system' });
    await app.close();
  });

  it('500 sanitizado cuando un servicio lanza un error inesperado', async () => {
    const { sistema } = await crearAppDePrueba(dir, new ManualClock(fecha('2026-12-16T07:00')));
    const fallar = (): never => {
      throw new Error('boom en C:\\ruta\\secreta\\db.ts');
    };
    const app = await buildApp({
      ...depsApp(sistema),
      queueEngine: {
        getCola: fallar,
        refrescarCola: fallar,
        evaluarEscalamientos: fallar,
      },
    });
    const res = await app.inject({ method: 'GET', url: '/api/cola' });
    expect(res.statusCode).toBe(500);
    expect(json(res)).toEqual({ codigo: 'ERROR_INTERNO', mensaje: 'Error interno del servidor' });
    expect(res.body).not.toContain('secreta');
    expect(res.body).not.toContain('stack');
    await app.close();
  });
});
