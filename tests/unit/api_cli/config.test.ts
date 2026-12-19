import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  arranqueLimpio,
  HttpValidationError,
  leerArgsCli,
  leerEnv,
  resolverDataDir,
} from '../../../src/api_cli/index.js';
import { PathSecurityError } from '../../../src/domain/index.js';

describe('configuración del servidor (EnvSchema)', () => {
  it('aplica valores por defecto: puerto 3000, SystemClock y sin clean', () => {
    const env = leerEnv({});
    expect(env).toMatchObject({
      PORT: 3000,
      HOST: '127.0.0.1',
      CLOCK_MODE: 'system',
      CLEAN_START: false,
      DATA_DIR: 'data',
    });
  });

  it('acepta puerto efímero 0, CLEAN_START=true y reloj manual con inicio', () => {
    const env = leerEnv({
      PORT: '0',
      CLEAN_START: 'true',
      CLOCK_MODE: 'manual',
      CLOCK_INICIO: '2026-12-16T07:00',
    });
    expect(env.PORT).toBe(0);
    expect(env.CLEAN_START).toBe(true);
    expect(env.CLOCK_INICIO?.toISOString()).toBe('2026-12-16T07:00:00.000Z');
  });

  it('rechaza CLOCK_MODE=manual sin CLOCK_INICIO, puertos y URLs inválidos', () => {
    expect(() => leerEnv({ CLOCK_MODE: 'manual' })).toThrow(HttpValidationError);
    expect(() => leerEnv({ PORT: '70000' })).toThrow(HttpValidationError);
    expect(() => leerEnv({ BED_SIMULATOR_URL: 'file:///etc/passwd' })).toThrow(HttpValidationError);
    expect(() => leerEnv({ CLEAN_START: 'si' })).toThrow(HttpValidationError);
  });

  it('--clean por argumento o CLEAN_START=true activan el arranque limpio', () => {
    expect(arranqueLimpio(['--clean'], leerEnv({}))).toBe(true);
    expect(arranqueLimpio([], leerEnv({ CLEAN_START: 'true' }))).toBe(true);
    expect(arranqueLimpio([], leerEnv({}))).toBe(false);
  });
});

describe('argumentos del CLI', () => {
  it('valores por defecto y --hasta en ISO con zona o en formato del dataset', () => {
    expect(leerArgsCli([])).toEqual({ input: 'input/eventos.jsonl', clean: false, json: false });
    const conZona = leerArgsCli(['--hasta', '2026-12-16T12:00:00Z', '--json', '--clean']);
    expect(conZona.hasta?.toISOString()).toBe('2026-12-16T12:00:00.000Z');
    expect(conZona).toMatchObject({ json: true, clean: true });
    expect(leerArgsCli(['--hasta', '2026-12-16T12:00']).hasta?.toISOString()).toBe(
      '2026-12-16T12:00:00.000Z',
    );
  });

  it('rechaza argumentos desconocidos, posicionales y fechas inválidas', () => {
    expect(() => leerArgsCli(['--borrar-todo'])).toThrow(HttpValidationError);
    expect(() => leerArgsCli(['extra'])).toThrow(HttpValidationError);
    expect(() => leerArgsCli(['--hasta', 'mañana'])).toThrow(HttpValidationError);
  });

  it('confina --data-dir dentro de su raíz', () => {
    const raiz = path.resolve('data');
    expect(resolverDataDir(raiz)).toBe(raiz);
    expect(resolverDataDir(raiz, 'demo')).toBe(path.join(raiz, 'demo'));
    expect(() => resolverDataDir(raiz, '../fuera')).toThrow(PathSecurityError);
    expect(() => resolverDataDir(raiz, path.resolve('/tmp'))).toThrow(PathSecurityError);
  });
});
