import { z } from 'zod';
import { AUDIT_QUERY_MAX_LIMIT, AUDIT_QUEUES, AuditActionSchema } from '../audit/index.js';
import { CategoriaSchema, EventoClinicoSchema } from '../domain/index.js';

/** Ejemplos reales del dataset (`input/eventos.jsonl`, 2026-12-16) para `/docs` y Postman. */
export const EJEMPLOS = {
  pacienteId: 'PAC-101',
  eventId: 'EV-0001',
  categoria: 'C3',
  fechaHora: '2026-12-16T07:00',
  instante: '2026-12-16T07:00:00Z',
  instanteFin: '2026-12-16T12:00:00Z',
} as const;

const IdentificadorSchema = z.string().min(1).max(128);
const InstanteIsoSchema = z.iso.datetime({ offset: true });

// --- Triage -------------------------------------------------------------------------------

/** Evento clínico individual: cada variante de `EventoClinicoSchema` es `z.strictObject`. */
export const EventoBodySchema = EventoClinicoSchema.meta({
  description: 'Evento clínico (llegada, triage, inicio_atencion, alta, hospitalizacion).',
  example: {
    event_id: 'EV-DEMO-1',
    paciente_id: EJEMPLOS.pacienteId,
    tipo: 'triage',
    fecha_hora: EJEMPLOS.fechaHora,
    categoria: 3,
  },
});

export const MAX_EVENTOS_LOTE = 5000;

/** Lote: los elementos se validan dentro de la ingesta para auditar los inválidos. */
export const LoteBodySchema = z
  .strictObject({
    eventos: z.array(z.unknown()).min(1).max(MAX_EVENTOS_LOTE),
  })
  .meta({
    description: 'Eventos en cualquier orden; admite repetidos e inválidos (se auditan).',
    example: {
      eventos: [
        {
          event_id: 'EV-DEMO-1',
          paciente_id: EJEMPLOS.pacienteId,
          tipo: 'llegada',
          fecha_hora: EJEMPLOS.fechaHora,
        },
        {
          event_id: 'EV-DEMO-2',
          paciente_id: EJEMPLOS.pacienteId,
          tipo: 'triage',
          fecha_hora: '2026-12-16T07:05',
          categoria: 3,
        },
      ],
    },
  });

// --- Jefe de Turno ------------------------------------------------------------------------

export const PacienteParamsSchema = z.strictObject({
  pacienteId: IdentificadorSchema.meta({ example: EJEMPLOS.pacienteId }),
});

export const ReprocesarBodySchema = z.strictObject({}).optional();

export const AlertasQuerySchema = z.strictObject({
  canal: z.enum(['R7', 'R6']).optional().meta({ example: 'R7' }),
});

export const ConfigurarCategoriaBodySchema = z
  .union([
    z.strictObject({
      categoria: CategoriaSchema,
      habilitada: z.boolean(),
    }),
    z.strictObject({
      categorias_habilitadas: z.array(CategoriaSchema).max(5),
    }),
  ])
  .meta({
    description:
      'Habilita/deshabilita una categoría o fija la lista completa de categorías habilitadas.',
    example: { categoria: EJEMPLOS.categoria, habilitada: true },
  });

// --- Auditor (solo lectura) ---------------------------------------------------------------

export const AuditoriaQuerySchema = z.strictObject({
  event_id: IdentificadorSchema.optional().meta({ example: EJEMPLOS.eventId }),
  action: AuditActionSchema.optional().meta({ example: 'ESCALAMIENTO' }),
  queue: z.enum(AUDIT_QUEUES).optional(),
  operator_id: IdentificadorSchema.optional(),
  notes: z.string().min(1).max(256).optional().meta({ example: EJEMPLOS.pacienteId }),
  texto: z.string().min(1).max(256).optional(),
  desde: InstanteIsoSchema.optional().meta({ example: EJEMPLOS.instante }),
  hasta: InstanteIsoSchema.optional().meta({ example: EJEMPLOS.instanteFin }),
  limit: z.coerce.number().int().min(1).max(AUDIT_QUERY_MAX_LIMIT).optional().meta({ example: 50 }),
  offset: z.coerce.number().int().nonnegative().optional(),
});

export const EventoParamsSchema = z.strictObject({
  eventId: IdentificadorSchema.meta({ example: EJEMPLOS.eventId }),
});

export const MetricasQuerySchema = z.strictObject({
  desde: InstanteIsoSchema.optional().meta({ example: EJEMPLOS.instante }),
  hasta: InstanteIsoSchema.optional().meta({ example: EJEMPLOS.instanteFin }),
});

// --- Simulación ---------------------------------------------------------------------------

export const MAX_MINUTOS_AVANCE = 7 * 24 * 60;

export const AvanzarTiempoBodySchema = z
  .union([
    z.strictObject({ minutos: z.int().min(1).max(MAX_MINUTOS_AVANCE) }),
    z.strictObject({ hasta: InstanteIsoSchema }),
  ])
  .meta({
    description: 'Avanza el ManualClock N minutos o hasta un instante ISO-8601 con zona.',
    example: { minutos: 30 },
  });

/** Cuerpo vacío: rutas sin parámetros de entrada (documentación). */
export const SinEntradaSchema = z.strictObject({});
