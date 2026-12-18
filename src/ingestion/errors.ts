export type IngestionErrorCode = 'INGESTION_READ';

export abstract class IngestionError extends Error {
  abstract readonly code: IngestionErrorCode;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** No se pudo leer el archivo de eventos de entrada. */
export class IngestionReadError extends IngestionError {
  readonly code = 'INGESTION_READ';
}
