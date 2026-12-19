import type { AuditEntry, AuditLogger } from '../audit/index.js';
import { R6_PREFIX } from '../bed_allocator/index.js';
import {
  CATEGORIAS,
  type Categoria,
  type Clock,
  formatZodIssues,
  type Paciente,
} from '../domain/index.js';
import type { IStateRepository } from '../storage/index.js';
import type { AlertasSaturacionConfig } from './config.js';
import { AlertingValidationError } from './errors.js';
import {
  contarPorCategoria,
  debeEmitir,
  eventIdSaturacion,
  formatearNotaSaturacion,
  pacienteDeEventoCamas,
  parsearNotaSaturacion,
} from './format.js';
import {
  type Alerta,
  type AlertaContingenciaCamas,
  type AlertaOperativa,
  type AlertaPendienteDeBox,
  type AlertaSaturacion,
  ConfigurarCategoriaSchema,
  type ConfiguracionResultado,
  DESTINATARIO_R7,
  type FuenteCola,
  type NotificadorJefeTurno,
} from './types.js';

const QUEUE = 'MAIN_QUEUE';

export interface AlertManagerOptions {
  readonly repo: IStateRepository;
  readonly audit: AuditLogger;
  readonly clock: Clock;
  readonly cola: FuenteCola;
  readonly config: AlertasSaturacionConfig;
  readonly operatorId: string;
  readonly notificador?: NotificadorJefeTurno;
}

/**
 * Gestión de alarmas: saturación `R7` hacia el Jefe de Turno (con límite de frecuencia
 * persistido en `IStateRepository`) y consulta interna de alertas operativas `R6`.
 */
export class AlertManager {
  readonly #repo: IStateRepository;
  readonly #audit: AuditLogger;
  readonly #clock: Clock;
  readonly #cola: FuenteCola;
  readonly #config: AlertasSaturacionConfig;
  readonly #operatorId: string;
  readonly #notificador: NotificadorJefeTurno | undefined;
  readonly #habilitadas: Set<Categoria>;
  #candado: Promise<unknown> = Promise.resolve();

  constructor(options: AlertManagerOptions) {
    this.#repo = options.repo;
    this.#audit = options.audit;
    this.#clock = options.clock;
    this.#cola = options.cola;
    this.#config = options.config;
    this.#operatorId = options.operatorId;
    this.#notificador = options.notificador;
    this.#habilitadas = new Set(options.config.categorias_habilitadas_por_defecto);
  }

  /** Evalúa `R7` sobre `MAIN_QUEUE`; serializado para no emitir dos veces la misma alerta. */
  evaluarSaturacion(): Promise<AlertaSaturacion[]> {
    const run = this.#candado.then(() => this.#evaluar());
    this.#candado = run.catch(() => undefined);
    return run;
  }

  getCategoriasHabilitadas(): Categoria[] {
    return CATEGORIAS.filter((categoria) => this.#habilitadas.has(categoria));
  }

  /** Habilita o deshabilita una categoría (`C1`–`C5`); al habilitar reevalúa de inmediato. */
  async configurarCategoria(raw: unknown): Promise<ConfiguracionResultado> {
    const result = ConfigurarCategoriaSchema.safeParse(raw);
    if (!result.success) {
      throw new AlertingValidationError(
        'Configuración de categoría inválida',
        formatZodIssues(result.error),
      );
    }
    const { categoria, habilitada } = result.data;
    if (habilitada) {
      this.#habilitadas.add(categoria);
    } else {
      this.#habilitadas.delete(categoria);
    }
    const alertas = habilitada ? await this.evaluarSaturacion() : [];
    return { habilitadas: this.getCategoriasHabilitadas(), alertas };
  }

  /** Historial `R7` (destinado al Jefe de Turno), reconstruido desde la bitácora. */
  async getAlertasSaturacion(): Promise<AlertaSaturacion[]> {
    const entries = await this.#audit.query({ action: 'ALERTA_SATURACION' });
    return entries.flatMap((entry) => {
      const alerta = toAlertaSaturacion(entry);
      return alerta === null ? [] : [alerta];
    });
  }

  /** Alertas operativas internas `R6`: contingencias de camas y pacientes `pendiente_de_box`. */
  async getAlertasOperativas(): Promise<AlertaOperativa[]> {
    const entries = await this.#audit.query({ action: 'BOX_FALLIDO', notes: R6_PREFIX });
    const contingencias = entries.flatMap((entry) => {
      const alerta = toContingencia(entry);
      return alerta === null ? [] : [alerta];
    });
    const pendientes = this.#repo.listPacientes('pendiente_de_box').map(toPendiente);
    return [...contingencias, ...pendientes];
  }

  /** Vista unificada de ambos canales ordenada por instante. */
  async getHistorial(): Promise<Alerta[]> {
    const [saturacion, operativas] = await Promise.all([
      this.getAlertasSaturacion(),
      this.getAlertasOperativas(),
    ]);
    return [...saturacion, ...operativas].sort((a, b) => instante(a).localeCompare(instante(b)));
  }

  async #evaluar(): Promise<AlertaSaturacion[]> {
    const now = this.#clock.now();
    const conteo = contarPorCategoria(this.#cola);
    const emitidas: AlertaSaturacion[] = [];
    for (const categoria of this.getCategoriasHabilitadas()) {
      const esperando = conteo.get(categoria) ?? 0;
      if (
        esperando >= this.#config.umbral_pacientes &&
        debeEmitir(this.#repo.getLastAlert(categoria), now, this.#config.ventana_supresion_minutos)
      ) {
        emitidas.push(await this.#emitir(categoria, esperando, now));
      }
    }
    if (emitidas.length > 0) {
      await this.#repo.persist();
    }
    return emitidas;
  }

  async #emitir(categoria: Categoria, esperando: number, now: Date): Promise<AlertaSaturacion> {
    const alerta: AlertaSaturacion = {
      canal: DESTINATARIO_R7,
      tipo: 'R7_SATURACION',
      event_id: eventIdSaturacion(categoria, now),
      categoria,
      pacientes_esperando: esperando,
      umbral: this.#config.umbral_pacientes,
      emitida_at: now.toISOString(),
    };
    this.#repo.setLastAlert(categoria, alerta.emitida_at);
    await this.#audit.append({
      operator_id: this.#operatorId,
      event_id: alerta.event_id,
      queue: QUEUE,
      action: 'ALERTA_SATURACION',
      details: { notes: formatearNotaSaturacion(alerta) },
    });
    await this.#notificador?.notificar(alerta);
    return alerta;
  }
}

function toAlertaSaturacion(entry: AuditEntry): AlertaSaturacion | null {
  const datos = parsearNotaSaturacion(entry.details.notes);
  if (datos === null) {
    return null;
  }
  return {
    canal: DESTINATARIO_R7,
    tipo: 'R7_SATURACION',
    event_id: entry.event_id,
    ...datos,
    emitida_at: entry.timestamp,
  };
}

function toContingencia(entry: AuditEntry): AlertaContingenciaCamas | null {
  const pacienteId = pacienteDeEventoCamas(entry.event_id);
  if (pacienteId === null) {
    return null;
  }
  return {
    canal: 'INTERNO',
    tipo: 'R6_CONTINGENCIA_CAMAS',
    event_id: entry.event_id,
    paciente_id: pacienteId,
    registrada_at: entry.timestamp,
    detalle: entry.details.notes ?? '',
  };
}

function toPendiente(paciente: Paciente): AlertaPendienteDeBox {
  return {
    canal: 'INTERNO',
    tipo: 'R6_PENDIENTE_DE_BOX',
    paciente_id: paciente.paciente_id,
    categoria_efectiva:
      paciente.escalamiento?.categoria_efectiva ?? paciente.categoria_triage ?? null,
    desde: paciente.ultimo_evento_at,
  };
}

function instante(alerta: Alerta): string {
  switch (alerta.tipo) {
    case 'R7_SATURACION':
      return alerta.emitida_at;
    case 'R6_CONTINGENCIA_CAMAS':
      return alerta.registrada_at;
    case 'R6_PENDIENTE_DE_BOX':
      return alerta.desde;
  }
}
