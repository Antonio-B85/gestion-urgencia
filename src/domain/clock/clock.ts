/** Abstracción del reloj: toda la lógica de negocio obtiene la hora por aquí. */
export interface Clock {
  now(): Date;
}
