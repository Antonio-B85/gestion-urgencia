# Especificación Fase 5: Módulo de Gestión de Alarmas (`src/alerting`)

## Objetivo
Implementar el módulo `src/alerting` aislado del motor de cola para gestionar los dos flujos de alarmas del sistema:
1. **Alertas de Saturación (`R7`):** Monitoreo configurable por categoría (`C1`–`C5`, por defecto solo `C3` activa) con umbral de `>= 5` pacientes esperando en `MAIN_QUEUE` y supresión temporal (*rate limiting*) de máximo `1` alerta por hora hacia el **Jefe de Turno**.
2. **Alertas Operativas (`R6`):** Registro y consulta interna para auditoría e historial de eventos de fallo de camas y pacientes en estado `pendiente_de_box`, **sin enviar notificación al Jefe de Turno**.

## Alcance de la Fase 5

### 1. Configuración Externa (`input/alertas_saturacion.json`)
- **Carga validada desde `input/`:** Crear `input/alertas_saturacion.json` y su cargador `loadAlertasSaturacionConfig` usando `resolveWithin` y esquema Zod estricto (`z.strictObject`), sin valores hardcodeados en el código:
  - `umbral_pacientes`: `5` (cantidad mínima de pacientes esperando en una misma categoría para disparar alerta `R7`).
  - `ventana_supresion_minutos`: `60` (límite de máximo `1` alerta por hora por categoría).
  - `categorias_habilitadas_por_defecto`: `["C3"]` (por defecto solo `C3` está habilitada; el Jefe de Turno puede activar o desactivar `C1`, `C2`, `C3`, `C4` o `C5` dinámicamente).

### 2. Alertas de Saturación (`R7` — Notificación al Jefe de Turno)
- **Conteo en `MAIN_QUEUE`:**
  - Contabilizar los pacientes activos en espera en `MAIN_QUEUE` (estados `en_espera` y `pendiente_de_box`) agrupados por categoría efectiva (`C1`–`C5`).
- **Disparo y *rate limiting* (`R7`):**
  - Evaluar cada categoría habilitada cuyo conteo de pacientes esperando sea **`>= umbral_pacientes`** (`>= 5`).
  - Consultar en `IStateRepository` la marca de tiempo de la última alerta emitida para esa categoría (`Map<Categoria, string>`).
  - Si nunca se emitió una alerta para esa categoría o si el tiempo transcurrido según `Clock` (`clock.now() - ultimaAlerta`) es **`>= ventana_supresion_minutos`** (`>= 60 min`):
    - Emitir una **Alerta de Saturación (`R7`)** dirigida al **Jefe de Turno** con categoría, cantidad de pacientes esperando, umbral y timestamp del `Clock`.
    - Actualizar la última alerta de esa categoría en `IStateRepository` y persistir snapshot atómico.
    - Registrar el evento en `IAuditLogger` con `action: "ALERTA_SATURACION"`, `queue: "MAIN_QUEUE"`, `event_id: "ALT-R7-<CAT>-<ISO>"` y detalle en `details.notes`.
  - Si el tiempo transcurrido es **`< 60 min`**, suprimir el envío para cumplir el límite de **máximo 1 alerta por hora** por categoría.
- **Configuración en caliente (`C1`–`C5`):**
  - Exponer operaciones validadas con Zod para consultar las categorías activas y habilitar o deshabilitar cualquiera de las categorías `C1`–`C5` (incluida `C3`), reevaluando de inmediato si una categoría recién habilitada ya supera el umbral.
- **Integración limpia con ingesta/cola:**
  - Permitir disparar la evaluación de `R7` tras cambios en `MAIN_QUEUE` (ingesta de eventos o escalamientos `CA2`) manteniendo los contadores de frecuencia encapsulados exclusivamente dentro de `src/alerting` y `IStateRepository`.

### 3. Registro y Consulta de Alertas Operativas (`R6` — Interna, sin notificar al Jefe de Turno)
- **Separación estricta de canales:**
  - Las contingencias tras agotar reintentos contra el sistema de camas (`BOX_FALLIDO` con `R6_CONTINGENCIA:` y pacientes en estado `pendiente_de_box`) se registran y exponen como **alertas operativas internas** para auditoría e historial, **nunca como notificación al Jefe de Turno**.
- **Consulta de historial:**
  - Exponer métodos en `AlertManager` para consultar por separado o en vista unificada:
    - Alertas de saturación (`R7`, destinadas al Jefe de Turno).
    - Alertas operativas internas (`R6`, fallos de camas y pacientes actualmente en `pendiente_de_box`).

### 4. Gobernanza Modular
- Crear `.claude/rules/alerting.md` con frontmatter `paths: ["src/alerting/**", "tests/unit/alerting/**"]` documentando:
  - Carga estricta desde `input/alertas_saturacion.json` (umbral `5`, supresión `60 min`, `["C3"]` por defecto).
  - Uso exclusivo de `Clock` (prohibido `new Date()` / `Date.now()`).
  - Persistencia del estado de supresión en `IStateRepository` (`Snapshot v2`).
  - Separación estricta entre alertas `R7` (Jefe de Turno) y alertas operativas `R6` (solo auditoría/historial interno).
- No modificar `CLAUDE.md` raíz ni crear archivos `CLAUDE.md` dentro de `src/`.

## Criterios de Aceptación de Fase 5
1. **Calidad técnica y seguridad:** `npm run typecheck`, `npm run lint`, `npm run format:check` y `npm run build` pasan con 0 errores y 0 advertencias; validación Zod estricta en fronteras, `resolveWithin` en `input/` y determinismo temporal total con `Clock`.
2. **Pruebas unitarias e integración (`npm test`):**
   - **Configuración (`input/alertas_saturacion.json`):** Carga válida con `umbral_pacientes = 5`, `ventana_supresion_minutos = 60` y `["C3"]` por defecto, más rechazo de configuraciones inválidas.
   - **Disparo de saturación (`R7`):** Con `4` pacientes en `C3` no dispara alerta; al llegar a `5` pacientes en `C3` (por triage directo o por escalamiento desde `C4`), emite exactamente `1` alerta `R7` hacia el Jefe de Turno y la registra en `IAuditLogger`.
   - **Supresión temporal (`59 min` vs `60 min`):** Durante los `59 min` siguientes con `ManualClock`, nuevos ingresos o reevaluaciones en `C3` no emiten una segunda alerta; al avanzar `ManualClock` a `>= 60 min` con `>= 5` pacientes esperando, emite la siguiente alerta `R7`.
   - **Configuración dinámica (`C1`–`C5`):** Categorías deshabilitadas por defecto (`C1`, `C2`, `C4`, `C5`) no alertan aunque tengan `>= 5` pacientes; activar `C2` o `C4` habilita sus alertas, y desactivar `C3` detiene las de `C3`.
   - **Persistencia en `Snapshot v2`:** La marca de tiempo de última alerta por categoría se conserva al restaurar `HybridStateRepository`, manteniendo vigente la supresión de `60 min` tras reiniciar.
   - **Separación `R7` vs `R6`:** Verificar que un fallo de camas agotado (`R6` / `pendiente_de_box`) aparece en el historial de alertas operativas internas (`R6`) sin generar alerta `R7` al Jefe de Turno.
   - **Aceptación contra datos reales (`input/eventos.jsonl` e `input/ejemplos_aceptacion.json`):** Validar en pruebas de integración que las alertas de saturación emitidas durante el replay hasta las `12:00` coincidan con los casos esperados en `input/ejemplos_aceptacion.json`.
   - **No regresión:** Los `205` tests existentes pasan sin cambios.