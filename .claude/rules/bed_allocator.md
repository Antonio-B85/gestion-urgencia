---
paths:
  - "src/bed_allocator/**"
  - "tests/unit/bed_allocator/**"
---
# Reglas del Conector Resiliente de Camas

1. **Parámetros desde `input/sistema_camas.json`:** `conector.timeout_ms` (**3000 ms** por intento) y `conector.reintentos_max` (**2**, máximo 3 intentos) se cargan con `loadSistemaCamasConfig` (Zod estricto + `resolveWithin`). Prohibido hardcodearlos; en pruebas el timeout se divide por `simulador.factor_modo_rapido` para acompañar `fastMode`.
2. **Reintentos (`R5` / `CA5`):** Solo se reintentan `HTTP 503`, timeout y error de red. Un `4xx` nunca se reintenta. Otros `5xx` y respuestas inválidas no se reintentan, pero cuentan como contingencia.
3. **Idempotencia:** La clave es `claveIdempotencia(paciente_id) = "CAMA-<paciente_id>"`, la misma en cada reintento, reproceso y reinicio. Toda respuesta remota se valida con Zod (`AsignarResponseSchema`) y debe traer el mismo `paciente_id`.
4. **Seguridad HTTP:** `baseUrl` solo `http:`/`https:`, sin credenciales, query ni fragmento (anti-SSRF). Cada `fetch` usa `redirect: 'error'` y `AbortSignal.timeout`.
5. **Orquestación (`BedAllocator.solicitarBox`):**
   - Paso 1 (`CA4`): `en_espera → pendiente_de_box` con `solicitarBox` (dominio), audita `BOX_SOLICITADO` (`SOL-<pac>`) y persiste **antes** de la red. Un paciente ya `pendiente_de_box` se reprocesa sin nueva transición.
   - Paso 3A (`CA5`): `BoxManager.confirmarAsignacionRemota` aplica `confirmarAsignacionBox` (`pendiente_de_box → en_atencion`), ocupa el box y audita `BOX_ASIGNADO` (`ASG-<pac>`). Si el box local estaba ocupado por otro, gana el sistema de camas y se audita `BOX_CONFLICTO`. Box fuera del inventario → `BOX_RECHAZADO` sin mutar.
   - Paso 3B (`R6` / `CA6`): reintentos agotados → el paciente **sigue `pendiente_de_box` en `MAIN_QUEUE`** con su posición `R3`; se audita `BOX_FALLIDO` (`CAM-<pac>-<ISO>`) con notas `R6_CONTINGENCIA: …` y métricas, y se persiste.
   - `4xx` (`SIN_BOX_LIBRE`, `CLAVE_EN_CONFLICTO`): `revertirSolicitudBox` (`pendiente_de_box → en_espera`), `BOX_RECHAZADO`, sin alerta `R6`.
6. **Reproceso:** `reprocesarPendientes()` toma el orden exacto de `QueueEngine.refrescarCola()` (`R3`), filtra `pendiente_de_box` sin reordenar y se detiene ante la primera contingencia.
7. **Concurrencia:** `solicitarBox` se serializa por `paciente_id` con un candado de promesas; dos llamadas simultáneas nunca producen dos envíos efectivos.
8. **Métricas:** `getMetricas()` acumula en RAM `solicitudes, intentos, reintentos, timeouts, fallos_503, errores_red, asignaciones, contingencias, rechazos`. El detalle por solicitud queda en `details.notes` de la auditoría (el Snapshot v2 no cambia).
9. **Reloj:** Horas de auditoría y transiciones solo desde `Clock`; los temporizadores de red no leen la hora.
