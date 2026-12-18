/** Métricas de una solicitud al sistema de camas (todos sus intentos). */
export interface MetricasIntento {
  readonly intentos: number;
  readonly reintentos: number;
  readonly timeouts: number;
  readonly fallos_503: number;
  readonly errores_red: number;
}

export const METRICAS_INTENTO_VACIAS: MetricasIntento = {
  intentos: 0,
  reintentos: 0,
  timeouts: 0,
  fallos_503: 0,
  errores_red: 0,
};

export type BedClientErrorKind =
  'TIMEOUT' | 'HTTP_503' | 'RED' | 'HTTP_4XX' | 'HTTP_5XX' | 'RESPUESTA_INVALIDA' | 'CANCELADO';

/** Solo estos fallos se reintentan (`R5` / `CA5`); un 4xx nunca. */
const REINTENTABLES: ReadonlySet<BedClientErrorKind> = new Set(['TIMEOUT', 'HTTP_503', 'RED']);

export function esReintentable(kind: BedClientErrorKind): boolean {
  return REINTENTABLES.has(kind);
}

export interface BedClientErrorDetails {
  readonly kind: BedClientErrorKind;
  readonly metricas: MetricasIntento;
  readonly status?: number;
  readonly codigo?: string;
}

/** Fallo definitivo de una solicitud al sistema de camas (tras agotar o descartar reintentos). */
export class BedClientError extends Error {
  readonly code = 'BED_CLIENT';
  readonly kind: BedClientErrorKind;
  readonly status: number | undefined;
  readonly codigo: string | undefined;
  readonly metricas: MetricasIntento;

  constructor(message: string, details: BedClientErrorDetails, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BedClientError';
    this.kind = details.kind;
    this.status = details.status;
    this.codigo = details.codigo;
    this.metricas = details.metricas;
  }

  get retryable(): boolean {
    return esReintentable(this.kind);
  }
}

/** Configuración del cliente inválida (URL insegura, tiempos fuera de rango). */
export class BedClientConfigError extends Error {
  readonly code = 'BED_CLIENT_CONFIG';
  readonly issues: readonly string[];

  constructor(message: string, issues: readonly string[] = []) {
    super(message);
    this.name = 'BedClientConfigError';
    this.issues = issues;
  }
}
