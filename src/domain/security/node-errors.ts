/** Indica si un error de Node.js tiene el código de sistema indicado (ej. `ENOENT`). */
export function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
