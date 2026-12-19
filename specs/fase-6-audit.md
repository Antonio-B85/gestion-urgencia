# Especificación Fase 6: Módulo de Auditoría Inmutable (`src/audit`)

## Objetivo
Consolidar y completar el módulo `src/audit` como bitácora centralizada, inmutable y *append-only* (`data/audit.jsonl`) que garantiza la trazabilidad histórica completa de todos los cambios de estado y eventos del sistema, proveyendo un contrato segregado de solo lectura para el perfil **Auditor (Supervisor)** y métricas operativas derivadas de la bitácora (reintentos fallidos, tiempos excedidos y escalamientos).

## Alcance de la Fase 6

### 1. Auditoría del Estado Actual e Invariantes de Inmutabilidad (`src/audit/`)
- **Inspección previa y retrocompatibilidad:**
  - Revisar los archivos existentes en `src/audit/` (`schema.ts`, `file-audit-logger.ts`, `in-memory-audit-logger.ts`, `index.ts`) para conservar total compatibilidad con todos los módulos consumidores (`ingestion`, `queue_engine`, `box_manager`, `bed_allocator`, `alerting`) y los `248` tests actuales.
- **Inmutabilidad estricta (*Append-Only*) y validación:**
  - Garantizar que `FileAuditLogger` opere exclusivamente en modo *append-only* (`fs.appendFile` sobre `data/audit.jsonl`, confinado dentro de `data/` mediante `resolveWithin`), sin métodos ni operaciones que permitan editar, sobrescribir o eliminar registros históricos.
  - Validar con Zod cada registro tanto al escribir como al leer desde disco, manejando de forma segura archivo inexistente, vacío o líneas corruptas sin romper la consulta del historial.
  - Mantener el contrato único del registro de auditoría:
    `{ timestamp, operator_id, event_id, queue, action, details }`
    con `details: { box?, assigned?, presencenot?, new_state?, notes? }`.
  - Uso exclusivo de `Clock` (prohibido `new Date()` o `Date.now()`).

### 2. Perfil Auditor (`Solo Lectura`) y Consultas de Trazabilidad Histórica
- **Contrato segregado para el rol Auditor (`ReadOnlyAuditLog` / `AuditorService`):**
  - Exportar una interfaz (`ReadOnlyAuditLog`) y un servicio dedicado (`AuditorService`) de **estrictamente solo lectura** que encapsule `AuditLogger` ocultando `append()`, garantizando por contrato de tipos que el perfil **Auditor (Supervisor)** no pueda escribir, editar ni borrar registros históricos (dejando lista la frontera para su exposición en API/CLI).
- **Filtros enriquecidos en `AuditLogger` (`FileAuditLogger` e `InMemoryAuditLogger`):**
  - Mantener compatible `audit.query(...)` y soportar filtrado combinado de solo lectura por:
    - `event_id`, `action`, `queue`, `operator_id`.
    - Coincidencia de texto en `details` (`notes`, `box`, `new_state`).
    - Ventana temporal (`desde` / `hasta` en formato ISO 8601).
    - Paginación opcional (`limit`, `offset`) manteniendo orden cronológico determinista.
- **Consultas de trazabilidad de dominio (`Solo Lectura`):**
  - `getHistorialPaciente(pacienteId)`: reconstruye en orden cronológico toda la historia inmutable de un paciente a partir de la bitácora (ingresos, triage, transiciones a `en_espera` / `pendiente_de_box` / `en_atencion` / `de_alta`, escalamientos `CA2`, asignaciones de box, fallos `R6` y rechazos `CA4`).
  - `getHistorialEvento(eventId)`: devuelve todos los registros asociados a un `event_id` (incluyendo su procesamiento original y posibles intentos duplicados `R1`/`CA3` o rechazos `CA4`).
  - Garantizar que todas las consultas devuelvan copias inmutables (sin exponer referencias mutables internas).

### 3. Métricas Derivadas de Auditoría (`Suma sí...`)
- **Agregación determinista desde la bitácora (`getMetricasAuditoria(filtroTemporal?)`):**
  - Calcular de forma pura y determinista a partir de los registros auditados (expuesto también en `AuditorService`):
    - **Conteo por acción y cambios de estado:** total de registros por `action` y distribución de transiciones registradas en `details.new_state`.
    - **Métricas de tiempos excedidos y escalamientos (`R4` / `CA2`):** total de escalamientos automáticos ejecutados y desglose por categoría/motivo registrado.
    - **Métricas de reintentos y contingencias de camas (`R5` / `R6` / `CA5` / `CA6`):** total de asignaciones exitosas de box, fallos de camas (`BOX_FALLIDO`), contingencias `R6_CONTINGENCIA` y transiciones a `pendiente_de_box`.
    - **Métricas de control de ingesta (`R1` / `CA3` / `CA4`):** total de eventos duplicados descartados y total de secuencias inválidas rechazadas.

### 4. Gobernanza Modular
- Crear `.claude/rules/audit.md` con frontmatter `paths: ["src/audit/**", "tests/unit/audit/**"]` documentando:
  - Esquema único de `audit.jsonl` (`timestamp`, `operator_id`, `event_id`, `queue`, `action`, `details`) y política estricta *append-only* (prohibido editar, truncar o borrar registros históricos).
  - Segregación del perfil **Auditor** (`ReadOnlyAuditLog` / `AuditorService`) sin acceso a operaciones de escritura.
  - Confinamiento de ruta en `data/` mediante `resolveWithin` y validación Zod en escritura y lectura.
  - Uso exclusivo de `Clock` (prohibido `new Date()` / `Date.now()`).
  - Inmutabilidad de retorno en consultas de solo lectura del Auditor y cálculo puro de métricas.
- No modificar `CLAUDE.md` raíz ni crear archivos `CLAUDE.md` dentro de `src/`.

## Criterios de Aceptación de Fase 6
1. **Calidad técnica y seguridad:** `npm run typecheck`, `npm run lint`, `npm run format:check` y `npm run build` pasan con 0 errores y 0 advertencias; validación Zod estricta en fronteras, `resolveWithin` en `data/` y determinismo temporal total con `Clock`.
2. **Pruebas unitarias y de integración (`npm test`):**
   - **Inmutabilidad y resiliencia de `FileAuditLogger`:** Escritura *append-only* en directorio temporal verificando que nuevas escrituras nunca alteran líneas previas, persistencia entre instancias/reinicios, rechazo de rutas fuera de `data/` (*path traversal*) y tolerancia controlada ante archivo inexistente, vacío o líneas corruptas.
   - **Perfil Auditor (`Solo Lectura`):** Pruebas verificando que `AuditorService` / `ReadOnlyAuditLog` no expone métodos de escritura (`append`), ejecuta filtros combinados (`action`, `event_id`, `queue`, `operator_id`, `desde`/`hasta`, `limit`/`offset`), `getHistorialPaciente` y `getHistorialEvento` en orden cronológico y protege los resultados contra mutación externa.
   - **Métricas de reintentos, contingencias y tiempos excedidos:** Pruebas verificando el cálculo exacto de escalamientos (`CA2`), fallos/contingencias de camas (`R6`/`CA6`), duplicados (`CA3`) y rechazos (`CA4`) tanto en casos unitarios como en integración sobre los registros reales generados al reproducir `input/eventos.jsonl` hasta las `12:00`.
   - **No regresión:** Los `248` tests existentes pasan sin cambios.