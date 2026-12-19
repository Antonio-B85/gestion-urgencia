---
paths:
  - "src/ingestion/**"
  - "tests/unit/ingestion/**"
  - "tests/integration/**"
---
# Reglas del Módulo de Ingesta

1. **Validación en frontera:** Todo evento entrante pasa por `validarEvento` (`string` = línea JSONL vía `parseEventoLinea`; objeto = `EventoClinicoSchema`). Un evento inválido se reporta y, si trae `event_id`, se audita como `EVENTO_RECHAZADO`; **no** se marca como procesado.
2. **Idempotencia (`R1` / `CA3`):** Antes de aplicar, consultar `IStateRepository.isEventProcessed`. Un duplicado no muta estado y se audita como `EVENTO_DUPLICADO`.
3. **Orden en lotes:** `ordenarCronologicamente` ordena por `fecha_hora` ascendente y conserva el orden de llegada en empates. Las líneas del archivo no vienen ordenadas.
4. **Rechazos (`CA4`):** Ante `DomainTransitionError`, no guardar el paciente, marcar el `event_id` como procesado y auditar `EVENTO_RECHAZADO` con `reason`.
5. **Persistencia:** Evento individual → un `persist()` por evento; lote → un único `persist()` al final, después de evaluar escalamientos.
6. **`MAIN_QUEUE` derivada:** La cola no se almacena aparte; se deriva del estado de cada paciente (ver `.claude/rules/queue_engine.md`).
7. **Puerto `ObservadorBoxes`:** Tras guardar un evento aceptado se invoca `onEventoAceptado(evento, paciente)` (opcional, implementado por `BoxManager`). No puede convertir el evento en rechazo ni persistir por su cuenta.
8. **Rutas:** `loadEventosJsonl` confina la ruta con `resolveWithin` dentro de `input/`.
9. **Puerto `MonitorSaturacion`:** Opcional (implementado por `AlertManager`). Se invoca `evaluarSaturacion()` **después** de `evaluarEscalamientos()` y antes de `persist()`, tanto en `ingestarEvento` como en `ingestarLote`. Para reproducir las alertas `R7` del día, el replay debe ser evento a evento (`ingestarEvento`) con el `Clock` en la `fecha_hora` de cada evento; `ingestarLote` solo evalúa una vez al final.
