# Especificación Fase 7: Módulo de Interfaz y Exposición (`src/api_cli`)

## Objetivo
Implementar el módulo `src/api_cli` correspondiente al **Bloque 4 (Usuarios & Interacción Bidireccional)** del diagrama de arquitectura y al entregable **API / CLI**, desacoplando los protocolos de transporte (HTTP/JSON vía Fastify + Swagger/OpenAPI y CLI por consola) de la lógica de negocio ya cerrada en `domain`, `ingestion`, `queue_engine`, `box_manager`, `bed_allocator`, `alerting`, `audit` y `storage`.

## Alcance de la Fase 7

### 1. Stack, Scripts y Composición Pura (`src/api_cli/`)
- **Dependencias existentes (cero paquetes nuevos):** Utilizar exclusivamente `fastify`, `@fastify/swagger`, `@fastify/swagger-ui`, `zod` y módulos nativos `node:*` ya presentes en `package.json`.
- **Scripts en `package.json`:**
  - `"dev": "tsx src/api_cli/main.ts"` y `"start": "node dist/api_cli/main.js"` (servidor HTTP principal, puerto `3000` por defecto, configurable vía `PORT`, compatible con puerto efímero `0` en pruebas).
  - `"cli": "tsx src/api_cli/cli.ts"` y `"procesar-lote": "tsx src/api_cli/cli.ts"` (ejecución por lote desde consola).
- **Fábrica desacoplada (`buildApp(deps)`):**
  - Construir la instancia Fastify recibiendo las dependencias inyectadas (`ingestion`, `queueEngine`, `boxManager`, `bedAllocator`, `alertManager`, `auditorService`, `repository`, `clock`, `opciones`) para ejecutar pruebas deterministas con `fastify.inject()` sin abrir sockets reales.
  - `main.ts` lee las configuraciones validadas desde `input/` (`tiempos_objetivo.json`, `boxes.json`, `sistema_camas.json`, `alertas_saturacion.json`), inicializa `HybridStateRepository` (`data/state.snapshot.json`) y `FileAuditLogger` (`data/audit.jsonl`), conecta el simulador de camas (`BED_SIMULATOR_URL`, por defecto desde `input/sistema_camas.json`) y arranca el servidor con apagado limpio (`SIGINT`/`SIGTERM`).

### 2. Seguridad y Calidad en Fronteras HTTP (`Fastify` + `Zod`)
- **Validación estricta en todas las entradas:** Validar `body`, `querystring` y `params` con esquemas `z.strictObject(...)` antes de invocar cualquier servicio. Rechazar propiedades desconocidas o tipos inválidos con `HTTP 400 Bad Request`.
- **Endurecimiento del servidor:**
  - Configurar `bodyLimit` acotado (`16 KiB` para comandos individuales y `64 KiB` para lotes de eventos).
  - Manejador centralizado de errores que mapee errores tipados del sistema a códigos HTTP semánticos sin filtrar *stack traces* ni rutas internas:
    - `400 Bad Request`: error de validación Zod / parámetros inválidos (`AuditValidationError`, `AlertingValidationError`, `DomainValidationError`).
    - `404 Not Found`: recurso o ruta inexistente.
    - `409 Conflict`: operación incompatible con el modo actual (ej. `avanzar-tiempo` cuando el servidor usa `SystemClock`).
    - `422 Unprocessable Entity`: regla clínica o secuencia inválida (`DomainTransitionError`, `BoxOperationError` / `CA4`).
    - `500 Internal Server Error`: error inesperado sanitizado.
- **Documentación OpenAPI / Swagger UI (para Postman y evaluación):**
  - Exponer `GET /openapi.json` (especificación OpenAPI 3.0 con esquemas de entrada/salida y ejemplos por actor) y `GET /docs` (Swagger UI).

### 3. Endpoints REST por Actor (Bloque 4)

#### 3.1. Salud y Vista Consolidada
- `GET /health` → `200 OK`: Estado del servicio, `timestamp` actual desde `clock.now().toISOString()`, `clock_mode` (`"manual"` | `"system"`) y URL configurada del sistema de camas.
- `GET /api/estado` → `200 OK`: Resumen operativo en tiempo real (conteo de pacientes en `MAIN_QUEUE` por categoría `C1`–`C5`, pacientes con tiempo excedido, pacientes `pendiente_de_box`, boxes libres/ocupados y total de alertas emitidas).

#### 3.2. Sistema de Triage (Ingesta de Eventos — `R1`, `CA3`, `CA4`)
- `POST /api/eventos` → `201 Created` | `200 OK` | `400` | `422`
  - **Entrada (`z.strictObject`):** Evento clínico compatible con `EventoClinicoSchema`.
  - **Comportamiento:** Delega en `IngestionService` (idempotencia `R1`/`CA3`, validación de secuencia `CA4`, actualización en `MAIN_QUEUE`, evaluación de escalamiento `CA2`, disparo de `alertManager.evaluarSaturacion()` por evento y persistencia atómica).
  - **Respuesta:**
    - `201 Created` si `estado === "ACEPTADO"`.
    - `200 OK` con indicador `duplicado: true` si `estado === "DUPLICADO"` (`CA3`).
    - `422 Unprocessable Entity` con motivo auditado si fue rechazado por secuencia (`CA4`).
- `POST /api/eventos/lote` → `200 OK` | `400`
  - **Entrada (`z.strictObject`):** `{ eventos: EventoClinico[] }` (admite eventos desordenados, repetidos e inválidos).
  - **Comportamiento:** Ejecuta `IngestionService.ingestarLote` (ordenamiento cronológico determinista, idempotencia, transiciones, evaluación de escalamientos y saturación `R7`).
  - **Respuesta:** Conteo consolidado (`total`, `aceptados`, `duplicados`, `rechazos_secuencia`, `rechazos_validacion`, `escalamientos`, `alertas_emitidas`).

#### 3.3. Jefe de Turno (Cola, Boxes, Contingencia y Alertas `R7`)
- `GET /api/cola` → `200 OK`
  - **Comportamiento:** Consulta `QueueEngine.refrescarCola()` (orden estricto `R3`: menor categoría primero, mayor tiempo de espera primero) y calcula espera/exceso usando exclusivamente `Clock` y `tiempos_objetivo.json`.
  - **Respuesta:** Lista ordenada con `posicion`, `paciente_id`, `categoria`, `estado`, `box_asignado`, `tiempo_espera_minutos`, `tiempo_objetivo_minutos`, `excedido` y `escalado`.
- `GET /api/boxes` → `200 OK`
  - **Respuesta:** Inventario de boxes (`box_id`, `estado`, `paciente_id`) desde `BoxManager` + conteo y listado de pacientes actualmente en `pendiente_de_box`.
- `POST /api/boxes/solicitar/:pacienteId` → `200 OK` | `400` | `422`
  - **Comportamiento:** Invoca `BedAllocator.solicitarBox(pacienteId)` (flujo resiliente `R5` con clave `CAMA-<pacienteId>`, 3 s timeout, hasta 2 reintentos y contingencia `R6`/`CA6` si el sistema de camas no responde).
- `POST /api/boxes/reprocesar-pendientes` → `200 OK`
  - **Comportamiento:** Invoca `BedAllocator.reprocesarPendientes()` (procesa `pendiente_de_box` en orden `R3` con su clave de idempotencia original y se detiene ante la primera contingencia).
- `GET /api/alertas` → `200 OK`
  - **Query opcional (`z.strictObject`):** `canal?: "R7" | "R6"`.
  - **Respuesta:** Categorías actualmente habilitadas para `R7`, alertas de saturación dirigidas al Jefe de Turno (`AlertManager.getAlertasSaturacion()`) y alertas operativas internas (`AlertManager.getAlertasOperativas()`, sin mezclar canales).
- `PATCH /api/alertas/config` → `200 OK` | `400`
  - **Entrada (`z.strictObject`):** `{ categoria: Categoria, habilitada: boolean }` (o `{ categorias_habilitadas: Categoria[] }`).
  - **Comportamiento:** Delega en `AlertManager.configurarCategoria(...)` (valida con Zod y reevalúa de inmediato si se habilita).

#### 3.4. Auditor / Supervisor (Estrictamente Solo Lectura — `AuditorService`)
> **Invariante de seguridad:** Este grupo de rutas recibe **únicamente** `AuditorService` (`ReadOnlyAuditLog`). No recibe `AuditLogger`, `FileAuditLogger` ni referencias mutables al repositorio. Ninguna ruta `/api/auditoria/*` registra métodos `POST`, `PUT`, `PATCH` ni `DELETE`.

- `GET /api/auditoria` → `200 OK` | `400`
  - **Query (`z.strictObject`):** `event_id?`, `action?`, `queue?`, `operator_id?`, `notes?`, `texto?`, `desde?`, `hasta?`, `limit?`, `offset?`.
  - **Comportamiento:** Delega en `auditorService.consultar(filtro)` y devuelve `{ total, registros, lineas_corruptas }`.
- `GET /api/auditoria/pacientes/:pacienteId` → `200 OK` | `400`
  - **Comportamiento:** Delega en `auditorService.getHistorialPaciente(pacienteId)` devolviendo la línea de tiempo inmutable completa del paciente (incluyendo conflictos `BOX_CONFLICTO` como entrante o desplazado).
- `GET /api/auditoria/eventos/:eventId` → `200 OK` | `400`
  - **Comportamiento:** Delega en `auditorService.getHistorialEvento(eventId)` (incluyendo intentos duplicados `CA3` y rechazos `CA4`).
- `GET /api/auditoria/metricas` → `200 OK` | `400`
  - **Query (`z.strictObject`):** `desde?`, `hasta?`.
  - **Comportamiento:** Delega en `auditorService.getMetricasAuditoria(ventana)` devolviendo conteos por acción/estado, escalamientos `CA2`, operaciones/contingencias `R6` de camas e ingesta.

#### 3.5. Control de Reloj para Demostración (`ManualClock`)
- `POST /api/simulacion/avanzar-tiempo` → `200 OK` | `400` | `409`
  - **Entrada (`z.strictObject`):** `{ minutos: number }` (entero `>= 1`) o `{ hasta: string }` (ISO-8601 con zona posterior a `clock.now()`).
  - **Comportamiento:** Si el reloj es `ManualClock`, avanza el tiempo, ejecuta `QueueEngine.refrescarCola()` (aplicando escalamientos `CA2` únicos), si hubo escalamientos dispara `AlertManager.evaluarSaturacion()` y persiste snapshot atómico. Si el reloj es `SystemClock`, responde `409 Conflict`.

---

### 4. CLI de Procesamiento por Lote (`src/api_cli/cli.ts`)
- **Ejecución:** `npm run procesar-lote -- [--input <ruta>] [--hasta <ISO-8601>] [--data-dir <ruta>] [--clean] [--json]`
- **Seguridad:** Validar `--input` y `--data-dir` con `resolveWithin` (`src/domain/safe-path.ts`) para bloquear *path traversal* fuera del proyecto / `data/`.
- **Flujo:**
  1. Lee y valida línea por línea el archivo `.jsonl` indicado (por defecto `input/eventos.jsonl`), filtrando opcionalmente hasta `--hasta` y registrando líneas inválidas en auditoría.
  2. Ejecuta el pipeline completo (`IngestionService`, `QueueEngine`, `BoxManager`, `AlertManager`, `FileAuditLogger`, `HybridStateRepository`).
  3. Emite un reporte estructurado en consola (o JSON puro si se pasa `--json`) con: eventos procesados/aceptados/duplicados/rechazados, cola final ordenada `R3`, escalamientos `CA2`, estado de boxes, alertas `R7` y métricas consolidadas de `AuditorService.getMetricasAuditoria()`.
  4. Retorna código de salida `0` en éxito y `1` ante argumentos inválidos, rutas inseguras o errores de archivo.

---

### 5. Gobernanza Modular
- Crear `.claude/rules/api_cli.md` con frontmatter `paths: ["src/api_cli/**", "tests/unit/api_cli/**"]` documentando:
  - Prohibición de lógica de negocio en controladores HTTP o CLI (solo validación Zod, llamada a servicios y mapeo de errores).
  - Inyección exclusiva de `AuditorService` (`ReadOnlyAuditLog`) en las rutas `/api/auditoria/*` (prohibido exponer `AuditLogger` o rutas de escritura).
  - Validación estricta con `z.strictObject`, `bodyLimit` acotado y sanitización de errores en Fastify.
  - Confinamiento de rutas CLI mediante `resolveWithin`.
  - Uso exclusivo de `Clock` (prohibido `new Date()` / `Date.now()`).
- **No modificar `CLAUDE.md` raíz** y **no crear archivos `CLAUDE.md` dentro de `src/`**.

---

## Criterios de Aceptación de Fase 7
1. **Calidad técnica y seguridad:** `npm run typecheck`, `npm run lint`, `npm run format:check` y `npm run build` pasan con `0` errores y `0` advertencias; cero archivos `CLAUDE.md` dentro de `src/`.
2. **Pruebas unitarias y de integración (`npm test`):**
   - **Validación HTTP y seguridad (`tests/unit/api_cli/`):** Rechazo `400` ante campos extra (`z.strictObject`), query params inválidos, `409` al avanzar tiempo con `SystemClock`, sanitización de errores `500` y verificación explícita de que `/api/auditoria/*` no acepta métodos de escritura (`POST`/`PATCH`/`DELETE`).
   - **Criterios de aceptación `CA1`–`CA6` vía API REST (`tests/integration/api-rest.test.ts` con `fastify.inject`):**
     - `CA1`: Ingesta de lote y ordenamiento exacto en `GET /api/cola`.
     - `CA2`: Avance de reloj vía `POST /api/simulacion/avanzar-tiempo` > tiempo objetivo, promoción de categoría única y registro en `GET /api/auditoria/pacientes/:id`.
     - `CA3`: Envío duplicado a `POST /api/eventos` sin mutación extra y trazabilidad en `GET /api/auditoria/eventos/:id`.
     - `CA4`: Envío de secuencia inválida (`alta` sin `triage`) rechazado con `422` y auditado.
     - `CA5` y `CA6` + **Defensa Build Day**: Simulador de camas real en puerto efímero fallando 2 veces y logrando éxito al 3.º intento (`CA5`), y luego caído completamente dejando pacientes en `pendiente_de_box` conservando prioridad `R3` en `GET /api/cola`, registrando contingencia `R6` en `GET /api/alertas` y recuperando sin duplicados al llamar `POST /api/boxes/reprocesar-pendientes`.
     - **Swagger/OpenAPI:** `GET /openapi.json` y `GET /docs` responden `200 OK`.
   - **Persistencia tras reinicio (`tests/integration/api-restart.test.ts`):** Cerrar una instancia de app y levantar otra sobre el mismo `data/` comprobando que `GET /api/cola`, `GET /api/boxes` y `GET /api/auditoria` mantienen el estado y la bitácora intactos.
   - **CLI (`tests/integration/cli-procesar-lote.test.ts`):** Ejecutar `cli.ts` sobre `input/eventos.jsonl` con `--hasta 2016-12-16T12:00:00Z` en directorio temporal comprobando coincidencia con `input/ejemplos_aceptacion.json`, y rechazar rutas fuera del proyecto (*path traversal*).
   - **No regresión:** Los `282` tests existentes pasan sin modificaciones.