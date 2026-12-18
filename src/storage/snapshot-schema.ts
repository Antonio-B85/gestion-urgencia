import { z } from 'zod';
import { type BoxState, BoxStateSchema, CategoriaSchema, PacienteSchema } from '../domain/index.js';

export const SNAPSHOT_VERSION = 2;

const camposComunes = {
  saved_at: z.iso.datetime(),
  pacientes: z.array(PacienteSchema),
  processed_event_ids: z.array(z.string().min(1)),
  last_alert_by_categoria: z.partialRecord(CategoriaSchema, z.string().min(1)),
};

type PacientesSnapshot = Pick<z.infer<z.ZodObject<typeof camposComunes>>, 'pacientes'>;

function validarPacientesUnicos(snapshot: PacientesSnapshot, ctx: z.RefinementCtx): void {
  const ids = snapshot.pacientes.map((paciente) => paciente.paciente_id);
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: 'custom', path: ['pacientes'], message: 'paciente_id duplicado' });
  }
}

/** Esquema vigente de `data/state.snapshot.json` (v2: incluye el estado de los boxes). */
export const StateSnapshotSchema = z
  .strictObject({
    version: z.literal(SNAPSHOT_VERSION),
    ...camposComunes,
    boxes: z.array(BoxStateSchema),
  })
  .superRefine((snapshot, ctx) => {
    validarPacientesUnicos(snapshot, ctx);
    validarBoxes(snapshot.boxes, snapshot.pacientes, ctx);
  });
export type StateSnapshot = z.infer<typeof StateSnapshotSchema>;

/** Snapshot de la Fase 2, sin boxes; se migra al hidratar. */
export const StateSnapshotV1Schema = z
  .strictObject({ version: z.literal(1), ...camposComunes })
  .superRefine(validarPacientesUnicos);
export type StateSnapshotV1 = z.infer<typeof StateSnapshotV1Schema>;

/** Cualquier versión de snapshot que el repositorio sabe leer. */
export const PersistedSnapshotSchema = z.union([StateSnapshotSchema, StateSnapshotV1Schema]);

/** v1 → v2: reconstruye la ocupación desde los pacientes `en_atencion` (gana el más reciente). */
export function migrarSnapshot(snapshot: StateSnapshot | StateSnapshotV1): StateSnapshot {
  if (snapshot.version === SNAPSHOT_VERSION) {
    return snapshot;
  }
  return { ...snapshot, version: SNAPSHOT_VERSION, boxes: ocupacionDesdePacientes(snapshot) };
}

function ocupacionDesdePacientes(snapshot: StateSnapshotV1): BoxState[] {
  const ocupacion = new Map<string, BoxState>();
  const enAtencion = snapshot.pacientes
    .filter((paciente) => paciente.estado === 'en_atencion')
    .sort((a, b) => Date.parse(a.atencion_at ?? '') - Date.parse(b.atencion_at ?? ''));
  for (const paciente of enAtencion) {
    if (paciente.box !== undefined && paciente.atencion_at !== undefined) {
      ocupacion.set(paciente.box, {
        box_id: paciente.box,
        estado: 'ocupado',
        paciente_id: paciente.paciente_id,
        ocupado_desde: paciente.atencion_at,
      });
    }
  }
  return [...ocupacion.values()];
}

/** Ids únicos, un box por paciente y cada ocupante `en_atencion` en ese mismo box. */
function validarBoxes(
  boxes: readonly BoxState[],
  pacientes: PacientesSnapshot['pacientes'],
  ctx: z.RefinementCtx,
): void {
  const ids = boxes.map((box) => box.box_id);
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: 'custom', path: ['boxes'], message: 'box_id duplicado' });
  }
  const porId = new Map(pacientes.map((paciente) => [paciente.paciente_id, paciente]));
  const ocupantes = new Set<string>();
  for (const box of boxes) {
    if (box.paciente_id === undefined) {
      continue;
    }
    const paciente = porId.get(box.paciente_id);
    if (paciente?.estado !== 'en_atencion' || paciente.box !== box.box_id) {
      ctx.addIssue({
        code: 'custom',
        path: ['boxes'],
        message: `${box.box_id} apunta a ${box.paciente_id}, que no está en atención en ese box`,
      });
    }
    if (ocupantes.has(box.paciente_id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['boxes'],
        message: `${box.paciente_id} ocupa más de un box`,
      });
    }
    ocupantes.add(box.paciente_id);
  }
}
