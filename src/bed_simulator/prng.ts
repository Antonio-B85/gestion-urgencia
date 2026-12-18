/** Generador pseudoaleatorio: cada llamada devuelve un número en `[0, 1)`. */
export type Prng = () => number;

const UINT32 = 0x1_0000_0000;

/** PRNG `mulberry32`: determinista para una misma semilla, sin dependencias externas. */
export function mulberry32(seed: number): Prng {
  if (!Number.isInteger(seed)) {
    throw new RangeError('La semilla del simulador debe ser un entero.');
  }
  let estado = seed >>> 0;
  return () => {
    estado = (estado + 0x6d2b79f5) >>> 0;
    let t = estado;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / UINT32;
  };
}

/** Entero uniforme en `[min, max]` (ambos incluidos). */
export function enteroEntre(prng: Prng, min: number, max: number): number {
  return min + Math.floor(prng() * (max - min + 1));
}
