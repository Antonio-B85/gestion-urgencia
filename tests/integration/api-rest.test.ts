import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BODY_LIMIT_LOTE, type Sistema, TAGS_OPENAPI } from '../../src/api_cli/index.js';
import {
  crearSimuladorCamas,
  EstadoResponseSchema,
  type PasoSimulado,
  type SimuladorCamas,
} from '../../src/bed_simulator/index.js';
import {
  loadBoxesConfig,
  loadSistemaCamasConfig,
  ManualClock,
  type SistemaCamasConfig,
} from '../../src/domain/index.js';
import { loadEventosJsonl } from '../../src/ingestion/index.js';
import { crearAppDePrueba, json, type OpcionesExtra } from '../helpers/api.js';
import { fecha } from '../helpers/pacientes.js';
import { createTempDir, INPUT_DIR, removeDir } from '../helpers/paths.js';

const OK: PasoSimulado = { latenciaMs: 0, falla: false };
const N503: PasoSimulado = { latenciaMs: 0, falla: true };

const FilaColaSchema = z.looseObject({
  posicion: z.number(),
  paciente_id: z.string(),
  categoria: z.string(),
  estado: z.string(),
  escalado: z.boolean(),
  motivo_escalamiento: z.string().nullable(),
  excedido: z.boolean(),
});
const ColaSchema = z.looseObject({ total: z.number(), cola: z.array(FilaColaSchema) });
const RegistrosSchema = z.looseObject({
  total: z.number(),
  registros: z.array(z.looseObject({ action: z.string(), event_id: z.string() })),
});
const EventoJsonlSchema = z.looseObject({ paciente_id: z.string(), fecha_hora: z.string() });

const CriteriosSchema = z.object({
  criterios_1_y_2: z.object({
    corte: z.string(),
    cola_esperada: z.array(
      z.object({
        paciente_id: z.string(),
        categoria_efectiva: z.number(),
        escalada: z.boolean(),
        motivo: z.string().nullable(),
      }),
    ),
  }),
});

async function eventosDelDataset(): Promise<unknown[]> {
  const lineas = await loadEventosJsonl({ inputDir: INPUT_DIR });
  return lineas.map((linea): unknown => JSON.parse(linea));
}

describe('API REST: criterios de aceptación CA1–CA6 con fastify.inject', () => {
  let dir: string;
  let app: FastifyInstance | undefined;

  beforeEach(async () => {
    dir = await createTempDir('api-rest');
    app = undefined;
  });

  afterEach(async () => {
    await app?.close();
    await removeDir(dir);
  });

  async function levantar(
    ahora: string,
    extra: OpcionesExtra = {},
  ): Promise<{
    app: FastifyInstance;
    sistema: Sistema;
    clock: ManualClock;
  }> {
    const clock = new ManualClock(fecha(ahora));
    const creado = await crearAppDePrueba(dir, clock, extra);
    app = creado.app;
    return { app: creado.app, sistema: creado.sistema, clock };
  }

  async function ingresar(
    api: FastifyInstance,
    id: string,
    categoria: number,
    triage: string,
  ): Promise<void> {
    const llegada = await api.inject({
      method: 'POST',
      url: '/api/eventos',
      payload: { event_id: `LLE-${id}`, paciente_id: id, tipo: 'llegada', fecha_hora: triage },
    });
    const tri = await api.inject({
      method: 'POST',
      url: '/api/eventos',
      payload: {
        event_id: `TRI-${id}`,
        paciente_id: id,
        tipo: 'triage',
        fecha_hora: triage,
        categoria,
      },
    });
    expect([llegada.statusCode, tri.statusCode]).toEqual([201, 201]);
  }

  async function cola(api: FastifyInstance): Promise<z.infer<typeof FilaColaSchema>[]> {
    const res = await api.inject({ method: 'GET', url: '/api/cola' });
    expect(res.statusCode).toBe(200);
    return ColaSchema.parse(json(res)).cola;
  }

  it('CA1: lote de PAC-101..104 hasta las 11:05 → GET /api/cola en orden R3 exacto', async () => {
    const raw = await readFile(path.join(INPUT_DIR, 'ejemplos_aceptacion.json'), 'utf8');
    const { corte, cola_esperada: esperada } = CriteriosSchema.parse(
      JSON.parse(raw),
    ).criterios_1_y_2;
    const ids = new Set(esperada.map((p) => p.paciente_id));
    const eventos = (await eventosDelDataset()).filter((evento) => {
      const { paciente_id: pacienteId, fecha_hora: fechaHora } = EventoJsonlSchema.parse(evento);
      return ids.has(pacienteId) && fechaHora <= corte;
    });
    const { app: api } = await levantar(corte);

    const lote = await api.inject({
      method: 'POST',
      url: '/api/eventos/lote',
      payload: { eventos },
    });
    expect(lote.statusCode).toBe(200);
    expect(json(lote)).toMatchObject({ total: eventos.length, rechazos_validacion: 0 });

    expect(
      (await cola(api)).map(({ paciente_id, categoria, escalado, motivo_escalamiento }) => ({
        paciente_id,
        categoria_efectiva: Number(categoria.slice(1)),
        escalada: escalado,
        motivo: motivo_escalamiento,
      })),
    ).toEqual(esperada);
  });

  it('CA2: avanzar el reloj supera 2× el objetivo → una única promoción, auditada', async () => {
    const { app: api, sistema } = await levantar('2026-12-16T07:00');
    await ingresar(api, 'PAC-CA2', 4, '2026-12-16T07:00');
    const umbral = sistema.policy.reglas.factor_umbral * sistema.policy.tiempos.objetivo.C4;

    const primero = await api.inject({
      method: 'POST',
      url: '/api/simulacion/avanzar-tiempo',
      payload: { minutos: umbral + 1 },
    });
    expect(primero.statusCode).toBe(200);
    expect(json(primero)).toMatchObject({
      escalamientos: [{ paciente_id: 'PAC-CA2', categoria_efectiva: 'C3' }],
    });
    const segundo = await api.inject({
      method: 'POST',
      url: '/api/simulacion/avanzar-tiempo',
      payload: { hasta: '2026-12-16T20:00:00Z' },
    });
    expect(json(segundo)).toMatchObject({ escalamientos: [], ahora: '2026-12-16T20:00:00.000Z' });
    expect((await cola(api))[0]).toMatchObject({
      paciente_id: 'PAC-CA2',
      categoria: 'C3',
      escalado: true,
    });

    const historial = RegistrosSchema.parse(
      json(await api.inject({ method: 'GET', url: '/api/auditoria/pacientes/PAC-CA2' })),
    );
    expect(historial.registros.filter((r) => r.action === 'ESCALAMIENTO')).toHaveLength(1);
  });

  it('CA3: evento duplicado → 200 duplicado sin mutación y trazable por event_id', async () => {
    const { app: api } = await levantar('2026-12-16T07:00');
    await ingresar(api, 'PAC-CA3', 3, '2026-12-16T07:00');
    const antes = await cola(api);
    const evento = {
      event_id: 'TRI-PAC-CA3',
      paciente_id: 'PAC-CA3',
      tipo: 'triage',
      fecha_hora: '2026-12-16T07:00',
      categoria: 3,
    };
    const dup = await api.inject({ method: 'POST', url: '/api/eventos', payload: evento });
    expect(dup.statusCode).toBe(200);
    expect(json(dup)).toEqual({ estado: 'DUPLICADO', duplicado: true, event_id: 'TRI-PAC-CA3' });
    expect(await cola(api)).toEqual(antes);

    const traza = RegistrosSchema.parse(
      json(await api.inject({ method: 'GET', url: '/api/auditoria/eventos/TRI-PAC-CA3' })),
    );
    expect(traza.registros.map((r) => r.action)).toEqual(['EVENTO_ACEPTADO', 'EVENTO_DUPLICADO']);
  });

  it('CA4: alta sin triage → 422 con motivo y auditado como EVENTO_RECHAZADO', async () => {
    const { app: api } = await levantar('2026-12-16T07:00');
    await api.inject({
      method: 'POST',
      url: '/api/eventos',
      payload: {
        event_id: 'LLE-CA4',
        paciente_id: 'PAC-CA4',
        tipo: 'llegada',
        fecha_hora: '2026-12-16T07:00',
      },
    });
    const alta = await api.inject({
      method: 'POST',
      url: '/api/eventos',
      payload: {
        event_id: 'ALT-CA4',
        paciente_id: 'PAC-CA4',
        tipo: 'alta',
        fecha_hora: '2026-12-16T07:10',
      },
    });
    expect(alta.statusCode).toBe(422);
    expect(json(alta)).toMatchObject({
      estado: 'RECHAZADO',
      codigo: 'SIN_TRIAGE',
      event_id: 'ALT-CA4',
    });
    const traza = RegistrosSchema.parse(
      json(await api.inject({ method: 'GET', url: '/api/auditoria/eventos/ALT-CA4' })),
    );
    expect(traza.registros.map((r) => r.action)).toEqual(['EVENTO_RECHAZADO']);
  });

  describe('CA5 / CA6 + Defensa Build Day con el simulador de camas real', () => {
    let config: SistemaCamasConfig;
    let simulador: SimuladorCamas;
    let baseUrl: string;

    beforeEach(async () => {
      config = await loadSistemaCamasConfig({ inputDir: INPUT_DIR });
      simulador = crearSimuladorCamas({
        boxes: await loadBoxesConfig({ inputDir: INPUT_DIR }),
        config,
        seed: 1,
        fastMode: true,
        clock: new ManualClock(fecha('2026-12-16T10:00')),
      });
      await simulador.app.listen({ host: '127.0.0.1', port: 0 });
      const address = simulador.app.server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('El simulador no expone un puerto TCP');
      }
      baseUrl = `http://127.0.0.1:${String(address.port)}`;
    });

    afterEach(async () => {
      await simulador.close();
    });

    async function asignacionesRemotas(pacienteId: string): Promise<number> {
      const res = await fetch(`${baseUrl}/estado`);
      const estado = EstadoResponseSchema.parse(await res.json());
      return estado.asignaciones.filter((a) => a.paciente_id === pacienteId).length;
    }

    it('falla 2 veces y asigna al 3.º; luego caída → pendiente_de_box, R6 y reproceso', async () => {
      const { app: api } = await levantar('2026-12-16T10:00', {
        bedBaseUrl: baseUrl,
        bedTimeoutMs: config.conector.timeout_ms / config.simulador.factor_modo_rapido,
      });

      // CA5: dos 503 y éxito al tercer intento con la misma clave.
      await ingresar(api, 'PAC-1', 2, '2026-12-16T09:55');
      simulador.control.forzarSecuencia([N503, N503, OK]);
      const ca5 = await api.inject({ method: 'POST', url: '/api/boxes/solicitar/PAC-1' });
      expect(ca5.statusCode).toBe(200);
      expect(json(ca5)).toMatchObject({
        resultado: 'asignado',
        metricas: { intentos: 3, reintentos: 2, fallos_503: 2 },
      });
      expect(await asignacionesRemotas('PAC-1')).toBe(1);

      // CA6: sistema de camas caído → sigue pendiente_de_box con su prioridad R3.
      await ingresar(api, 'PAC-A', 2, '2026-12-16T09:55');
      await ingresar(api, 'PAC-B', 3, '2026-12-16T09:00');
      await ingresar(api, 'PAC-C', 4, '2026-12-16T08:30');
      const ordenAntes = (await cola(api)).map((f) => f.paciente_id);
      simulador.control.forzarCaida(true);
      const caida = await api.inject({ method: 'POST', url: '/api/boxes/solicitar/PAC-B' });
      expect(caida.statusCode).toBe(200);
      expect(json(caida)).toMatchObject({ resultado: 'contingencia', motivo: 'HTTP_503' });

      const colaCaida = await cola(api);
      expect(colaCaida.map((f) => f.paciente_id)).toEqual(ordenAntes);
      expect(colaCaida.find((f) => f.paciente_id === 'PAC-B')).toMatchObject({
        posicion: 2,
        estado: 'pendiente_de_box',
      });
      const boxes = await api.inject({ method: 'GET', url: '/api/boxes' });
      expect(json(boxes)).toMatchObject({ pendientes_de_box: { total: 1, pacientes: ['PAC-B'] } });

      const alertas = await api.inject({ method: 'GET', url: '/api/alertas?canal=R6' });
      const r6 = z
        .looseObject({ operativas_r6: z.array(z.looseObject({ tipo: z.string() })) })
        .parse(json(alertas));
      expect(r6.operativas_r6).toContainEqual(
        expect.objectContaining({ tipo: 'R6_CONTINGENCIA_CAMAS', paciente_id: 'PAC-B' }),
      );
      expect(json(alertas)).not.toHaveProperty('saturacion_r7');

      // Recuperación: reproceso con la clave original y sin duplicados.
      simulador.control.restablecer();
      simulador.control.forzarSecuencia([OK]);
      const reproceso = await api.inject({
        method: 'POST',
        url: '/api/boxes/reprocesar-pendientes',
      });
      expect(reproceso.statusCode).toBe(200);
      expect(json(reproceso)).toMatchObject({
        total: 1,
        resultados: [{ resultado: 'asignado', paciente_id: 'PAC-B' }],
      });
      expect(await asignacionesRemotas('PAC-B')).toBe(1);
      expect((await cola(api)).map((f) => f.paciente_id)).toEqual(['PAC-A', 'PAC-C']);
    });
  });

  it('Swagger/OpenAPI: /openapi.json con tags por actor y /docs responden 200', async () => {
    const { app: api } = await levantar('2026-12-16T07:00');
    const spec = await api.inject({ method: 'GET', url: '/openapi.json' });
    expect(spec.statusCode).toBe(200);
    const doc = z
      .looseObject({
        openapi: z.string(),
        tags: z.array(z.looseObject({ name: z.string() })),
        paths: z.record(z.string(), z.unknown()),
      })
      .parse(json(spec));
    expect(doc.openapi.startsWith('3.')).toBe(true);
    expect(doc.tags.map((t) => t.name)).toEqual(TAGS_OPENAPI.map((t) => t.name));
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/health',
        '/api/eventos/lote',
        '/api/auditoria/pacientes/{pacienteId}',
        '/api/simulacion/avanzar-tiempo',
      ]),
    );
    expect(spec.body).toContain('PAC-101');
    expect(spec.body).toContain('2026-12-16T07:00:00Z');

    let docs = await api.inject({ method: 'GET', url: '/docs' });
    const destino = docs.headers.location;
    if (docs.statusCode >= 300 && docs.statusCode < 400 && typeof destino === 'string') {
      docs = await api.inject({ method: 'GET', url: new URL(destino, 'http://x/docs/').pathname });
    }
    expect(docs.statusCode).toBe(200);
    expect(docs.body.toLowerCase()).toContain('swagger');
  });

  it('el lote acepta el input/eventos.jsonl completo (> 16 KiB, ≤ 256 KiB) sin 413', async () => {
    const { app: api } = await levantar('2026-12-16T12:00');
    const eventos = await eventosDelDataset();
    const payload = JSON.stringify({ eventos });
    expect(Buffer.byteLength(payload)).toBeGreaterThan(16 * 1024);
    expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(BODY_LIMIT_LOTE);

    const res = await api.inject({
      method: 'POST',
      url: '/api/eventos/lote',
      payload,
      headers: { 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toMatchObject({ total: eventos.length, rechazos_validacion: 0 });
  });
});
