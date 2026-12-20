import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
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

  describe('lote en JSONL crudo (text/plain, application/x-ndjson)', () => {
    const LLEGADA =
      '{"event_id":"L-1","paciente_id":"PAC-J1","tipo":"llegada","fecha_hora":"2026-12-16T07:00"}';
    const TRIAGE =
      '{"event_id":"T-1","paciente_id":"PAC-J1","tipo":"triage","fecha_hora":"2026-12-16T07:05","categoria":3}';

    function enviarJsonl(
      api: FastifyInstance,
      payload: string,
      tipo = 'text/plain',
    ): Promise<LightMyRequestResponse> {
      return api.inject({
        method: 'POST',
        url: '/api/eventos/lote',
        payload,
        headers: { 'content-type': tipo },
      });
    }

    it('ingiere el input/eventos.jsonl real pegado como text/plain, igual que la vía JSON', async () => {
      const crudo = await readFile(path.join(INPUT_DIR, 'eventos.jsonl'), 'utf8');
      const lineas = crudo.split(/\r?\n/).filter((l) => l.trim() !== '').length;
      expect(Buffer.byteLength(crudo)).toBeLessThanOrEqual(BODY_LIMIT_LOTE);

      const { app: api } = await levantar('2026-12-16T12:00');
      const res = await enviarJsonl(api, crudo);
      expect(res.statusCode).toBe(200);
      expect(json(res)).toMatchObject({ total: lineas, rechazos_validacion: 0 });

      const dirJson = await createTempDir('api-rest-json');
      try {
        const creado = await crearAppDePrueba(dirJson, new ManualClock(fecha('2026-12-16T12:00')));
        const viaJson = await creado.app.inject({
          method: 'POST',
          url: '/api/eventos/lote',
          payload: { eventos: await eventosDelDataset() },
        });
        expect(json(res)).toEqual(json(viaJson));
        await creado.app.close();
      } finally {
        await removeDir(dirJson);
      }
    });

    it('acepta application/x-ndjson con CRLF, BOM y líneas en blanco', async () => {
      const { app: api } = await levantar('2026-12-16T07:10');
      const res = await enviarJsonl(
        api,
        `\uFEFF${LLEGADA}\r\n\r\n   \r\n${TRIAGE}\r\n`,
        'application/x-ndjson',
      );
      expect(res.statusCode).toBe(200);
      expect(json(res)).toMatchObject({ total: 2, aceptados: 2, rechazos_validacion: 0 });
      expect((await cola(api)).map((f) => f.paciente_id)).toEqual(['PAC-J1']);
    });

    it('400 sanitizado ante una línea con JSON mal formado, sin ingerir nada', async () => {
      const { app: api } = await levantar('2026-12-16T07:10');
      const res = await enviarJsonl(api, `${LLEGADA}\n{"event_id": "SECRETO-1", \n${TRIAGE}`);
      expect(res.statusCode).toBe(400);
      expect(json(res)).toEqual({
        codigo: 'VALIDACION',
        mensaje: 'JSONL inválido',
        detalles: ['Línea 2: JSON mal formado'],
      });
      expect(res.body).not.toContain('SECRETO');
      expect(res.body).not.toContain('stack');
      expect(json(await api.inject({ method: 'GET', url: '/api/auditoria' }))).toMatchObject({
        total: 0,
      });
    });

    it('400 ante un cuerpo vacío o solo con espacios', async () => {
      const { app: api } = await levantar('2026-12-16T07:10');
      for (const payload of ['', '  \n \r\n ']) {
        const res = await enviarJsonl(api, payload);
        expect(res.statusCode, JSON.stringify(payload)).toBe(400);
        expect(json(res)).toMatchObject({ codigo: 'VALIDACION' });
      }
    });

    it('campos extra (z.strictObject) y alta sin triage (CA4): misma lógica que el lote JSON', async () => {
      const { app: api } = await levantar('2026-12-16T07:30');
      const extra =
        '{"event_id":"X-1","paciente_id":"PAC-J2","tipo":"llegada","fecha_hora":"2026-12-16T07:00","inyectado":true}';
      const llegada =
        '{"event_id":"L-3","paciente_id":"PAC-J3","tipo":"llegada","fecha_hora":"2026-12-16T07:00"}';
      const alta =
        '{"event_id":"A-3","paciente_id":"PAC-J3","tipo":"alta","fecha_hora":"2026-12-16T07:20"}';

      const res = await enviarJsonl(api, [extra, llegada, alta].join('\n'));
      expect(res.statusCode).toBe(200);
      expect(json(res)).toMatchObject({
        total: 3,
        aceptados: 1,
        rechazos_validacion: 1,
        rechazos_secuencia: 1,
        rechazados: [{ event_id: 'A-3', reason: 'SIN_TRIAGE' }],
        invalidos: [{ event_id: 'X-1' }],
      });
      for (const eventId of ['X-1', 'A-3']) {
        const traza = RegistrosSchema.parse(
          json(await api.inject({ method: 'GET', url: `/api/auditoria/eventos/${eventId}` })),
        );
        expect(
          traza.registros.map((r) => r.action),
          eventId,
        ).toEqual(['EVENTO_RECHAZADO']);
      }
    });

    it('el parser JSONL queda acotado al lote: POST /api/eventos no interpreta text/plain', async () => {
      const { app: api } = await levantar('2026-12-16T07:10');
      const res = await api.inject({
        method: 'POST',
        url: '/api/eventos',
        payload: LLEGADA,
        headers: { 'content-type': 'text/plain' },
      });
      // Parser text/plain nativo de Fastify: llega un string y Zod lo rechaza (sin ingesta).
      expect(res.statusCode).toBe(400);
      expect(json(res)).toMatchObject({ codigo: 'VALIDACION' });
      expect(json(await api.inject({ method: 'GET', url: '/api/auditoria' }))).toMatchObject({
        total: 0,
      });
      const ndjson = await api.inject({
        method: 'POST',
        url: '/api/eventos',
        payload: LLEGADA,
        headers: { 'content-type': 'application/x-ndjson' },
      });
      expect(ndjson.statusCode).toBe(415);
    });

    it('413 sanitizado si un JSONL text/plain supera los 256 KiB, sin ingerir nada', async () => {
      const { app: api } = await levantar('2026-12-16T07:10');
      const repeticiones = Math.ceil(BODY_LIMIT_LOTE / LLEGADA.length) + 1;
      const payload = Array.from({ length: repeticiones }, () => LLEGADA).join('\n');
      expect(Buffer.byteLength(payload)).toBeGreaterThan(BODY_LIMIT_LOTE);

      const res = await enviarJsonl(api, payload);
      expect(res.statusCode).toBe(413);
      expect(json(res)).toEqual({
        codigo: 'CUERPO_DEMASIADO_GRANDE',
        mensaje: 'El cuerpo supera el límite permitido',
      });
      expect(res.body).not.toContain('stack');
      expect(json(await api.inject({ method: 'GET', url: '/api/auditoria' }))).toMatchObject({
        total: 0,
      });
    });

    it('OpenAPI (/openapi.json y /docs/json) publica los tres Content-Type del lote', async () => {
      const { app: api } = await levantar('2026-12-16T07:00');
      const SpecLoteSchema = z.looseObject({
        paths: z.looseObject({
          '/api/eventos/lote': z.looseObject({
            post: z.looseObject({
              requestBody: z.looseObject({
                content: z.record(
                  z.string(),
                  z.looseObject({ schema: z.looseObject({ type: z.string().optional() }) }),
                ),
              }),
            }),
          }),
        }),
      });
      for (const url of ['/openapi.json', '/docs/json']) {
        const res = await api.inject({ method: 'GET', url });
        expect(res.statusCode, url).toBe(200);
        const content = SpecLoteSchema.parse(json(res)).paths['/api/eventos/lote'].post.requestBody
          .content;
        expect(Object.keys(content).sort(), url).toEqual([
          'application/json',
          'application/x-ndjson',
          'text/plain',
        ]);
        expect(content['text/plain']?.schema, url).toMatchObject({ type: 'string' });
        expect(content['application/x-ndjson']?.schema, url).toMatchObject({ type: 'string' });
        expect(content['application/json']?.schema, url).toMatchObject({ type: 'object' });
      }
    });
  });
});
