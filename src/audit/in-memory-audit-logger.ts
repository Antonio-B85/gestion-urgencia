import type { Clock } from '../domain/index.js';
import {
  type AuditLogger,
  buildAuditEntry,
  matchesQuery,
  parseAuditQuery,
} from './audit-logger.js';
import type { AuditEntry, AuditEntryInput, AuditQuery } from './schema.js';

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
      return this.#entries
        .filter((entry) => matchesQuery(entry, criteria))
        .map((entry) => structuredClone(entry));
    });
  }
}
