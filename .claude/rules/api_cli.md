---
paths:
  - "src/api_cli/**"
  - "tests/unit/api_cli/**"
---
# Reglas del Módulo de Interfaz (API REST + CLI)

1. **Cero lógica de negocio:** Los controladores HTTP y el CLI solo validan la frontera, delegan en los servicios (`IngestionService`, `QueueEngine`, `BoxManager`, `BedAllocator`, `AlertManager`, `AuditorService`) y mapean errores. Toda regla nueva va en su módulo:
   - Replay evento a evento: `reproducirEventos` en `src/ingestion/replay.ts`.
   - Vista de cola con exceso sobre el objetivo: `enriquecerCola` y `resumirCola` en `src/queue_engine/vista.ts`.
   - Avance de reloj: `avanzarTiempo` en `src/queue_engine/avance-tiempo.ts`.
   - Archivado de `data/`: `archivarDatos` en `src/storage/archivo.ts`.
2. **Composición única:** Solo `composition.ts` (`crearSistema`, `depsApp`) instancia clases concretas. `buildApp(deps)` recibe puertos (`Pick<…>`) y no abre sockets, así que se prueba con `fastify.inject()`.
3. **Perfil Auditor de solo lectura:** El plugin `rutasAuditoria` recibe **únicamente** `{ auditor: LectorAuditoria }`, que expone solo `consultar`, `getHistorialPaciente`, `getHistorialEvento` y `getMetricasAuditoria` de `AuditorService`. Nunca recibe `AuditLogger`, `FileAuditLogger` ni el repositorio. Bajo `/api/auditoria/*` solo se registra `GET`; `POST`, `PUT`, `PATCH` y `DELETE` responden 404.
4. **Validación en frontera:**
   - `body`, `querystring` y `params` se validan con `z.strictObject` mediante `parsear()`, antes de llamar a cualquier servicio.
   - El validador AJV de Fastify está desactivado (`setValidatorCompiler`). Los `schema` de ruta (`docRuta` + `z.toJSONSchema`) solo documentan OpenAPI y salen del mismo esquema Zod.
5. **Límites de cuerpo:** `bodyLimit` es de **16 KiB** por defecto y de **256 KiB** solo en `POST /api/eventos/lote`, para que quepa el `input/eventos.jsonl` completo. Si se supera, responde 413.
   - **Formatos de la API (lote):** `application/json` (`{ eventos: [...] }`) **y** JSONL crudo (`text/plain`, `application/x-ndjson`). `parsearLoteJsonl` (`src/api_cli/jsonl.ts`) lo convierte en `{ eventos }` y pasa por el mismo `LoteBodySchema`. El parser se registra solo en el sub-plugin del lote; una línea mal formada o un cuerpo sin eventos responde 400 con el número de línea, sin exponer su contenido.
6. **Errores sanitizados (`mapearError`):** Las respuestas tienen la forma `{ codigo, mensaje, detalles? }` y nunca llevan `stack`, `cause` ni rutas (`PathSecurityError` se informa como "Ruta no permitida").

   | Estado | Errores |
   |---|---|
   | 400 | `HttpValidationError`, `AuditValidationError`, `AlertingValidationError`, `DomainValidationError`, `PathSecurityError`, JSON mal formado |
   | 404 | Ruta o método no registrado |
   | 409 | `ClockModeError` |
   | 413 | Cuerpo demasiado grande |
   | 415 | Tipo de contenido no soportado |
   | 422 | `DomainTransitionError`, `BoxOperationError`, y los rechazos de ingesta o de camas |
   | 500 | Cualquier otro error, con `ERROR_INTERNO` (el detalle va solo al log) |
7. **Rutas confinadas:**
   - El CLI resuelve `--input` con `resolveWithin(projectRoot, …)` y `--data-dir` con `resolveWithin(dataRoot, …)`.
   - El servidor resuelve `DATA_DIR` dentro del proyecto.
   - Rutas absolutas o con `..` que salen de la raíz: código de salida 1 en el CLI, 400 en HTTP.
   - **Formato del CLI:** `procesar-lote` lee **exclusivamente `.jsonl`** (un evento por línea, vía `loadEventosJsonl`). No admite `.json` estándar (`[...]` o `{ eventos: [...] }`): cada línea se trataría como un evento inválido. El JSON estándar se envía por la API.
8. **Reloj:** Prohibido `new Date()` / `Date.now()`; la hora sale de `Clock`.
   - `CLOCK_MODE=manual` + `CLOCK_INICIO` crean un `ManualClock`.
   - `POST /api/simulacion/avanzar-tiempo` responde 409 con `SystemClock`.
   - El CLI siempre usa `ManualClock` y lo sitúa en la `fecha_hora` de cada evento.
9. **Arranque limpio (`--clean` / `CLEAN_START=true`):** Mueve `state.snapshot.json` y `audit.jsonl` a `data/archivo/<ISO>/` con `fs.rename`. **Nunca** trunca ni borra la bitácora (`.claude/rules/audit.md`).
10. **OpenAPI:**
    - `GET /openapi.json` y `GET /docs` (Swagger UI).
    - Tags por actor: `Salud`, `Triage`, `Operador / Jefe de Turno`, `Auditor (Solo Lectura)`, `Simulación`.
    - Los ejemplos usan datos reales del dataset (`PAC-101`, `C3`, `2026-12-16T07:00:00Z`).
11. **Sin `CLAUDE.md` en `src/`:** Las invariantes del módulo se documentan solo en este archivo.
