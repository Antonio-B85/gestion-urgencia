import type { Clock } from '../domain/index.js';
import {
  type AuditLogger,
  aplicarConsulta,
  buildAuditEntry,
  parseAuditQuery,
} from './audit-logger.js';
import type { AuditEntry, AuditEntryInput, AuditQuery, AuditReadResult } from './schema.js';

/** Bitácora en memoria para pruebas: misma semántica que la de archivo, sin disco. */
export class InMemoryAuditLogger implements AuditLogger {
  readonly #clock: Clock;
  readonly #entries: AuditEntry[] = [];

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  append(input: AuditEntryInput): Promise<AuditEntry> {
    return Promise.resolve().then(() => {
      const entry = buildAuditEntry(input, this.#clock);
      this.#entries.push(structuredClone(entry));
      return entry;
    });
  }

  query(filter: AuditQuery = {}): Promise<AuditEntry[]> {
    return Promise.resolve().then(() => {
      const criteria = parseAuditQuery(filter);
      return aplicarConsulta(this.#entries, criteria).map((entry) => structuredClone(entry));
    });
  }

  /** En memoria no hay líneas corruptas: siempre devuelve `lineas_corruptas: []`. */
  leerHistorial(): Promise<AuditReadResult> {
    return Promise.resolve().then(() => ({
      registros: this.#entries.map((entry) => structuredClone(entry)),
      lineas_corruptas: [],
    }));
  }
}
