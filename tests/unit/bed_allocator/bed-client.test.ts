import { describe, expect, it } from 'vitest';
import {
  BedClient,
  BedClientConfigError,
  BedClientError,
  type FetchLike,
} from '../../../src/bed_allocator/index.js';

interface Llamada {
  readonly url: string;
  readonly init: RequestInit;
}

type Paso = Response | 'colgar' | 'red';

/** `fetch` falso que responde según una secuencia y registra cada llamada. */
function fetchFalso(pasos: Paso[]): { fetchImpl: FetchLike; llamadas: Llamada[] } {
  const llamadas: Llamada[] = [];
  const fetchImpl: FetchLike = (url, init) => {
    llamadas.push({ url, init });
    const paso = pasos.shift();
    if (paso === undefined || paso === 'red') {
      return Promise.reject(new TypeError('fetch failed'));
    }
    if (paso === 'colgar') {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('abortado', 'AbortError'));
        });
      });
    }
    return Promise.resolve(paso);
  };
  return { fetchImpl, llamadas };
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (box = 'BOX-3', pacienteId = 'PAC-1'): Response =>
  json(200, { paciente_id: pacienteId, box });
const n503 = (): Response => json(503, { codigo: 'NO_DISPONIBLE', mensaje: 'x' });

function cliente(fetchImpl: FetchLike, timeoutMs = 3000): BedClient {
  return new BedClient({
    baseUrl: 'http://127.0.0.1:3001',
    timeoutMs,
    reintentosMax: 2,
    fetchImpl,
  });
}

function cuerpo(llamada: Llamada | undefined): unknown {
  return typeof llamada?.init.body === 'string' ? JSON.parse(llamada.init.body) : undefined;
}

async function capturar(promesa: Promise<unknown>): Promise<BedClientError> {
  try {
    await promesa;
  } catch (error: unknown) {
    if (error instanceof BedClientError) {
      return error;
    }
    throw error;
  }
  throw new Error('Se esperaba BedClientError');
}

describe('BedClient — seguridad de baseUrl', () => {
  it.each([
    'ftp://camas.local',
    'file:///etc/passwd',
    'http://usuario:clave@camas.local',
    'http://camas.local?x=1',
    'http://camas.local/#frag',
    'no es url',
  ])('rechaza %s', (baseUrl) => {
    expect(() => new BedClient({ baseUrl, timeoutMs: 3000, reintentosMax: 2 })).toThrow(
      BedClientConfigError,
    );
  });

  it('rechaza tiempos inválidos', () => {
    expect(
      () => new BedClient({ baseUrl: 'http://camas.local', timeoutMs: 0, reintentosMax: 2 }),
    ).toThrow(BedClientConfigError);
    expect(
      () => new BedClient({ baseUrl: 'http://camas.local', timeoutMs: 10, reintentosMax: -1 }),
    ).toThrow(BedClientConfigError);
  });

  it('conserva el prefijo de ruta y envía redirect: error', async () => {
    const { fetchImpl, llamadas } = fetchFalso([ok()]);
    const c = new BedClient({
      baseUrl: 'https://camas.local/api',
      timeoutMs: 100,
      reintentosMax: 0,
      fetchImpl,
    });
    await c.asignar('PAC-1', 'CAMA-PAC-1');
    expect(llamadas[0]?.url).toBe('https://camas.local/api/asignar');
    expect(llamadas[0]?.init.redirect).toBe('error');
    expect(llamadas[0]?.init.method).toBe('POST');
  });
});

describe('BedClient — resiliencia (R5 / CA5)', () => {
  it('503, 503 y éxito al tercer intento con la misma clave', async () => {
    const { fetchImpl, llamadas } = fetchFalso([n503(), n503(), ok()]);
    const resultado = await cliente(fetchImpl).asignar('PAC-1', 'CAMA-PAC-1');
    expect(resultado.box).toBe('BOX-3');
    expect(resultado.metricas).toEqual({
      intentos: 3,
      reintentos: 2,
      timeouts: 0,
      fallos_503: 2,
      errores_red: 0,
    });
    expect(llamadas.map(cuerpo)).toEqual(
      Array.from({ length: 3 }, () => ({ paciente_id: 'PAC-1', clave: 'CAMA-PAC-1' })),
    );
  });

  it('cuenta los timeouts y reintenta tras cada uno', async () => {
    const { fetchImpl } = fetchFalso(['colgar', 'colgar', ok()]);
    const resultado = await cliente(fetchImpl, 30).asignar('PAC-1', 'CAMA-PAC-1');
    expect(resultado.metricas).toMatchObject({ intentos: 3, reintentos: 2, timeouts: 2 });
  });

  it('error de red reintentable', async () => {
    const { fetchImpl } = fetchFalso(['red', ok()]);
    const resultado = await cliente(fetchImpl).asignar('PAC-1', 'CAMA-PAC-1');
    expect(resultado.metricas).toMatchObject({ intentos: 2, errores_red: 1 });
  });

  it('agota 3 intentos y lanza el error final con métricas', async () => {
    const { fetchImpl, llamadas } = fetchFalso(['colgar', n503(), 'red', ok()]);
    const error = await capturar(cliente(fetchImpl, 30).asignar('PAC-1', 'CAMA-PAC-1'));
    expect(llamadas).toHaveLength(3);
    expect(error.kind).toBe('RED');
    expect(error.retryable).toBe(true);
    expect(error.metricas).toEqual({
      intentos: 3,
      reintentos: 2,
      timeouts: 1,
      fallos_503: 1,
      errores_red: 1,
    });
  });

  it('nunca reintenta un 4xx', async () => {
    const { fetchImpl, llamadas } = fetchFalso([
      json(409, { codigo: 'SIN_BOX_LIBRE', mensaje: 'x' }),
      ok(),
    ]);
    const error = await capturar(cliente(fetchImpl).asignar('PAC-1', 'CAMA-PAC-1'));
    expect(llamadas).toHaveLength(1);
    expect(error).toMatchObject({ kind: 'HTTP_4XX', status: 409, codigo: 'SIN_BOX_LIBRE' });
    expect(error.retryable).toBe(false);
  });

  it('no reintenta otros 5xx', async () => {
    const { fetchImpl, llamadas } = fetchFalso([json(500, {}), ok()]);
    const error = await capturar(cliente(fetchImpl).asignar('PAC-1', 'CAMA-PAC-1'));
    expect(llamadas).toHaveLength(1);
    expect(error.kind).toBe('HTTP_5XX');
  });

  it.each([
    ['formato inválido', json(200, { box: 'BOX-3' })],
    ['claves extra', json(200, { paciente_id: 'PAC-1', box: 'BOX-3', extra: 1 })],
    ['otro paciente', ok('BOX-3', 'PAC-9')],
    ['cuerpo no JSON', new Response('hola', { status: 200 })],
  ])('rechaza la respuesta remota con %s', async (_caso, respuesta) => {
    const { fetchImpl } = fetchFalso([respuesta]);
    const error = await capturar(cliente(fetchImpl).asignar('PAC-1', 'CAMA-PAC-1'));
    expect(error.kind).toBe('RESPUESTA_INVALIDA');
  });

  it('una cancelación externa no se reintenta', async () => {
    const { fetchImpl, llamadas } = fetchFalso(['colgar', ok()]);
    const controller = new AbortController();
    const promesa = cliente(fetchImpl).asignar('PAC-1', 'CAMA-PAC-1', controller.signal);
    controller.abort();
    const error = await capturar(promesa);
    expect(error.kind).toBe('CANCELADO');
    expect(llamadas).toHaveLength(1);
  });
});
