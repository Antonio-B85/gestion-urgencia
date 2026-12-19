import { describe, expect, it } from 'vitest';
import { AlertingValidationError } from '../../../src/alerting/index.js';
import { ClockModeError, HttpValidationError, mapearError } from '../../../src/api_cli/index.js';
import { AuditValidationError } from '../../../src/audit/index.js';
import {
  BoxOperationError,
  DomainTransitionError,
  DomainValidationError,
  PathSecurityError,
} from '../../../src/domain/index.js';

describe('mapearError (errores tipados → HTTP)', () => {
  it('validaciones → 400 y modo de reloj → 409, cada uno con su código', () => {
    const casos: [Error, number, string][] = [
      [new HttpValidationError('Body inválido', ['x: requerido']), 400, 'VALIDACION'],
      [new AuditValidationError('Filtro inválido', ['limit']), 400, 'VALIDACION_AUDITORIA'],
      [new AlertingValidationError('Config inválida'), 400, 'VALIDACION_ALERTAS'],
      [new DomainValidationError('paciente_id inválido'), 400, 'VALIDACION_DOMINIO'],
      [new ClockModeError('SystemClock'), 409, 'MODO_RELOJ'],
    ];
    for (const [error, status, codigo] of casos) {
      const mapeado = mapearError(error);
      expect(mapeado.status, error.name).toBe(status);
      expect(mapeado.cuerpo.codigo, error.name).toBe(codigo);
    }
  });

  it('incluye los issues de validación como detalles', () => {
    expect(mapearError(new HttpValidationError('Body inválido', ['a: b'])).cuerpo).toEqual({
      codigo: 'VALIDACION',
      mensaje: 'Body inválido',
      detalles: ['a: b'],
    });
  });

  it('CA4: transición inválida y operación de box → 422 con su motivo', () => {
    const transicion = new DomainTransitionError({
      event_id: 'EV-1',
      paciente_id: 'PAC-1',
      estado_actual: null,
      tipo_evento: 'alta',
      reason: 'PACIENTE_INEXISTENTE',
    });
    expect(mapearError(transicion)).toMatchObject({
      status: 422,
      cuerpo: { codigo: 'PACIENTE_INEXISTENTE' },
    });
    const box = new BoxOperationError({ event_id: 'X', reason: 'BOX_OCUPADO', box_id: 'BOX-1' });
    expect(mapearError(box)).toMatchObject({ status: 422, cuerpo: { codigo: 'BOX_OCUPADO' } });
  });

  it('una ruta fuera del directorio permitido → 400 sin revelar la ruta base', () => {
    const mapeado = mapearError(new PathSecurityError("La ruta '../x' escapa de 'C:\\secreto'."));
    expect(mapeado.status).toBe(400);
    expect(JSON.stringify(mapeado.cuerpo)).not.toContain('secreto');
  });

  it('errores del parser de Fastify conservan su estado con mensaje genérico', () => {
    const tooLarge = Object.assign(new RangeError('Request body is too large'), {
      code: 'FST_ERR_CTP_BODY_TOO_LARGE',
      statusCode: 413,
    });
    expect(mapearError(tooLarge).status).toBe(413);
    const jsonRoto = Object.assign(new SyntaxError('Unexpected token } in JSON'), {
      statusCode: 400,
    });
    expect(mapearError(jsonRoto)).toMatchObject({
      status: 400,
      cuerpo: { codigo: 'JSON_INVALIDO' },
    });
  });

  it('500 sanitizado: sin stack, cause ni rutas internas', () => {
    const error = new Error('boom en C:\\ruta\\secreta\\archivo.ts', { cause: new Error('x') });
    const mapeado = mapearError(error);
    expect(mapeado).toEqual({
      status: 500,
      cuerpo: { codigo: 'ERROR_INTERNO', mensaje: 'Error interno del servidor' },
    });
    const texto = JSON.stringify(mapeado);
    expect(texto).not.toContain('secreta');
    expect(texto).not.toContain('stack');
  });
});
