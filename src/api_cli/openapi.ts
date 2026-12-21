import { z } from 'zod';

/** Tags por actor (Bloque 4). */
export const TAGS = {
  salud: 'Salud',
  triage: 'Triage',
  jefeTurno: 'Operador / Jefe de Turno',
  auditor: 'Auditor (Solo Lectura)',
  simulacion: 'Simulación',
} as const;

export type Tag = (typeof TAGS)[keyof typeof TAGS];

export const TAGS_OPENAPI: { name: Tag; description: string }[] = [
  { name: TAGS.salud, description: 'Estado del servicio y vista consolidada.' },
  { name: TAGS.triage, description: 'Ingesta de eventos clínicos (R1, CA3, CA4).' },
  { name: TAGS.jefeTurno, description: 'Cola R3, boxes (R5/R6) y alertas de saturación R7.' },
  {
    name: TAGS.auditor,
    description: 'Bitácora inmutable: solo métodos GET sobre AuditorService.',
  },
  { name: TAGS.simulacion, description: 'Control del ManualClock para demostraciones.' },
];

type JsonSchema = Record<string, unknown>;

/** JSON Schema OpenAPI 3.0 generado desde el mismo esquema Zod que valida la frontera. */
export function jsonSchema(schema: z.ZodType): JsonSchema {
  const { $schema: _omitido, ...resto } = z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: 'output',
    unrepresentable: 'any',
  });
  return resto;
}

export interface DocRuta {
  readonly tag: Tag;
  readonly summary: string;
  readonly description?: string;
  readonly body?: z.ZodType;
  /** Content-Type de texto adicionales (JSONL crudo) con su ejemplo para Swagger UI. */
  readonly bodyJsonl?: { readonly tipos: readonly string[]; readonly ejemplo: string };
  readonly querystring?: z.ZodType;
  readonly params?: z.ZodType;
  /** Códigos de respuesta documentados → descripción. */
  readonly respuestas: Readonly<Record<number, string>>;
}

/** Cuerpo JSON y, si se declara, una entrada `content` por cada Content-Type de texto. */
function cuerpo(body: z.ZodType, jsonl: DocRuta['bodyJsonl']): JsonSchema {
  const schema = jsonSchema(body);
  if (jsonl === undefined) {
    return schema;
  }
  const content: Record<string, JsonSchema> = { 'application/json': { schema } };
  for (const tipo of jsonl.tipos) {
    content[tipo] = { schema: { type: 'string', example: jsonl.ejemplo } };
  }
  return { content };
}

/**
 * `schema` de ruta Fastify, **solo para documentación**: la validación real la hace Zod
 * en el handler (`parsear`), porque el validador AJV está desactivado en `buildApp`.
 */
export function docRuta(doc: DocRuta): JsonSchema {
  const response: Record<string, JsonSchema> = {};
  for (const [codigo, descripcion] of Object.entries(doc.respuestas)) {
    response[codigo] = { description: descripcion, type: 'object', additionalProperties: true };
  }
  return {
    tags: [doc.tag],
    summary: doc.summary,
    ...(doc.description === undefined ? {} : { description: doc.description }),
    ...(doc.body === undefined ? {} : { body: cuerpo(doc.body, doc.bodyJsonl) }),
    ...(doc.querystring === undefined ? {} : { querystring: jsonSchema(doc.querystring) }),
    ...(doc.params === undefined ? {} : { params: jsonSchema(doc.params) }),
    response,
  };
}
