import { AlertingValidationError } from '../alerting/index.js';
import { AuditValidationError } from '../audit/index.js';
import {
  BoxOperationError,
  DomainTransitionError,
  DomainValidationError,
  PathSecurityError,
} from '../domain/index.js';

/** Entrada HTTP o de CLI que no cumple su esquema Zod (frontera de `api_cli`). */
export class HttpValidationError extends Error {
  readonly issues: readonly string[];

  constructor(message: string, issues: readonly string[] = []) {
    super(message);
    this.name = 'HttpValidationError';
    this.issues = issues;
  }
}

/** Operación incompatible con el modo de reloj actual (p. ej. avanzar con `SystemClock`). */
export class ClockModeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClockModeError';
  }
}

export interface CuerpoError {
  readonly codigo: string;
  readonly mensaje: string;
  readonly detalles?: readonly string[];
}

export interface ErrorHttp {
  readonly status: number;
  readonly cuerpo: CuerpoError;
}

const ERROR_INTERNO: ErrorHttp = {
  status: 500,
  cuerpo: { codigo: 'ERROR_INTERNO', mensaje: 'Error interno del servidor' },
};

const JSON_INVALIDO: ErrorHttp = {
  status: 400,
  cuerpo: { codigo: 'JSON_INVALIDO', mensaje: 'El cuerpo no es JSON válido' },
};

/** Errores propios de Fastify que se exponen con su estado (mensaje genérico, sin rutas). */
const ERRORES_FASTIFY: Readonly<Record<string, ErrorHttp>> = {
  FST_ERR_CTP_BODY_TOO_LARGE: {
    status: 413,
    cuerpo: { codigo: 'CUERPO_DEMASIADO_GRANDE', mensaje: 'El cuerpo supera el límite permitido' },
  },
  FST_ERR_CTP_INVALID_MEDIA_TYPE: {
    status: 415,
    cuerpo: { codigo: 'TIPO_NO_SOPORTADO', mensaje: 'Content-Type no soportado' },
  },
  FST_ERR_CTP_EMPTY_JSON_BODY: {
    status: 400,
    cuerpo: { codigo: 'JSON_INVALIDO', mensaje: 'El cuerpo JSON está vacío' },
  },
  FST_ERR_CTP_INVALID_JSON_BODY: JSON_INVALIDO,
};

function validacion(codigo: string, mensaje: string, issues: readonly string[]): ErrorHttp {
  return {
    status: 400,
    cuerpo: issues.length > 0 ? { codigo, mensaje, detalles: [...issues] } : { codigo, mensaje },
  };
}

function codigoDe(error: unknown): string | undefined {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return undefined;
}

function statusDe(error: unknown): number | undefined {
  if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number') {
    return error.statusCode;
  }
  return undefined;
}

/** Errores del parser de Fastify (JSON mal formado, límites, media type). */
function mapearErrorFastify(error: unknown): ErrorHttp | null {
  const codigo = codigoDe(error);
  const conocido = codigo === undefined ? undefined : ERRORES_FASTIFY[codigo];
  if (conocido !== undefined) {
    return conocido;
  }
  const status = statusDe(error);
  if (error instanceof SyntaxError && status === 400) {
    return JSON_INVALIDO;
  }
  if (
    codigo?.startsWith('FST_') === true &&
    status !== undefined &&
    status >= 400 &&
    status < 500
  ) {
    return { status, cuerpo: { codigo: 'SOLICITUD_INVALIDA', mensaje: 'Solicitud inválida' } };
  }
  return null;
}

/**
 * Traduce errores tipados del sistema a HTTP semántico. Nunca incluye `stack`, `cause`
 * ni rutas del sistema de archivos: los mensajes expuestos son de dominio o genéricos.
 */
export function mapearError(error: unknown): ErrorHttp {
  if (error instanceof HttpValidationError) {
    return validacion('VALIDACION', error.message, error.issues);
  }
  if (error instanceof AuditValidationError) {
    return validacion('VALIDACION_AUDITORIA', error.message, error.issues);
  }
  if (error instanceof AlertingValidationError) {
    return validacion('VALIDACION_ALERTAS', error.message, error.issues);
  }
  if (error instanceof DomainValidationError) {
    return validacion('VALIDACION_DOMINIO', error.message, error.issues);
  }
  if (error instanceof PathSecurityError) {
    return validacion('RUTA_NO_PERMITIDA', 'Ruta no permitida', []);
  }
  if (error instanceof ClockModeError) {
    return { status: 409, cuerpo: { codigo: 'MODO_RELOJ', mensaje: error.message } };
  }
  if (error instanceof DomainTransitionError) {
    return { status: 422, cuerpo: { codigo: error.reason, mensaje: error.message } };
  }
  if (error instanceof BoxOperationError) {
    return { status: 422, cuerpo: { codigo: error.reason, mensaje: error.message } };
  }
  return mapearErrorFastify(error) ?? ERROR_INTERNO;
}
