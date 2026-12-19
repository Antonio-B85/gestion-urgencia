/** Versión de solo lectura en profundidad de un tipo de datos planos. */
export type DeepReadonly<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

/** Congela en profundidad un valor plano (objetos y arreglos) y lo devuelve. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const hijo of Object.values(value)) {
      deepFreeze(hijo);
    }
    Object.freeze(value);
  }
  return value;
}
