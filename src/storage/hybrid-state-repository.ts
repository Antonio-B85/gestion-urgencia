import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type BoxState,
  BoxStateSchema,
  type Categoria,
  CategoriaSchema,
  type Clock,
  type EstadoPaciente,
  formatZodIssues,
  hasErrorCode,
  type Paciente,
  PacienteSchema,
  resolveWithin,
} from '../domain/index.js';
import { SnapshotCorruptError, StateValidationError } from './errors.js';
import {
  migrarSnapshot,
  PersistedSnapshotSchema,
  SNAPSHOT_VERSION,
  type StateSnapshot,
} from './snapshot-schema.js';
import type { IStateRepository, RestoreResult } from './state-repository.js';

export const DEFAULT_SNAPSHOT_FILE = 'state.snapshot.json';
const TMP_SUFFIX = '.tmp';

export interface HybridStateRepositoryOptions {
  readonly dataDir: string;
  readonly clock: Clock;
  readonly fileName?: string;
}

/** Estado en RAM (acceso O(1)) con snapshot atómico `.tmp` → `rename` en `data/`. */
export class HybridStateRepository implements IStateRepository {
  readonly filePath: string;
  readonly tmpPath: string;
  readonly #clock: Clock;
  readonly #pacientes = new Map<string, Paciente>();
  readonly #processed = new Set<string>();
  readonly #lastAlerts = new Map<Categoria, string>();
  readonly #boxes = new Map<string, BoxState>();
  #pending: Promise<void> = Promise.resolve();

  constructor(options: HybridStateRepositoryOptions) {
    const fileName = options.fileName ?? DEFAULT_SNAPSHOT_FILE;
    this.filePath = resolveWithin(options.dataDir, fileName);
    this.tmpPath = resolveWithin(options.dataDir, `${fileName}${TMP_SUFFIX}`);
    this.#clock = options.clock;
  }

  getPaciente(pacienteId: string): Paciente | undefined {
    const paciente = this.#pacientes.get(pacienteId);
    return paciente === undefined ? undefined : structuredClone(paciente);
  }

  savePaciente(paciente: Paciente): void {
    const result = PacienteSchema.safeParse(paciente);
    if (!result.success) {
      throw new StateValidationError('Paciente inválido', formatZodIssues(result.error));
    }
    this.#pacientes.set(result.data.paciente_id, structuredClone(result.data));
  }

  listPacientes(estado?: EstadoPaciente): Paciente[] {
    return [...this.#pacientes.values()]
      .filter((paciente) => estado === undefined || paciente.estado === estado)
      .map((paciente) => structuredClone(paciente));
  }

  isEventProcessed(eventId: string): boolean {
    return this.#processed.has(eventId);
  }

  markEventProcessed(eventId: string): void {
    this.#processed.add(eventId);
  }

  getBox(boxId: string): BoxState | undefined {
    const box = this.#boxes.get(boxId);
    return box === undefined ? undefined : structuredClone(box);
  }

  saveBox(box: BoxState): void {
    const result = BoxStateSchema.safeParse(box);
    if (!result.success) {
      throw new StateValidationError('Box inválido', formatZodIssues(result.error));
    }
    this.#boxes.set(result.data.box_id, structuredClone(result.data));
  }

  deleteBox(boxId: string): void {
    this.#boxes.delete(boxId);
  }

  listBoxes(): BoxState[] {
    return [...this.#boxes.values()].map((box) => structuredClone(box));
  }

  getLastAlert(categoria: Categoria): string | undefined {
    return this.#lastAlerts.get(categoria);
  }

  setLastAlert(categoria: Categoria, value: string): void {
    this.#lastAlerts.set(categoria, value);
  }

  toSnapshot(): StateSnapshot {
    const lastAlerts: StateSnapshot['last_alert_by_categoria'] = {};
    for (const [categoria, value] of this.#lastAlerts) {
      lastAlerts[categoria] = value;
    }
    return {
      version: SNAPSHOT_VERSION,
      saved_at: this.#clock.now().toISOString(),
      pacientes: this.listPacientes(),
      processed_event_ids: [...this.#processed],
      last_alert_by_categoria: lastAlerts,
      boxes: this.listBoxes(),
    };
  }

  async persist(): Promise<void> {
    const json = `${JSON.stringify(this.toSnapshot(), null, 2)}\n`;
    const write = this.#pending.then(() => this.#writeAtomic(json));
    this.#pending = write.catch(() => undefined);
    await write;
  }

  async restore(): Promise<RestoreResult> {
    await this.#pending;
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error: unknown) {
      if (hasErrorCode(error, 'ENOENT')) {
        this.#clear();
        return { source: 'empty' };
      }
      throw error;
    }
    this.#hydrate(parseSnapshot(raw, this.filePath));
    return { source: 'snapshot' };
  }

  async #writeAtomic(json: string): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(this.tmpPath, json, 'utf8');
    await rename(this.tmpPath, this.filePath);
  }

  #hydrate(snapshot: StateSnapshot): void {
    this.#clear();
    for (const paciente of snapshot.pacientes) {
      this.#pacientes.set(paciente.paciente_id, paciente);
    }
    for (const eventId of snapshot.processed_event_ids) {
      this.#processed.add(eventId);
    }
    for (const [categoria, value] of Object.entries(snapshot.last_alert_by_categoria)) {
      this.#setAlertFromSnapshot(categoria, value);
    }
    for (const box of snapshot.boxes) {
      this.#boxes.set(box.box_id, box);
    }
  }

  #setAlertFromSnapshot(key: string, value: string | undefined): void {
    const categoria = snapshotCategoria(key);
    if (categoria !== undefined && value !== undefined) {
      this.#lastAlerts.set(categoria, value);
    }
  }

  #clear(): void {
    this.#pacientes.clear();
    this.#processed.clear();
    this.#lastAlerts.clear();
    this.#boxes.clear();
  }
}

function snapshotCategoria(key: string): Categoria | undefined {
  const result = CategoriaSchema.safeParse(key);
  return result.success ? result.data : undefined;
}

function parseSnapshot(raw: string, source: string): StateSnapshot {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error: unknown) {
    throw new SnapshotCorruptError(`JSON inválido en ${source}`, [], { cause: error });
  }
  const result = PersistedSnapshotSchema.safeParse(json);
  if (!result.success) {
    throw new SnapshotCorruptError(`Snapshot inválido en ${source}`, formatZodIssues(result.error));
  }
  return migrarSnapshot(result.data);
}
