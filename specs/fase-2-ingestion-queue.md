# Especificación Fase 2: Ingesta de Eventos y Motor de Cola Clínica

## Objetivo
Implementar los módulos `src/ingestion` (deduplicación, ordenamiento cronológico y validación de secuencia) y `src/queue_engine` (gestión de `MAIN_QUEUE`, ordenamiento por prioridad clínica y escalamiento automático único), integrándolos con `src/domain`, `src/audit` y `src/storage`.

## Alcance de la Fase 2

### 1. Módulo `src/ingestion`
- **Pipeline de procesamiento de eventos (`R1`, `CA3`, `CA4`):**
  - Validar cada evento entrante con los esquemas Zod de `src/domain` (`EventoClinicoSchema`).
  - **Idempotencia (`R1` / `CA3`):** Verificar en `IStateRepository` si `event_id` ya fue procesado; si es duplicado, ignorarlo sin mutar estado y registrar el evento duplicado en `IAuditLogger`.
  - **Ordenamiento cronológico en lotes:** Al ingestar lotes (desde `input/eventos.jsonl` o batch HTTP), ordenar determinísticamente por `fecha_hora` ascendente (preservando orden de llegada en empates).
  - **Ejecución sobre máquina de estados (`CA4`):** Aplicar las transiciones de `src/domain/state-machine`; ante `DomainTransitionError` (secuencia inválida o rechazo de box), no mutar el paciente, registrar el `event_id` como procesado para evitar reprocesamiento infinito y registrar el rechazo en `IAuditLogger`.
  - Sincronizar pacientes activos en `MAIN_QUEUE` según su estado (`en_espera` / `pendiente_de_box` entran o permanecen en cola; `en_atencion` / `de_alta` salen de cola) y persistir snapshot atómico.

### 2. Módulo `src/queue_engine`
- **Cola única `MAIN_QUEUE` y ordenamiento (`R3`, `CA1`):**
  - Ordenar los pacientes activos en espera según **`R3`**:
    1. **Menor categoría primero** (`1` / `C1` antes que `2` / `C2`, ..., hasta `5` / `C5`).
    2. **A igual categoría, mayor tiempo de espera primero** (timestamp de inicio de espera más antiguo primero, según la regla definida en `CLAUDE.md` / `input/ejemplos_aceptacion.json`).
  - Exponer consulta de cola ordenada ("quién sigue") y cálculo de tiempo de espera por paciente usando exclusivamente `Clock`.
- **Escalamiento automático único (`CA2`):**
  - Evaluar pacientes en espera contra los tiempos objetivo de `input/tiempos_objetivo.json` según su categoría actual.
  - Si el tiempo transcurrido (`clock.now() - referencia`) excede el tiempo objetivo, el paciente aún no ha sido escalado (`escalado === false`) y su categoría es mayor a `1` (`C1`), promover su categoría un nivel (`5 -> 4`, `4 -> 3`, `3 -> 2`, `2 -> 1`), marcar `escalado = true` (un único escalamiento automático permitido por episodio) y registrar la acción en `IAuditLogger`.
  - Reordenar `MAIN_QUEUE` aplicando **`R3`** tras los escalamientos aplicados.

## Criterios de Aceptación de Fase 2
1. **Calidad técnica:** `npm run typecheck`, `npm run lint`, `npm run format:check` y `npm run build` pasan con 0 errores y 0 advertencias.
2. **Pruebas unitarias y de aceptación (`npm test`):**
   - **`CA1` (Ordenamiento `R3`):** Pruebas verificando que `C1`–`C5` se ordenan por menor categoría primero y que pacientes de igual categoría se ordenan por mayor tiempo de espera primero (orden cronológico ascendente).
   - **`CA2` (Escalamiento único):** Pruebas con `ManualClock` avanzando el tiempo por encima del umbral de `tiempos_objetivo.json`, verificando promoción de un solo nivel, registro en auditoría y bloqueo de un segundo escalamiento aunque siga pasando el tiempo (así como no escalar `C1`).
   - **`CA3` (Idempotencia `R1`):** Reenvío de `event_id` repetidos en lote e individualmente sin duplicar pacientes ni alterar transiciones.
   - **Replay de `input/eventos.jsonl`:** Procesamiento de lote completo verificando consistencia de cola, conteo de duplicados/rechazos y persistencia en `HybridStateRepository`.