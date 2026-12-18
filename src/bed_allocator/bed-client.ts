import { z } from 'zod';
import { formatZodIssues } from '../domain/index.js';
import { AsignarResponseSchema, ErrorResponseSchema } from '../bed_simulator/schemas.js';
import {
  BedClientConfigError,
  BedClientError,
  type BedClientErrorKind,
  esReintentable,
  METRICAS_INTENTO_VACIAS,
  type MetricasIntento,
} from './errors.js';

/** Subconjunto de `fetch` que usa el cliente (inyectable en pruebas). */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface BedClientOptions {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly reintentosMax: number;
  readonly fetchImpl?: FetchLike;
}

export interface AsignacionRemota {
  readonly box: string;
  readonly metricas: MetricasIntento;
}

/** Puerto del orquestador hacia el sistema de camas. */
export interface ClienteCamas {
  asignar(pacienteId: string, clave: string, signal?: AbortSignal): Promise<AsignacionRemota>;
}

const TiemposSchema = z.strictObject({
  timeoutMs: z.number().int().positive(),
  reintentosMax: z.number().int().nonnegative(),
});

interface Fallo {
  readonly kind: BedClientErrorKind;
  readonly mensaje: string;
  readonly status?: number;
  readonly codigo?: string;
  readonly cause?: unknown;
}

type ResultadoIntento =
  { readonly ok: true; readonly box: string } | { readonly ok: false; readonly fallo: Fallo };

/**
 * Cliente resiliente del sistema de camas (`R5`):
 * timeout por intento, hasta `reintentosMax` reintentos ante 503 / timeout / red,
 * siempre con la misma clave, sin redirecciones y validando la respuesta con Zod.
 */
export class BedClient implements ClienteCamas {
  readonly #url: string;
  readonly #timeoutMs: number;
  readonly #reintentosMax: number;
  readonly #fetch: FetchLike;

  constructor(options: BedClientOptions) {
    const tiempos = TiemposSchema.safeParse({
      timeoutMs: options.timeoutMs,
      reintentosMax: options.reintentosMax,
    });
    if (!tiempos.success) {
      throw new BedClientConfigError(
        'Tiempos del cliente de camas inválidos',
        formatZodIssues(tiempos.error),
      );
    }
    this.#url = urlAsignar(options.baseUrl);
    this.#timeoutMs = tiempos.data.timeoutMs;
    this.#reintentosMax = tiempos.data.reintentosMax;
    this.#fetch = options.fetchImpl ?? ((url, init) => fetch(url, init));
  }

  async asignar(
    pacienteId: string,
    clave: string,
    signal?: AbortSignal,
  ): Promise<AsignacionRemota> {
    const cuerpo = JSON.stringify({ paciente_id: pacienteId, clave });
    const metricas = { ...METRICAS_INTENTO_VACIAS };
    const maxIntentos = 1 + this.#reintentosMax;
    for (let intento = 1; ; intento += 1) {
      metricas.intentos += 1;
      metricas.reintentos = intento - 1;
      const resultado = await this.#intentar(cuerpo, pacienteId, signal);
      if (resultado.ok) {
        return { box: resultado.box, metricas: { ...metricas } };
      }
      const { fallo } = resultado;
      contarFallo(metricas, fallo.kind);
      if (!esReintentable(fallo.kind) || intento >= maxIntentos) {
        throw new BedClientError(
          `Sistema de camas: ${fallo.mensaje} (intento ${String(intento)} de ${String(maxIntentos)})`,
          {
            kind: fallo.kind,
            metricas: { ...metricas },
            ...(fallo.status === undefined ? {} : { status: fallo.status }),
            ...(fallo.codigo === undefined ? {} : { codigo: fallo.codigo }),
          },
          { cause: fallo.cause },
        );
      }
    }
  }

  async #intentar(
    cuerpo: string,
    pacienteId: string,
    signal?: AbortSignal,
  ): Promise<ResultadoIntento> {
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const combinada = signal === undefined ? timeout : AbortSignal.any([timeout, signal]);
    try {
      const response = await this.#fetch(this.#url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: cuerpo,
        redirect: 'error',
        signal: combinada,
      });
      return await interpretarRespuesta(response, pacienteId);
    } catch (error: unknown) {
      if (signal?.aborted === true) {
        return fallo('CANCELADO', 'solicitud cancelada', error);
      }
      if (timeout.aborted) {
        return fallo('TIMEOUT', `sin respuesta en ${String(this.#timeoutMs)} ms`, error);
      }
      return fallo('RED', 'error de red', error);
    }
  }
}

async function interpretarRespuesta(
  response: Response,
  pacienteId: string,
): Promise<ResultadoIntento> {
  if (response.ok) {
    const parsed = AsignarResponseSchema.safeParse(await leerJson(response));
    if (!parsed.success || parsed.data.paciente_id !== pacienteId) {
      return fallo('RESPUESTA_INVALIDA', 'respuesta con formato inválido');
    }
    return { ok: true, box: parsed.data.box };
  }
  const error = ErrorResponseSchema.safeParse(await leerJson(response));
  const codigo = error.success ? error.data.codigo : undefined;
  const detalle = { status: response.status, ...(codigo === undefined ? {} : { codigo }) };
  if (response.status === 503) {
    return { ok: false, fallo: { kind: 'HTTP_503', mensaje: 'HTTP 503', ...detalle } };
  }
  if (response.status >= 400 && response.status < 500) {
    const mensaje = `HTTP ${String(response.status)} ${codigo ?? ''}`.trim();
    return { ok: false, fallo: { kind: 'HTTP_4XX', mensaje, ...detalle } };
  }
  return {
    ok: false,
    fallo: { kind: 'HTTP_5XX', mensaje: `HTTP ${String(response.status)}`, ...detalle },
  };
}

/** Lee el cuerpo como JSON; un cuerpo vacío o inválido se trata como `undefined`. */
async function leerJson(response: Response): Promise<unknown> {
  const texto = await response.text();
  if (texto.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(texto);
  } catch {
    return undefined;
  }
}

function fallo(kind: BedClientErrorKind, mensaje: string, cause?: unknown): ResultadoIntento {
  return { ok: false, fallo: { kind, mensaje, ...(cause === undefined ? {} : { cause }) } };
}

function contarFallo(
  metricas: { timeouts: number; fallos_503: number; errores_red: number },
  kind: BedClientErrorKind,
): void {
  if (kind === 'TIMEOUT') {
    metricas.timeouts += 1;
  } else if (kind === 'HTTP_503') {
    metricas.fallos_503 += 1;
  } else if (kind === 'RED') {
    metricas.errores_red += 1;
  }
}

/** Anti-SSRF: solo `http:` / `https:`, sin credenciales, query ni fragmento. */
export function urlAsignar(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new BedClientConfigError('baseUrl del sistema de camas no es una URL válida');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BedClientConfigError(`Protocolo no permitido en baseUrl: ${url.protocol}`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new BedClientConfigError('baseUrl no puede incluir credenciales');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new BedClientConfigError('baseUrl no puede incluir query ni fragmento');
  }
  if (!url.pathname.endsWith('/')) {
    url.pathname = `${url.pathname}/`;
  }
  return new URL('asignar', url).toString();
}
