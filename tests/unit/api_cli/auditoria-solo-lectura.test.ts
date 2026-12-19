import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type LectorAuditoria, rutasAuditoria } from '../../../src/api_cli/index.js';
import { ManualClock } from '../../../src/domain/index.js';
import { crearAppDePrueba, json } from '../../helpers/api.js';
import { fecha } from '../../helpers/pacientes.js';
import { createTempDir, removeDir } from '../../helpers/paths.js';

const RUTAS = [
  '/api/auditoria',
  '/api/auditoria/pacientes/PAC-101',
  '/api/auditoria/eventos/EV-0001',
  '/api/auditoria/metricas',
];
const RUTAS_PATRON = [
  '/api/auditoria',
  '/api/auditoria/pacientes/:pacienteId',
  '/api/auditoria/eventos/:eventId',
  '/api/auditoria/metricas',
];
const METODOS_ESCRITURA = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;

describe('perfil Auditor: /api/auditoria/* es estrictamente de solo lectura', () => {
  let dir: string;
  let app: FastifyInstance;

  beforeEach(async () => {
    dir = await createTempDir('api-auditoria');
    ({ app } = await crearAppDePrueba(dir, new ManualClock(fecha('2026-12-16T07:00'))));
  });

  afterEach(async () => {
    await app.close();
    await removeDir(dir);
  });

  it('no registra POST, PUT, PATCH ni DELETE y responde 404 a esos métodos', async () => {
    for (const url of RUTAS_PATRON) {
      expect(app.hasRoute({ method: 'GET', url }), url).toBe(true);
      for (const method of METODOS_ESCRITURA) {
        expect(app.hasRoute({ method, url }), `${method} ${url}`).toBe(false);
      }
    }
    for (const url of RUTAS) {
      for (const method of METODOS_ESCRITURA) {
        const res = await app.inject({ method, url, payload: {} });
        expect(res.statusCode, `${method} ${url}`).toBe(404);
      }
      expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(200);
    }
  });

  it('una escritura rechazada no deja rastro en la bitácora', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auditoria',
      payload: { event_id: 'X', action: 'ALERTA_SATURACION' },
    });
    expect(json(await app.inject({ method: 'GET', url: '/api/auditoria' }))).toMatchObject({
      total: 0,
      registros: [],
    });
  });
});

describe('plugin rutasAuditoria aislado', () => {
  it('funciona con un objeto que solo expone las cuatro consultas de lectura', async () => {
    const vacio = { registros: [], lineas_corruptas: [] };
    const lector: LectorAuditoria = {
      consultar: () => Promise.resolve(vacio),
      getHistorialPaciente: () => Promise.resolve(vacio),
      getHistorialEvento: () => Promise.resolve(vacio),
      getMetricasAuditoria: () => Promise.reject(new Error('no usado')),
    };
    expect(Object.keys(lector).sort()).toEqual([
      'consultar',
      'getHistorialEvento',
      'getHistorialPaciente',
      'getMetricasAuditoria',
    ]);
    const app = Fastify();
    app.setValidatorCompiler(() => (data: unknown) => ({ value: data }));
    await app.register(rutasAuditoria, { auditor: lector });
    await app.ready();
    const res = await app.inject({ method: 'GET', url: '/api/auditoria/pacientes/PAC-101' });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toEqual({ total: 0, registros: [], lineas_corruptas: [] });
    expect(app.printRoutes({ method: 'POST' })).not.toContain('auditoria');
    await app.close();
  });
});
