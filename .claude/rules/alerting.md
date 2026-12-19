---
paths:
  - "src/alerting/**"
  - "tests/unit/alerting/**"
---
# Reglas del Módulo de Alarmas

1. **Configuración desde `input/alertas_saturacion.json`:** `umbral_pacientes` (**5**), `ventana_supresion_minutos` (**60**) y `categorias_habilitadas_por_defecto` (**`["C3"]`**) se cargan con `loadAlertasSaturacionConfig` (`z.strictObject` + `resolveWithin`). Prohibido hardcodearlos.
2. **Conteo `R7`:** Pacientes de `MAIN_QUEUE` (`en_espera` y `pendiente_de_box`, triados) agrupados por **categoría efectiva** (la vigente tras el escalamiento `CA2`). Se lee mediante el puerto `FuenteCola` (`QueueEngine.getCola()`), sin acoplarse a la clase del motor.
3. **Disparo y límite de frecuencia:** Por cada categoría habilitada con conteo `>= umbral_pacientes` se emite si no hubo alerta previa o si `clock.now() - última >= ventana_supresion_minutos` (igualdad incluida: 11:08 → 12:08 en `input/ejemplos_aceptacion.json`). Con menos tiempo se suprime.
4. **Disparo por evento:** `evaluarSaturacion()` se invoca tras cada cambio de `MAIN_QUEUE` (puerto `MonitorSaturacion` de la ingesta, después de evaluar escalamientos). Evaluar por ticks de reloj **no** reproduce los datos de aceptación.
5. **Persistencia:** La marca de la última alerta por categoría vive en `IStateRepository` (`getLastAlert` / `setLastAlert`, `last_alert_by_categoria` del Snapshot v2, sin cambio de esquema) y se persiste con un `persist()` cuando hubo emisiones. Las categorías habilitadas en caliente viven en RAM y vuelven al valor por defecto al reiniciar.
6. **Auditoría `R7`:** `action: "ALERTA_SATURACION"`, `queue: "MAIN_QUEUE"`, `event_id: "ALT-R7-<CAT>-<ISO>"` y `details.notes` con `formatearNotaSaturacion`. El historial `R7` se reconstruye desde la bitácora con `parsearNotaSaturacion` (formato y parser se cambian juntos).
7. **Separación de canales:** Solo `R7` llega al `NotificadorJefeTurno`. Las alertas operativas `R6` (`BOX_FALLIDO` con `R6_CONTINGENCIA:` y pacientes `pendiente_de_box`) son de consulta interna (`getAlertasOperativas`) y nunca se notifican.
8. **Configuración en caliente:** `configurarCategoria` valida con Zod (`{ categoria, habilitada }`, `AlertingValidationError` si falla) y, al habilitar, reevalúa de inmediato.
9. **Concurrencia y reloj:** Las evaluaciones se serializan con un candado de promesas. Horas solo desde `Clock`; prohibido `new Date()` / `Date.now()`.
