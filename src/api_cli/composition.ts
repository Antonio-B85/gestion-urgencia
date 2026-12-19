import {
  AlertManager,
  loadAlertasSaturacionConfig,
  type NotificadorJefeTurno,
} from '../alerting/index.js';
import { AuditorService, DEFAULT_AUDIT_FILE, FileAuditLogger } from '../audit/index.js';
import { BedAllocator, BedClient, type ClienteCamas } from '../bed_allocator/index.js';
import { BoxManager } from '../box_manager/index.js';
import { type Clock, loadBoxesConfig, loadSistemaCamasConfig } from '../domain/index.js';
import { IngestionService } from '../ingestion/index.js';
import { loadQueuePolicy, QueueEngine, type QueuePolicy } from '../queue_engine/index.js';
import {
  archivarDatos,
  DEFAULT_SNAPSHOT_FILE,
  HybridStateRepository,
  type ResultadoArchivo,
} from '../storage/index.js';
import type { DepsApp } from './routes/tipos.js';

/** Dependencias de `buildApp` a partir del sistema compuesto. */
export function depsApp(sistema: Sistema, logger = false): DepsApp {
  return {
    ingestion: sistema.ingestion,
    queueEngine: sistema.queueEngine,
    boxManager: sistema.boxManager,
    bedAllocator: sistema.bedAllocator,
    alertManager: sistema.alertManager,
    auditorService: sistema.auditorService,
    repository: sistema.repo,
    clock: sistema.clock,
    policy: sistema.policy,
    opciones: { bedSimulatorUrl: sistema.bedSimulatorUrl, logger },
  };
}

export interface CrearSistemaOptions {
  readonly inputDir: string;
  readonly dataDir: string;
  readonly clock: Clock;
  /** Archiva snapshot y bitácora previos (`--clean` / `CLEAN_START=true`). */
  readonly clean?: boolean;
  /** URL del sistema de camas; por defecto `127.0.0.1:<simulador.puerto>`. */
  readonly bedBaseUrl?: string;
  /** Timeout por intento; por defecto `conector.timeout_ms` de `sistema_camas.json`. */
  readonly bedTimeoutMs?: number;
  /** Cliente de camas alternativo (pruebas). */
  readonly cliente?: ClienteCamas;
  readonly notificador?: NotificadorJefeTurno;
  readonly operatorId?: string;
}

/** Servicios ya conectados. Único lugar del proyecto que instancia las clases concretas. */
export interface Sistema {
  readonly clock: Clock;
  readonly policy: QueuePolicy;
  readonly repo: HybridStateRepository;
  readonly audit: FileAuditLogger;
  readonly queueEngine: QueueEngine;
  readonly boxManager: BoxManager;
  readonly alertManager: AlertManager;
  readonly ingestion: IngestionService;
  readonly bedAllocator: BedAllocator;
  readonly auditorService: AuditorService;
  readonly bedSimulatorUrl: string;
  readonly archivo: ResultadoArchivo | null;
}

const OPERADOR_POR_DEFECTO = 'api_cli';

/**
 * Composición pura: carga y valida `input/`, restaura `data/` (o lo archiva si `clean`) y
 * conecta los servicios en el mismo orden que las pruebas de integración de fases previas.
 */
export async function crearSistema(options: CrearSistemaOptions): Promise<Sistema> {
  const { inputDir, dataDir, clock } = options;
  const operatorId = options.operatorId ?? OPERADOR_POR_DEFECTO;
  const [policy, boxesConfig, camasConfig, alertasConfig] = await Promise.all([
    loadQueuePolicy({ inputDir }),
    loadBoxesConfig({ inputDir }),
    loadSistemaCamasConfig({ inputDir }),
    loadAlertasSaturacionConfig({ inputDir }),
  ]);

  const archivo =
    options.clean === true
      ? await archivarDatos({
          dataDir,
          clock,
          archivos: [DEFAULT_SNAPSHOT_FILE, DEFAULT_AUDIT_FILE],
        })
      : null;

  const repo = new HybridStateRepository({ dataDir, clock });
  await repo.restore();
  const audit = new FileAuditLogger({ dataDir, clock });

  const queueEngine = new QueueEngine({ repo, audit, clock, policy, operatorId });
  const boxManager = new BoxManager({
    repo,
    audit,
    clock,
    queue: queueEngine,
    config: boxesConfig,
    operatorId,
  });
  await boxManager.sincronizarInventario();
  const alertManager = new AlertManager({
    repo,
    audit,
    clock,
    cola: queueEngine,
    config: alertasConfig,
    operatorId,
    ...(options.notificador === undefined ? {} : { notificador: options.notificador }),
  });
  const ingestion = new IngestionService({
    repo,
    audit,
    operatorId,
    escalador: queueEngine,
    boxes: boxManager,
    saturacion: alertManager,
  });

  const bedSimulatorUrl =
    options.bedBaseUrl ?? `http://127.0.0.1:${String(camasConfig.simulador.puerto)}`;
  const cliente =
    options.cliente ??
    new BedClient({
      baseUrl: bedSimulatorUrl,
      timeoutMs: options.bedTimeoutMs ?? camasConfig.conector.timeout_ms,
      reintentosMax: camasConfig.conector.reintentos_max,
    });
  const bedAllocator = new BedAllocator({
    repo,
    audit,
    clock,
    cliente,
    boxes: boxManager,
    cola: queueEngine,
    operatorId,
  });

  return {
    clock,
    policy,
    repo,
    audit,
    queueEngine,
    boxManager,
    alertManager,
    ingestion,
    bedAllocator,
    auditorService: new AuditorService(audit),
    bedSimulatorUrl,
    archivo,
  };
}
