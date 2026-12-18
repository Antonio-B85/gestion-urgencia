import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  crearSimuladorCamas,
  ErrorResponseSchema,
  type EstadoResponse,
  EstadoResponseSchema,
  type SimuladorCamas,
} from '../../../src/bed_simulator/index.js';
import {
  type BoxesConfig,
  ManualClock,
  type SistemaCamasConfig,
} from '../../../src/domain/index.js';
import { fecha } from '../../helpers/pacientes.js';

const boxes: BoxesConfig = { boxes: [{ box_id: 'BOX-1' }, { box_id: 'BOX-2' }] };

/** Sin latencia y con una falla perdida en una ventana enorme: respuestas inmediatas. */
const config: SistemaCamasConfig = {
  conector: { timeout_ms: 3000, reintentos_max: 2 },
  simulador: {
    puerto: 0,
    latencia_min_ms: 0,
    latencia_max_ms: 0,
    fallos: { uno_de_cada: 100_000 },
    factor_modo_rapido: 10,
    body_limit_bytes: 16384,
  },
};

describe('simulador de camas (R5)', () => {
  let sim: SimuladorCamas;

  const crear = (): SimuladorCamas => {
    sim = crearSimuladorCamas({
      boxes,
      config,
      seed: 1,
      fastMode: true,
      clock: new ManualClock(fecha('2026-12-16T10:00')),
    });
    return sim;
  };

  const asignar = (payload: object): Promise<LightMyRequestResponse> =>
    sim.app.inject({ method: 'POST', url: '/asignar', payload });

  const estado = async (): Promise<EstadoResponse> => {
    const res = await sim.app.inject({ method: 'GET', url: '/estado' });
    return EstadoResponseSchema.parse(res.json());
  };

  afterEach(async () => {
    await sim.close();
  });

  it('idempotencia: la misma clave devuelve el mismo box sin reasignar', async () => {
    crear();
    const a = await asignar({ paciente_id: 'PAC-1', clave: 'CAMA-PAC-1' });
    const b = await asignar({ paciente_id: 'PAC-1', clave: 'CAMA-PAC-1' });
    expect(a.statusCode).toBe(200);
    expect(a.json()).toEqual({ paciente_id: 'PAC-1', box: 'BOX-1' });
    expect(b.json()).toEqual(a.json());
    const e = await estado();
    expect(e.asignaciones).toHaveLength(1);
    expect(e.asignaciones[0]).toMatchObject({
      paciente_id: 'PAC-1',
      box: 'BOX-1',
      clave: 'CAMA-PAC-1',
      asignado_at: '2026-12-16T10:00:00.000Z',
    });
    expect(e.boxes_libres).toEqual(['BOX-2']);
    expect(e.total_solicitudes).toBe(1);
  });

  it('409 cuando la clave se reutiliza con otro paciente', async () => {
    crear();
    await asignar({ paciente_id: 'PAC-1', clave: 'K-1' });
    const res = await asignar({ paciente_id: 'PAC-2', clave: 'K-1' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      codigo: 'CLAVE_EN_CONFLICTO',
      mensaje: 'La clave ya fue usada por otro paciente',
    });
  });

  it('un mismo paciente con otra clave recibe el box que ya tenía', async () => {
    crear();
    await asignar({ paciente_id: 'PAC-1', clave: 'K-1' });
    const res = await asignar({ paciente_id: 'PAC-1', clave: 'K-2' });
    expect(res.json()).toEqual({ paciente_id: 'PAC-1', box: 'BOX-1' });
    expect((await estado()).asignaciones).toHaveLength(1);
  });

  it('409 SIN_BOX_LIBRE al agotar el inventario', async () => {
    crear();
    await asignar({ paciente_id: 'PAC-1', clave: 'K-1' });
    await asignar({ paciente_id: 'PAC-2', clave: 'K-2' });
    const res = await asignar({ paciente_id: 'PAC-3', clave: 'K-3' });
    expect(res.statusCode).toBe(409);
    expect(ErrorResponseSchema.parse(res.json()).codigo).toBe('SIN_BOX_LIBRE');
  });

  it.each([
    ['sin clave', { paciente_id: 'PAC-1' }],
    ['clave extra', { paciente_id: 'PAC-1', clave: 'K', extra: true }],
    ['caracteres no permitidos', { paciente_id: 'PAC 1', clave: 'K' }],
    ['tipo incorrecto', { paciente_id: 1, clave: 'K' }],
  ])('400 ante cuerpo inválido (%s)', async (_caso, payload) => {
    crear();
    const res = await asignar(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ codigo: 'SOLICITUD_INVALIDA', mensaje: 'Solicitud inválida' });
  });

  it('400 genérico ante JSON mal formado, sin exponer detalles internos', async () => {
    crear();
    const res = await sim.app.inject({
      method: 'POST',
      url: '/asignar',
      headers: { 'content-type': 'application/json' },
      payload: '{"paciente_id":',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ codigo: 'SOLICITUD_INVALIDA', mensaje: 'Solicitud inválida' });
    expect(res.body).not.toMatch(/stack|FST_|at /);
  });

  it('413 cuando el cuerpo supera bodyLimit (16 KiB)', async () => {
    crear();
    const res = await asignar({ paciente_id: 'P'.repeat(20_000), clave: 'K' });
    expect(res.statusCode).toBe(413);
    expect(ErrorResponseSchema.parse(res.json()).codigo).toBe('CARGA_EXCESIVA');
  });

  it('404 genérico en rutas desconocidas', async () => {
    crear();
    const res = await sim.app.inject({ method: 'GET', url: '/admin' });
    expect(res.statusCode).toBe(404);
    expect(ErrorResponseSchema.parse(res.json()).codigo).toBe('NO_ENCONTRADO');
  });

  it('modos forzados: 503 mientras dura la caída y recuperación posterior', async () => {
    crear();
    sim.control.forzarCaida(true);
    const caida = await asignar({ paciente_id: 'PAC-1', clave: 'K-1' });
    expect(caida.statusCode).toBe(503);
    expect(ErrorResponseSchema.parse(caida.json()).codigo).toBe('NO_DISPONIBLE');
    sim.control.restablecer();
    const ok = await asignar({ paciente_id: 'PAC-1', clave: 'K-1' });
    expect(ok.statusCode).toBe(200);
    const e = await estado();
    expect(e.total_fallos).toBe(1);
    expect(e.asignaciones).toHaveLength(1);
  });

  describe('con servidor real', () => {
    const urlBase = async (): Promise<string> => {
      await sim.app.listen({ host: '127.0.0.1', port: 0 });
      const address = sim.app.server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('El simulador no expone un puerto TCP');
      }
      return `http://127.0.0.1:${String(address.port)}`;
    };

    it('una petición abortada limpia su temporizador y no asigna', async () => {
      crear();
      const base = await urlBase();
      sim.control.forzarLatencia(5_000, 1);
      const controller = new AbortController();
      const pedido = fetch(`${base}/asignar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paciente_id: 'PAC-1', clave: 'K-1' }),
        signal: controller.signal,
      });
      setTimeout(() => {
        controller.abort();
      }, 50);
      await expect(pedido).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 50));
      const res = await fetch(`${base}/estado`);
      const e = EstadoResponseSchema.parse(await res.json());
      expect(e.asignaciones).toEqual([]);
      expect(e.boxes_libres).toEqual(['BOX-1', 'BOX-2']);
    });

    it('close() cancela los temporizadores en vuelo y responde 503', async () => {
      crear();
      const base = await urlBase();
      sim.control.forzarLatencia(60_000, 1);
      const pedido = fetch(`${base}/asignar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paciente_id: 'PAC-1', clave: 'K-1' }),
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const inicio = performance.now();
      await sim.close();
      const res = await pedido;
      expect(res.status).toBe(503);
      expect(performance.now() - inicio).toBeLessThan(2_000);
    });
  });
});
