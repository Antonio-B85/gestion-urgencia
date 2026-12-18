import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { type Clock, hasErrorCode, resolveWithin } from '../domain/index.js';
import {
  type AuditLogger,
  buildAuditEntry,
  matchesQuery,
  parseAuditQuery,
} from './audit-logger.js';
import { AuditReadError } from './errors.js';
import {
  type AuditEntry,
  type AuditEntryInput,
  AuditEntrySchema,
  type AuditQuery,
} from './schema.js';

export const DEFAULT_AUDIT_FILE = 'audit.jsonl';

export interface FileAuditLoggerOptions {
  readonly dataDir: string;
  readonly clock: Clock;
  readonly fileName?: string;
}

/** Bitácora append-only en JSONL, confinada dentro de `data/`. */
export class FileAuditLogger implements AuditLogger {
  readonly filePath: string;
  readonly #clock: Clock;
  #pending: Promise<void> = Promise.resolve();

  constructor(options: FileAuditLoggerOptions) {
    this.filePath = resolveWithin(options.dataDir, options.fileName ?? DEFAULT_AUDIT_FILE);
    this.#clock = options.clock;
  }

  async append(input: AuditEntryInput): Promise<AuditEntry> {
    const entry = buildAuditEntry(input, this.#clock);
    const line = `${JSON.stringify(entry)}\n`;
    const write = this.#pending.then(() => this.#appendLine(line));
    this.#pending = write.catch(() => undefined);
    await write;
    return structuredClone(entry);
  }

  async query(filter: AuditQuery = {}): Promise<AuditEntry[]> {
    const criteria = parseAuditQuery(filter);
    await this.#pending;
    const entries = await this.#readAll();
    return entries.filter((entry) => matchesQuery(entry, criteria));
  }

  async #appendLine(line: string): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, line, { encoding: 'utf8', flag: 'a' });
  }

  async #readAll(): Promise<AuditEntry[]> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error: unknown) {
      if (hasErrorCode(error, 'ENOENT')) {
        return [];
      }
      throw error;
    }
    return raw
      .split(/\r?\n/)
      .map((line, index) => ({ line, lineNumber: index + 1 }))
      .filter(({ line }) => line.trim() !== '')
      .map(({ line, lineNumber }) => parseLine(line, lineNumber));
  }
}

function parseLine(line: string, lineNumber: number): AuditEntry {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch (error: unknown) {
    throw new AuditReadError(`JSON inválido en línea ${String(lineNumber)}`, lineNumber, {
      cause: error,
    });
  }
  const result = AuditEntrySchema.safeParse(json);
  if (!result.success) {
    throw new AuditReadError(`Registro inválido en línea ${String(lineNumber)}`, lineNumber, {
      cause: result.error,
    });
  }
  return result.data;
}
