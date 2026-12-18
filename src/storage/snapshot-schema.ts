import { z } from 'zod';
import { CategoriaSchema, PacienteSchema } from '../domain/index.js';

export const SNAPSHOT_VERSION = 1;

/** Esquema de `data/state.snapshot.json`. */
export const StateSnapshotSchema = z
  .strictObject({
    version: z.literal(SNAPSHOT_VERSION),
    saved_at: z.iso.datetime(),
    pacientes: z.array(PacienteSchema),
    processed_event_ids: z.array(z.string().min(1)),
    last_alert_by_categoria: z.partialRecord(CategoriaSchema, z.string().min(1)),
  })
  .superRefine((snapshot, ctx) => {
    const ids = snapshot.pacientes.map((paciente) => paciente.paciente_id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', path: ['pacientes'], message: 'paciente_id duplicado' });
    }
  });
export type StateSnapshot = z.infer<typeof StateSnapshotSchema>;
