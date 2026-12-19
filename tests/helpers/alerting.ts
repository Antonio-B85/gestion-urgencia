import {
  AlertManager,
  type AlertaSaturacion,
  type AlertasSaturacionConfig,
  loadAlertasSaturacionConfig,
  type NotificadorJefeTurno,
} from '../../src/alerting/index.js';
import { type AuditLogger, InMemoryAuditLogger } from '../../src/audit/index.js';
import { type Categoria, ManualClock, type Paciente } from '../../src/domain/index.js';
import { loadQueuePolicy, QueueEngine } from '../../src/queue_engine/index.js';
import { HybridStateRepository } from '../../src/storage/index.js';
import { fecha, pacienteTriado } from './pacientes.js';
import { INPUT_DIR } from './paths.js';

/** Notificador espía: registra lo que recibiría el Jefe de Turno. */
export class NotificadorEspia implements NotificadorJefeTurno {
  readonly recibidas: AlertaSaturacion[] = [];

  notificar(alerta: AlertaSaturacion): Promise<void> {
    this.recibidas.push(alerta);
    return Promise.resolve();
  }
}

export interface SistemaAlertas {
  readonly clock: ManualClock;
  readonly repo: HybridStateRepository;
  readonly audit: AuditLogger;
  readonly cola: QueueEngine;
  readonly alertas: AlertManager;
  readonly notificador: NotificadorEspia;
  readonly config: AlertasSaturacionConfig;
}

export interface CrearSistemaAlertasOptions {
  readonly dir: string;
  readonly ahora: string;
  readonly audit?: (clock: ManualClock) => AuditLogger;
}

export async function crearSistemaAlertas(
  options: CrearSistemaAlertasOptions,
): Promise<SistemaAlertas> {
  const clock = new ManualClock(fecha(options.ahora));
  const repo = new HybridStateRepository({ dataDir: options.dir, clock });
  await repo.restore();
  const audit = options.audit?.(clock) ?? new InMemoryAuditLogger(clock);
  const policy = await loadQueuePolicy({ inputDir: INPUT_DIR });
  const config = await loadAlertasSaturacionConfig({ inputDir: INPUT_DIR });
  const cola = new QueueEngine({ repo, audit, clock, policy, operatorId: 'test-alertas' });
  const notificador = new NotificadorEspia();
  const alertas = new AlertManager({
    repo,
    audit,
    clock,
    cola,
    config,
    operatorId: 'test-alertas',
    notificador,
  });
  return { clock, repo, audit, cola, alertas, notificador, config };
}

/** Agrega `cantidad` pacientes esperando en `categoria`, triados a partir de `desde` (HH:mm). */
export function agregarEsperando(
  repo: HybridStateRepository,
  prefijo: string,
  categoria: Categoria,
  cantidad: number,
  triageAt: string,
  estado: Paciente['estado'] & ('en_espera' | 'pendiente_de_box') = 'en_espera',
): void {
  for (let i = 1; i <= cantidad; i += 1) {
    repo.savePaciente(pacienteTriado(`${prefijo}-${String(i)}`, categoria, triageAt, estado));
  }
}
