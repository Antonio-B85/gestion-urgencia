import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PathSecurityError, resolveWithin } from '../../../src/domain/index.js';

const BASE = path.resolve('sandbox', 'data');

describe('resolveWithin', () => {
  it('acepta rutas internas', () => {
    expect(resolveWithin(BASE, 'audit.jsonl')).toBe(path.join(BASE, 'audit.jsonl'));
    expect(resolveWithin(BASE, 'sub/x.json')).toBe(path.join(BASE, 'sub', 'x.json'));
  });

  it.each([
    '../secreto.json',
    '../data-evil/x.json',
    'sub/../../x.json',
    '..',
    '.',
    '',
    'x\0.json',
  ])('rechaza %j', (relativo) => {
    expect(() => resolveWithin(BASE, relativo)).toThrow(PathSecurityError);
  });

  it('rechaza rutas absolutas', () => {
    expect(() => resolveWithin(BASE, path.resolve('otro', 'x.json'))).toThrow(PathSecurityError);
  });
});
