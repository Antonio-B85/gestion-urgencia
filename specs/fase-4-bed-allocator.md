# Especificación Fase 4: Simulador de Camas (`R5`) y Conector Resiliente (`bed_allocator`)

## Objetivo
Implementar el servicio independiente simulador de camas (`src/bed_simulator/`, regla `R5`, puerto `3001` por defecto) y el módulo conector/orquestador resiliente (`src/bed_allocator/`, cubriendo asignación remota, contingencia `R6`/`CA6` y métricas de reintentos y timeouts), integrándolos con `src/domain`, `src/queue_engine`, `src/box_manager`, `src/audit` y `src/storage`.

## Alcance de la Fase 4

### 1. Servicio Independiente Simulador de Camas (`src/bed_simulator/` — `R5`)
- **Servidor HTTP Fastify endurecido:**
  - Ejecutable como proceso/servidor independiente (puerto `3001` por defecto, configurable y compatible con puerto efímero `0` en pruebas), con validación estricta mediante esquemas Zod (`z.strictObject`), `bodyLimit` acotado (`16 KiB`) y manejo de errores HTTP tipado sin exponer detalles internos.
- **Endpoint `POST /asignar`:**
  - Recibe `{ paciente_id, clave }` y responde `{ paciente_id, box }` asignando un box libre cargado desde `input/boxes.json` mediante `resolveWithin` (cero valores hardcodeados).
  - **Idempotencia por `clave` (`R5`):** Si `clave` ya fue procesada con éxito para el mismo `paciente_id`, devolver inmediatamente el mismo `box` sin reasignar; si la misma `clave` llega asociada a un `paciente_id` distinto, rechazar con `HTTP 409 Conflict`.
  - **Unicidad por paciente:** Garantizar que un mismo `paciente_id` nunca reciba dos boxes distintos.
  - **Latencia, fallos y determinismo para pruebas:** Simular espera entre `0` y `6000 ms` y fallo `HTTP 503` con tasa `1` de cada `5` solicitudes mediante un PRNG determinista con `seed`, modo rápido (`fastMode`, esperas divididas por `10`) y modos forzados de falla/latencia para pruebas deterministas de `CA5` y `CA6`. Limpiar temporizadores si la petición se aborta.
- **Endpoint `GET /estado`:**
  - Exponer el listado de asignaciones realizadas y disponibilidad vigente para comprobar que no existen dos boxes asignados a la misma persona.

### 2. Conector Resiliente, Contingencia y Métricas (`src/bed_allocator/` — `R5`, `R6`, `CA4`, `CA5`, `CA6`)
- **Cliente HTTP (`bed-client.ts`) y ciberseguridad en fronteras:**
  - Validar al construir el cliente que `baseUrl` tenga protocolo estricto `http:` o `https:`, sin credenciales embebidas y con redirecciones deshabilitadas (`redirect: 'error'`).
  - **Resiliencia (`R5`, `CA5`):** Timeout máximo de **`3000 ms`** por intento (escalable en pruebas para acompañar `fastMode`) y **hasta `2` reintentos** (máximo `3` intentos totales) ante `HTTP 503`, timeout o error de red, enviando siempre la **misma `clave` de idempotencia** por paciente. Nunca reintentar errores `4xx`.
  - Validar toda respuesta remota con Zod antes de aceptarla.
- **Orquestación de Estados, Contingencia (`R6` / `CA6`) y Métricas (`Suma sí...`):**
  - **Paso 1 — Solicitud (`CA4`):** Transicionar mediante `solicitarBox` (`en_espera` $\rightarrow$ `pendiente_de_box`) si aún no estaba en trámite, auditar el cambio de estado en `AuditLogger` usando exclusivamente `Clock` y persistir en `IStateRepository` antes de invocar la red.
  - **Paso 2 — Invocación remota idempotente:** Llamar al sistema de camas usando la clave de idempotencia estable del paciente y contabilizar métricas acumuladas de intentos, reintentos y tiempos excedidos (`timeouts`).
  - **Paso 3A — Éxito (`CA5`):** Incorporar la transición pura dedicada en `src/domain/state-machine` (`confirmarAsignacionBox`: `pendiente_de_box` $\rightarrow$ `en_atencion` con el `box` recibido), sincronizar la ocupación del box en `BoxManager` / repositorio preservando las invariantes del `Snapshot v2`, auditar la asignación y persistir.
  - **Paso 3B — Contingencia tras agotar los 2 reintentos (`R6` / `CA6`):**
    - Mantener al paciente en estado **`pendiente_de_box`** sin perder su lugar prioritario en `MAIN_QUEUE` (`R3`), listo para reprocesarse en orden clínico con su misma clave de idempotencia cuando el sistema de camas vuelva a responder.
    - Emitir la alerta/registro operativo interno (`R6`) en auditoría y conservar las métricas de reintentos fallidos y tiempos excedidos, persistiendo el estado actualizado.
  - **Concurrencia:** Serializar solicitudes por `paciente_id` mediante candado de promesas para evitar envíos simultáneos duplicados.

### 3. Gobernanza Modular
- Crear `.claude/rules/bed_allocator.md` con `paths: ["src/bed_allocator/**", "tests/unit/bed_allocator/**"]` y `.claude/rules/bed_simulator.md` con `paths: ["src/bed_simulator/**", "tests/unit/bed_simulator/**"]` documentando las invariantes de timeout (`3 s`), reintentos (`2`), idempotencia por clave, contingencia `R6`/`CA6` (`pendiente_de_box` en cola), métricas y seguridad HTTP.
- No modificar `CLAUDE.md` raíz salvo estricta necesidad y no crear archivos `CLAUDE.md` dentro de `src/`.

## Criterios de Aceptación de Fase 4
1. **Calidad técnica y ciberseguridad:** `npm run typecheck`, `npm run lint`, `npm run format:check` y `npm run build` pasan con 0 errores y 0 advertencias; uso exclusivo de `Clock`, validación Zod estricta en fronteras, `bodyLimit` acotado y validación anti-SSRF/redirecciones en `baseUrl`.
2. **Pruebas unitarias y de integración (`npm test`):**
   - **Simulador (`R5`):** Idempotencia ante `clave` repetida, rechazo `409` ante `clave` reutilizada con otro paciente, reproducibilidad exacta con `seed`, tasa `1/5` de `HTTP 503`, modo rápido (`/10`), modos forzados de falla/latencia y consulta en `GET /estado`.
   - **`CA5` (Falla 2 veces y luego funciona):** Dada una asignación de box que falla dos veces (`HTTP 503` o timeout $> 3000\text{ ms}$) y funciona en el tercer intento reutilizando la misma `clave`, el box queda asignado una sola vez tanto en `GET /estado` como en el repositorio local.
   - **`CA6` y `R6` (Sistema de camas no responde tras agotar reintentos):** Cuando el sistema de camas no responde tras agotar los 2 reintentos, el paciente queda en estado `pendiente_de_box`, conserva su posición prioritaria en `MAIN_QUEUE`, se registra la alerta operativa `R6` y las métricas de reintentos y tiempos excedidos, y al restablecerse el servicio el reproceso asigna el box sin duplicados.
   - **Consistencia de dominio (`CA4`), concurrencia y no regresión:** Los 135 tests existentes pasan sin cambios, más una suite de integración (`tests/integration/ciclo-bed-allocator.test.ts`) levantando el simulador real en puerto efímero (`seed` + `fastMode`), validando flujo exitoso, caída/recuperación y restauración desde `Snapshot v2`.