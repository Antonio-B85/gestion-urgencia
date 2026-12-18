import { z } from 'zod';
import { CategoriaSchema } from './categoria.js';

export const ESTADOS_PACIENTE = [
  'en_espera',
  'pendiente_de_box',
  'en_atencion',
  'de_alta',
] as const;
export const EstadoPacienteSchema = z.enum(ESTADOS_PACIENTE);
export type EstadoPaciente = z.infer<typeof EstadoPacienteSchema>;

export const TipoEgresoSchema = z.enum(['alta', 'hospitalizacion']);
export type TipoEgreso = z.infer<typeof TipoEgresoSchema>;

const IsoDateTimeSchema = z.iso.datetime();

/** Escalamiento automático de categoría (lógica en Fase 2). */
export const EscalamientoSchema = z.strictObject({
  categoria_efectiva: CategoriaSchema,
  at: IsoDateTimeSchema,
  motivo: z.string().min(1),
});
export type Escalamiento = z.infer<typeof EscalamientoSchema>;

/** Entidad paciente con invariantes coherentes con su estado. */
export const PacienteSchema = z
  .strictObject({
    paciente_id: z.string().min(1),
    estado: EstadoPacienteSchema,
    llegada_at: IsoDateTimeSchema,
    categoria_triage: CategoriaSchema.optional(),
    triage_at: IsoDateTimeSchema.optional(),
    atencion_at: IsoDateTimeSchema.optional(),
    egreso_at: IsoDateTimeSchema.optional(),
    box: z.string().min(1).optional(),
    tipo_egreso: TipoEgresoSchema.optional(),
    ultimo_evento_at: IsoDateTimeSchema,
    escalamiento: EscalamientoSchema.optional(),
  })
  .superRefine((paciente, ctx) => {
    const triado = paciente.categoria_triage !== undefined && paciente.triage_at !== undefined;
    const atendido = paciente.atencion_at !== undefined && paciente.box !== undefined;
    const egresado = paciente.egreso_at !== undefined && paciente.tipo_egreso !== undefined;

    const requiereTriage = paciente.estado !== 'en_espera';
    const requiereAtencion = paciente.estado === 'en_atencion' || paciente.estado === 'de_alta';
    const requiereEgreso = paciente.estado === 'de_alta';

    if (requiereTriage && !triado) {
      ctx.addIssue({ code: 'custom', message: `Estado '${paciente.estado}' exige triage previo` });
    }
    if (requiereAtencion && !atendido) {
      ctx.addIssue({ code: 'custom', message: `Estado '${paciente.estado}' exige atención y box` });
    }
    if (requiereEgreso !== egresado) {
      ctx.addIssue({ code: 'custom', message: 'Datos de egreso incoherentes con el estado' });
    }
  });
export type Paciente = z.infer<typeof PacienteSchema>;
