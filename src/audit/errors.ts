export type AuditErrorCode = 'AUDIT_VALIDATION' | 'AUDIT_READ';

export abstract class AuditError extends Error {
  abstract readonly code: AuditErrorCode;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Entrada o filtro de auditoría que no cumple el esquema. Nada se escribe en disco. */
export class AuditValidationError extends AuditError {
  readonly code = 'AUDIT_VALIDATION';
  readonly issues: readonly string[];

  constructor(message: string, issues: readonly string[]) {
    super(message);
    this.issues = issues;
  }
}

/** Línea corrupta en la bitácora persistida. */
export class AuditReadError extends AuditError {
  readonly code = 'AUDIT_READ';
  readonly lineNumber: number;

  constructor(message: string, lineNumber: number, options?: ErrorOptions) {
    super(message, options);
    this.lineNumber = lineNumber;
  }
}
