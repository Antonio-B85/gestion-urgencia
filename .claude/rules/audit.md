---
paths:
  - "src/audit/**"
  - "tests/unit/audit/**"
---
# Reglas del Módulo de Auditoría

1. **Inmutabilidad (`append-only`):** Prohibido sobrescribir, truncar o eliminar registros de `audit.jsonl`. La única escritura es `FileAuditLogger.append` (`fs.appendFile`, `flag: 'a'`, una línea JSON terminada en `\n`, serializada con una cadena de promesas). No se añaden métodos de edición ni de borrado a ningún logger.
2. **Esquema único obligatorio:** `{ timestamp, operator_id, event_id, queue, action, details }` con `details: { box?, assigned?, presencenot?, new_state?, notes? }` (`z.strictObject`). Se valida con Zod **al escribir** (`buildAuditEntry`) y **al leer** (cada línea). No se añaden campos (no hay `paciente_id`: ver regla 5).
3. **Dos modos de lectura:**
   - `query(filtro)`: **estricta**, lanza `AuditReadError` (con `lineNumber`) ante una línea corrupta. Conserva el orden de inserción. La usan los módulos operativos (p. ej. `alerting`).
   - `leerHistorial()`: **tolerante**, omite las líneas con JSON inválido o fuera del esquema y las informa en `lineas_corruptas: [{ linea, motivo }]`.
   - Ambas devuelven vacío ante un archivo inexistente o vacío.
4. **Perfil Auditor (Supervisor), solo lectura:** El contrato es `ReadOnlyAuditLog` (`query` + `leerHistorial`); `AuditLogger` lo extiende con `append`. `AuditorService` recibe **solo** un `ReadOnlyAuditLog` en un campo `#privado` y nunca expone `append` ni la fuente. Ofrece `consultar`, `getHistorialPaciente`, `getHistorialEvento` y `getMetricasAuditoria`, siempre con lectura tolerante y devolviendo copias congeladas en profundidad (`deepFreeze(structuredClone(...))`).
5. **Correlación paciente ↔ registro (`correlation.ts`):** Es estructural y depende de la acción (`paciente_id` es texto libre; prohibido buscarlo por regex en `notes`).

   | action | paciente |
   |---|---|
   | `EVENTO_ACEPTADO` | `notes = "<tipo> <pac>"` |
   | `EVENTO_DUPLICADO` | `notes = "event_id ya procesado (<tipo> <pac>)"` |
   | `EVENTO_RECHAZADO` | `notes` de `DomainTransitionError` (`"… para <pac> en estado '…'"`); `VALIDACION:` → ninguno |
   | `ESCALAMIENTO` | `event_id = ESC-<pac>` |
   | `BOX_SOLICITADO` | `event_id = SOL-<pac>` |
   | `BOX_FALLIDO` | `event_id = CAM-<pac>-<ISO>` |
   | `BOX_ASIGNADO` / `BOX_CONFLICTO` | índice `event_id → paciente` (hooks `EV-*`) o `ASG-<pac>`; el conflicto suma al desplazado (`"ocupado por <pac>;"`) |
   | `BOX_LIBERADO` | índice (egreso) o `"liberación manual de <box> (<pac>)"` |
   | `BOX_RECHAZADO` | `ASG-`/`SOL-`/`CAM-<pac>…` o `"…, paciente <pac> [<ev>]"` (`-` = ninguno) |
   | `ALERTA_SATURACION` | ninguno |

   El índice se arma con `EVENTO_ACEPTADO` y `EVENTO_RECHAZADO` (gana el primer registro de cada `event_id`). **Formato y parser se cambian juntos:** si un productor cambia un prefijo o un texto de `notes`, se actualiza `correlation.ts`. `tests/unit/audit/correlation.test.ts` verifica que `AUDIT_EVENT_PREFIXES` y `R6_NOTE_PREFIX` coinciden con las constantes de los productores.
6. **Orden cronológico estable:** El Auditor ordena por `timestamp` y, si empatan, por posición en la bitácora (`ingestarLote` sella todo con la misma hora).
7. **Filtros (`AuditQuerySchema`, AND):** `event_id`, `action`, `queue`, `operator_id`, `notes` (solo `details.notes`), `texto` (`notes`, `box` y `new_state`), `desde`/`hasta` (ISO 8601 con zona, inclusivos, `desde <= hasta`) y `limit` (1–1000)/`offset`. Un filtro inválido lanza `AuditValidationError`.
8. **Métricas puras (`metrics.ts`):** `calcularMetricasAuditoria(registros, ventana?)` es determinista: conteos por acción y por `new_state` con todas las claves (0 por defecto), escalamientos `CA2` por transición (`"C4→C3"`), camas (`solicitudes` = transiciones a `pendiente_de_box`, `asignaciones`, `conflictos`, `fallos`, `contingencias_r6`, `rechazos`, `liberaciones`) e ingesta (`aceptados`, `duplicados`, `rechazos_secuencia`, `rechazos_validacion`).
9. **Confinamiento de ruta:** El archivo se resuelve con `resolveWithin(dataDir, fileName)` y nunca sale de `data/` (`PathSecurityError`).
10. **Reloj:** El `timestamp` sale siempre del `Clock` inyectado. Prohibido `new Date()` / `Date.now()`.
