import { z } from 'zod';
import { type Categoria, CategoriaSchema } from '../domain/index.js';

export const DESTINATARIO_R7 = 'JEFE_DE_TURNO';

/** Alerta de saturación (`R7`): único tipo de alerta notificado al Jefe de Turno. */
export interface AlertaSaturacion {
  readonly canal: typeof DESTINATARIO_R7;
  readonly tipo: 'R7_SATURACION';
  readonly event_id: string;
  readonly categoria: Categoria;
  readonly pacientes_esperando: number;
  readonly umbral: number;
  readonly emitida_at: string;
}

/** Contingencia del sistema de camas tras agotar reintentos (`R6`), solo historial interno. */
export interface AlertaContingenciaCamas {
  readonly canal: 'INTERNO';
  readonly tipo: 'R6_CONTINGENCIA_CAMAS';
  readonly event_id: string;
  readonly paciente_id: string;
  readonly registrada_at: string;
  readonly detalle: string;
}

/** Paciente que sigue `pendiente_de_box` en `MAIN_QUEUE` (`R6`), solo historial interno. */
export interface AlertaPendienteDeBox {
  readonly canal: 'INTERNO';
  readonly tipo: 'R6_PENDIENTE_DE_BOX';
  readonly paciente_id: string;
  readonly categoria_efectiva: Categoria | null;
  readonly desde: string;
}

export type AlertaOperativa = AlertaContingenciaCamas | AlertaPendienteDeBox;
export type Alerta = AlertaSaturacion | AlertaOperativa;

/** Vista mínima de `MAIN_QUEUE` (la cumple `QueueEngine.getCola()`); categorías 1–5. */
export interface FuenteCola {
  getCola(): readonly { readonly categoria_efectiva: number }[];
}

/** Canal de salida hacia el Jefe de Turno; solo recibe alertas `R7`. */
export interface NotificadorJefeTurno {
  notificar(alerta: AlertaSaturacion): Promise<void>;
}

/** Entrada de configuración en caliente (`C1`–`C5`). */
export const ConfigurarCategoriaSchema = z.strictObject({
  categoria: CategoriaSchema,
  habilitada: z.boolean(),
});
export type ConfigurarCategoria = z.infer<typeof ConfigurarCategoriaSchema>;

export interface ConfiguracionResultado {
  readonly habilitadas: Categoria[];
  readonly alertas: AlertaSaturacion[];
}
