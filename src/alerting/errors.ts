/** Entrada inválida para la configuración en caliente de alertas (`R7`). */
export class AlertingValidationError extends Error {
  readonly code = 'ALERTING_VALIDATION';
  readonly issues: readonly string[];

  constructor(message: string, issues: readonly string[] = []) {
    super(message);
    this.name = 'AlertingValidationError';
    this.issues = issues;
  }
}
