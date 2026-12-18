# Especificación Fase 3: Gestión de Boxes y Asignación Clínica

## Objetivo
Implementar el módulo `src/box_manager` para administrar la disponibilidad, compatibilidad y ciclo de vida de los boxes clínicos, conectando `MAIN_QUEUE` (`src/queue_engine`) con la máquina de estados (`src/domain`), la auditoría (`src/audit`) y la persistencia atómica (`src/storage`).

## Alcance de la Fase 3

### 1. Configuración y Estado de Boxes
- **Carga validada desde `input/`:** Cargar la definición de boxes del desafío (verificando los archivos existentes en `input/`, ej. `boxes.json` o equivalente) usando `resolveWithin` y esquemas Zod estrictos, sin valores hardcodeados en el código.
- **Estado operacional del box:** Mantener y sincronizar el estado de cada box (disponible/`libre`, `ocupado` con referencia al `paciente_id` activo, y estados adicionales si están definidos en `src/domain` o en los datos de `input/`) dentro del repositorio de estado (`IStateRepository`) para sobrevivir reinicios y restauración desde snapshot.

### 2. Asignación y Despacho desde `MAIN_QUEUE` (`R3`, `CA4`)
- **Asignación explícita por evento (`asignacion_box` / `inicio_atencion`):** Validar que el box exista, esté disponible y cumpla las reglas de compatibilidad clínica de categoría/especialidad definidas en `CLAUDE.md` y los datos reales de `input/`.
- **Despacho automático ("siguiente paciente disponible"):** Exponer una operación para asignar el primer paciente elegible de `MAIN_QUEUE` (respetando estricto orden `R3`: menor categoría primero, mayor tiempo de espera primero) a un box libre compatible.
- **Transición de estado y validación `CA4`:**
  - Aplicar la transición correspondiente en `src/domain/state-machine` y asociar el `box_id` al episodio del paciente.
  - Rechazar sin mutar estado (`DomainTransitionError` / validación `CA4`) si se intenta asignar un box ocupado/no disponible, atender a un paciente sin box asignado o asignar a un paciente que no corresponde al flujo clínico válido.
  - Registrar cada asignación, despacho o rechazo en `IAuditLogger` usando exclusivamente `Clock`.

### 3. Liberación de Boxes al Cierre (`alta_medica` / `egreso`)
- Al cerrarse la atención de un paciente (`alta_medica` / `egreso` según los eventos del dominio), desasociar el paciente y transicionar el box al estado correspondiente (libre o limpieza según las reglas de `input/` / `CLAUDE.md`).
- Rechazar intentos de liberar un box que ya se encuentra libre o asociado a otro paciente (`CA4`), registrando el evento en auditoría.
- Persistir el snapshot actualizado en `IStateRepository`.

### 4. Gobernanza Modular
- Crear `.claude/rules/box_manager.md` con `paths: ["src/box_manager/**", "tests/unit/box_manager/**"]` documentando las invariantes de ocupación, compatibilidad y liberación de boxes. No crear archivos `CLAUDE.md` dentro de `src/`.

## Criterios de Aceptación de Fase 3
1. **Calidad técnica:** `npm run typecheck`, `npm run lint`, `npm run format:check` y `npm run build` pasan con 0 errores y 0 advertencias.
2. **Pruebas unitarias y de integración (`npm test`):**
   - **Asignación y prioridad (`R3`):** Despacho desde `MAIN_QUEUE` verificando que entra el paciente de mayor prioridad y que el box pasa a ocupado con su `paciente_id`.
   - **Compatibilidad y restricciones de box:** Pruebas validando las reglas de categoría/tipo de box definidas en `input/` (si existen) y el comportamiento cuando no hay boxes libres compatibles.
   - **Validación de secuencia (`CA4`):** Rechazo ante box ocupado, paciente sin box, box inexistente o liberación de box ya libre, con registro en `IAuditLogger`.
   - **Liberación y ciclo completo:** Flujo llegada $\rightarrow$ triage $\rightarrow$ cola $\rightarrow$ asignación de box $\rightarrow$ atención $\rightarrow$ alta $\rightarrow$ box disponible nuevamente, incluyendo persistencia y restauración desde snapshot.
   - **Aceptación contra datos reales (`input/eventos.jsonl` e `input/ejemplos_aceptacion.json`):** Validar tanto la no regresión de las colas esperadas como cualquier estado esperado de boxes, asignaciones o rechazos definidos en los cortes de `ejemplos_aceptacion.json`.