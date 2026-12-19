import type { AlertManager } from '../../alerting/index.js';
import type { AuditorService } from '../../audit/index.js';
import type { BedAllocator } from '../../bed_allocator/index.js';
import type { BoxManager } from '../../box_manager/index.js';
import type { Clock } from '../../domain/index.js';
import type { IngestionService } from '../../ingestion/index.js';
import type { QueueEngine, QueuePolicy } from '../../queue_engine/index.js';
import type { IStateRepository } from '../../storage/index.js';

/** Puertos que consumen las rutas: subconjuntos de solo los métodos necesarios. */
export type PuertoIngesta = Pick<IngestionService, 'ingestarEvento' | 'ingestarLote'>;
export type PuertoCola = Pick<QueueEngine, 'getCola' | 'refrescarCola' | 'evaluarEscalamientos'>;
export type PuertoBoxes = Pick<BoxManager, 'listarBoxes'>;
export type PuertoCamas = Pick<BedAllocator, 'solicitarBox' | 'reprocesarPendientes'>;
export type PuertoAlertas = Pick<
  AlertManager,
  | 'getCategoriasHabilitadas'
  | 'configurarCategoria'
  | 'getAlertasSaturacion'
  | 'getAlertasOperativas'
  | 'evaluarSaturacion'
>;
export type PuertoRepositorio = Pick<IStateRepository, 'persist'>;

/**
 * Perfil Auditor: **solo** las consultas de `AuditorService` (`ReadOnlyAuditLog` detrás).
 * No incluye `append`, el logger ni el repositorio.
 */
export type LectorAuditoria = Pick<
  AuditorService,
  'consultar' | 'getHistorialPaciente' | 'getHistorialEvento' | 'getMetricasAuditoria'
>;

export interface DepsApp {
  readonly ingestion: PuertoIngesta;
  readonly queueEngine: PuertoCola;
  readonly boxManager: PuertoBoxes;
  readonly bedAllocator: PuertoCamas;
  readonly alertManager: PuertoAlertas;
  readonly auditorService: LectorAuditoria;
  readonly repository: PuertoRepositorio;
  readonly clock: Clock;
  readonly policy: QueuePolicy;
  readonly opciones: {
    readonly bedSimulatorUrl: string;
    readonly logger?: boolean;
  };
}
