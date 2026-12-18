---
paths:
  - "src/queue_engine/**"
  - "tests/unit/queue_engine/**"
---
# Reglas del Módulo Motor de Cola

1. **Pertenencia a `MAIN_QUEUE`:** Solo pacientes **triados** en `en_espera` o `pendiente_de_box`. Sin triage no hay categoría y no se ordenan.
2. **Orden `R3` (`CA1`):** Categoría efectiva ascendente (`C1` primero); a igual categoría, `triage_at` más antiguo primero. `llegada_at` y `paciente_id` solo como desempate determinista.
3. **Espera:** Se mide en minutos desde `triage_at` hasta `clock.now()` (unidad de `tiempos_objetivo.json`). Prohibido `new Date()` / `Date.now()`.
4. **Escalamiento único (`CA2`), regla confirmada contra `input/ejemplos_aceptacion.json`:**
   - Se escala un nivel si `espera > factor_umbral × objetivo[categoría]` (desigualdad estricta).
   - Solo si la categoría destino no es más urgente que `categoria_tope` (con `C2` como tope, `C2` nunca pasa a `C1`).
   - Una sola vez por episodio: `escalamiento !== undefined` bloquea nuevos escalamientos.
   - `factor_umbral` y `categoria_tope` se leen desde `input/reglas_escalamiento.json`, y los objetivos desde `input/tiempos_objetivo.json`. No se hardcodean.
   - **Diferencia con `specs/fase-2-ingestion-queue.md`:** la spec decía 1× el objetivo y permitía `C2 → C1`. Se siguen los datos de aceptación por decisión explícita.
5. **Auditoría:** Cada escalamiento se registra como `ESCALAMIENTO`, con `event_id = "ESC-<paciente_id>"` y el motivo en `details.notes` (formato `"escalada de C4 a C3: espera 245 min > 2 x 120 min"`).
6. **Lectura vs. mutación:** `getCola()` es de solo lectura; `evaluarEscalamientos()` muta sin persistir; `refrescarCola()` evalúa, persiste si hubo cambios y devuelve la cola.
