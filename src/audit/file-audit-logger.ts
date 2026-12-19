import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { type Clock, hasErrorCode, resolveWithin } from '../domain/index.js';
import {
  type AuditLogger,
  aplicarConsulta,
  buildAuditEntry,
  parseAuditQuery,
} from './audit-logger.js';
import { AuditReadError } from './errors.js';
import {
  type AuditEntry,
  type AuditEntryInput,
  AuditEntrySchema,
  type AuditQuery,
  type AuditReadResult,
  type LineaCorrupta,
} from './schema.js';

export const DEFAULT_AUDIT_FILE = 'audit.jsonl';

export interface FileAuditLoggerOptions {
  readonly dataDir: string;
  readonly clock: Clock;
  readonly fileName?: string;
}

/**
 * Bitácora append-only en JSONL, confinada dentro de `data/`.
 * No existe ninguna operación que edite, trunque o borre líneas previas.
 */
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

  /** Consulta estricta: una línea corrupta lanza `AuditReadError`. */
  async query(filter: AuditQuery = {}): Promise<AuditEntry[]> {
    const criteria = parseAuditQuery(filter);
    const lineas = await this.#leerLineas();
    return aplicarConsulta(lineas.map(parseLineOrThrow), criteria);
  }

  /** Lectura tolerante: omite las líneas corruptas y las informa con su número. */
  async leerHistorial(): Promise<AuditReadResult> {
    const registros: AuditEntry[] = [];
    const lineasCorruptas: LineaCorrupta[] = [];
    for (const linea of await this.#leerLineas()) {
      const parsed = parseLine(linea);
      if (parsed.ok) {
        registros.push(parsed.entry);
      } else {
        lineasCorruptas.push({ linea: linea.lineNumber, motivo: parsed.motivo });
      }
    }
    return { registros, lineas_corruptas: lineasCorruptas };
  }

  async #appendLine(line: string): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, line, { encoding: 'utf8', flag: 'a' });
  }

  /** Espera las escrituras en curso y devuelve las líneas no vacías con su número. */
  async #leerLineas(): Promise<LineaJsonl[]> {
    await this.#pending;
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
      .map((text, index) => ({ text, lineNumber: index + 1 }))
      .filter(({ text }) => text.trim() !== '');
  }
}

interface LineaJsonl {
  readonly text: string;
  readonly lineNumber: number;
}

type LineaParseada =
  | { readonly ok: true; readonly entry: AuditEntry }
  | { readonly ok: false; readonly motivo: string; readonly cause: unknown };

function parseLine({ text, lineNumber }: LineaJsonl): LineaParseada {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error: unknown) {
    return { ok: false, motivo: `JSON inválido en línea ${String(lineNumber)}`, cause: error };
  }
  const result = AuditEntrySchema.safeParse(json);
  if (!result.success) {
    return {
      ok: false,
      motivo: `Registro inválido en línea ${String(lineNumber)}`,
      cause: result.error,
    };
  }
  return { ok: true, entry: result.data };
}

function parseLineOrThrow(linea: LineaJsonl): AuditEntry {
  const parsed = parseLine(linea);
  if (!parsed.ok) {
    throw new AuditReadError(parsed.motivo, linea.lineNumber, { cause: parsed.cause });
  }
  return parsed.entry;
}
