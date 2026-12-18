import path from 'node:path';
import { PathSecurityError } from '../errors.js';

/**
 * Resuelve `relativePath` dentro de `baseDir` y garantiza que el resultado
 * quede estrictamente confinado en ese directorio (protección contra path traversal).
 */
export function resolveWithin(baseDir: string, relativePath: string): string {
  if (relativePath.length === 0 || relativePath.includes('\0')) {
    throw new PathSecurityError('Ruta vacía o con caracteres inválidos.');
  }
  if (path.isAbsolute(relativePath)) {
    throw new PathSecurityError(`Ruta absoluta no permitida: ${relativePath}`);
  }

  const base = path.resolve(baseDir);
  const target = path.resolve(base, relativePath);
  const relative = path.relative(base, target);

  const escapes =
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative);
  if (escapes) {
    throw new PathSecurityError(`La ruta '${relativePath}' escapa de '${base}'.`);
  }
  return target;
}
