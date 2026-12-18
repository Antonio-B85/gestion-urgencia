export type StorageErrorCode = 'SNAPSHOT_CORRUPT' | 'STATE_VALIDATION';

export abstract class StorageError extends Error {
  abstract readonly code: StorageErrorCode;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Snapshot ilegible o fuera de esquema: se falla en lugar de arrancar vacío en silencio. */
export class SnapshotCorruptError extends StorageError {
  readonly code = 'SNAPSHOT_CORRUPT';
  readonly issues: readonly string[];

  constructor(message: string, issues: readonly string[] = [], options?: ErrorOptions) {
    super(message, options);
    this.issues = issues;
  }
}

/** Entidad que no cumple su esquema al intentar guardarla en el repositorio. */
export class StateValidationError extends StorageError {
  readonly code = 'STATE_VALIDATION';
  readonly issues: readonly string[];

  constructor(message: string, issues: readonly string[]) {
    super(message);
    this.issues = issues;
  }
}
