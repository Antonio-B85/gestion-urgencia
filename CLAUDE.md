# CLAUDE.md — Reglas Globales del Proyecto

## Resumen del Sistema
Backend en Node.js (`>=22.12`) + TypeScript para gestión de urgencias médicas ("Quién sigue y a quién se le pasó el tiempo").
Operación vía API REST (con Swagger/OpenAPI para Postman) y CLI, sin interfaz gráfica.

## Mapa de Módulos (Reglas específicas en `.claude/rules/*.md`)
- `src/domain/` — Entidades, reglas clínicas, máquina de estados, parámetros y reloj inyectable.
- `src/ingestion/` — Deduplicación, ordenamiento cronológico y validación de secuencia.
- `src/queue_engine/` — Cola `MAIN_QUEUE`, prioridad y escalamiento automático único.
- `src/box_manager/` — Inventario de boxes (`input/boxes.json`), despacho `R3`, asignación/liberación estricta y conflictos del replay.
- `src/bed_allocator/` — Cliente resiliente hacia camas (timeout, reintentos, idempotencia).
- `src/alerting/` — Alertas de saturación (`R7`) y registro operativo (`R6`).
- `src/audit/` — Bitácora inmutable *append-only* (`data/audit.jsonl`).
- `src/storage/` — Repositorio híbrido (memoria + `data/state.snapshot.json` atómico).
- `src/api_cli/` — Endpoints Fastify + Swagger UI + comandos CLI.
- `src/bed_simulator/` — Servicio independiente simulador de camas (`R5`).

## Estándares Obligatorios de Código y Seguridad
1. **TypeScript estricto:** `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`. Prohibido usar `any`, `@ts-ignore` o aserciones de tipo sin validar.
2. **Validación en fronteras:** Todo dato externo (`input/*`, HTTP body/query, respuestas de red) debe validarse con **Zod**.
3. **Determinismo:** Prohibido invocar `new Date()` directamente dentro de la lógica de negocio; usar siempre la abstracción `Clock`.
4. **Cero valores hardcodeados:** Leer configuraciones y tiempos objetivo desde `input/tiempos_objetivo.json`.
5. **Calidad y seguridad:** Funciones pequeñas y cohesivas, validación de rutas contra *path traversal* (`path.resolve`), manejo explícito de errores tipados y cero dependencias innecesarias (preferir módulos nativos `node:*`).
6. **Flujo de trabajo:** Ante cualquier especificación, generar primero el plan de implementación y esperar aprobación explícita antes de escribir o modificar código.

## Comandos de Verificación
- `npm run typecheck` — Validación de tipos TypeScript (`tsc --noEmit`).
- `npm run lint` — Análisis estático ESLint y regla de determinismo de reloj.
- `npm run format:check` — Verificación de formato Prettier.
- `npm run build` — Compilación de `src/` hacia `dist/`.
- `npm test` — Ejecución de pruebas unitarias e integración con Vitest.