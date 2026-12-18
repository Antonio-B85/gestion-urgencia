# Especificación Fase 1: Dominio Clínico, Auditoría Inmutable y Persistencia Híbrida

## Objetivo
Implementar los tres módulos base del sistema (`src/domain`, `src/audit` y `src/storage`), inspeccionando previamente el formato real de los insumos en `input/` (`tiempos_objetivo.json`, `eventos.jsonl`, `ejemplos_aceptacion.json`, `LEEME.txt`) para garantizar compatibilidad exacta con los datos del desafío.

## Alcance de la Fase 1

### 1. Inspección previa de insumos (`input/`)
- Antes de cerrar el plan, revisar la estructura exacta de campos y valores en `input/tiempos_objetivo.json`, las primeras líneas de `input/eventos.jsonl` y `input/ejemplos_aceptacion.json` para que los esquemas Zod reflejen los nombres de atributos reales del dataset (sin asumir nombres inventados).

### 2. Módulo `src/domain`
- **Reloj (`src/domain/clock/`):**
  - Interfaz `Clock` con método `now(): Date`.
  - Implementación `SystemClock` (producción) y `ManualClock` (pruebas y simulación de avance de tiempo).
- **Esquemas Zod y Tipos (`src/domain/schemas/`):**
  - Esquema de `tiempos_objetivo.json` y cargador seguro desde `input/` (con protección contra *path traversal* mediante `path.resolve`).
  - Esquema de `EventoClinico` compatible con `eventos.jsonl` y `ejemplos_aceptacion.json`.
  - Entidades `Paciente`, `Categoria` (`C1`–`C5`), `EstadoPaciente` (`en_espera`, `pendiente_de_box`, `en_atencion`, `de_alta`) y errores tipados de dominio (`DomainValidationError`, `DomainTransitionError`).
- **Máquina de Estados Clínica (`src/domain/state-machine/`):**
  - Función pura que valida y ejecuta transiciones de estado del paciente según el tipo de evento recibido.
  - Detecta y rechaza secuencias inválidas (`CA4`, ej. `alta` o `inicio_atencion` sin `triage` previo, o eventos posteriores a pasar a `de_alta`) devolviendo un resultado estructurado o error tipado para su registro en auditoría.

### 3. Módulo `src/audit`
- **Logger *Append-Only* (`src/audit/`):**
  - Esquema Zod para el registro de auditoría:
    `{ timestamp, operator_id, event_id, queue, action, details }`
    con `details: { box?, assigned?, presencenot?, new_state?, notes? }`.
  - Clase `FileAuditLogger` que serializa cada evento en una línea JSON y lo escribe con `fs.appendFile` en `data/audit.jsonl` (validando que la ruta quede confinada dentro de `data/`).
  - Método `query()` de solo lectura para consultar registros filtrando por `event_id`, `action` o texto en `details`, tolerante a archivo inexistente o vacío en el primer arranque.
  - Implementación `InMemoryAuditLogger` para pruebas unitarias rápidas sin tocar disco.

### 4. Módulo `src/storage`
- **Repositorio Híbrido (`src/storage/`):**
  - Interfaz `IStateRepository` con operaciones para pacientes, verificación/registro de `event_id` procesados (idempotencia `R1`/`CA3`), control de última alerta por categoría (`R7`) y serialización de snapshot.
  - Implementación `HybridStateRepository` (RAM con `Map`/`Set` + snapshot atómico `.tmp` -> `rename` en `data/state.snapshot.json` validado con Zod al restaurar).

## Criterios de Aceptación de Fase 1
1. **Calidad técnica:** `npm run typecheck`, `npm run lint`, `npm run format:check` y `npm run build` pasan con 0 errores y 0 advertencias.
2. **Pruebas unitarias y de aceptación de dominio (`npm test`):**
   - Carga y validación real de `input/tiempos_objetivo.json` y parsing de muestras de `input/eventos.jsonl`.
   - **Criterio `CA4` (Secuencias inválidas):** Pruebas unitarias en `tests/unit/domain/` verificando el ciclo completo hasta `de_alta` y el rechazo de secuencias inválidas (incluyendo casos extraídos de `input/ejemplos_aceptacion.json`, como `alta` sin `triage` previo o eventos recibidos cuando el paciente ya está `de_alta`).
   - Determinismo temporal con `ManualClock` avanzando minutos/horas.
   - Escritura *append-only*, validación de esquema y consulta filtrada en `FileAuditLogger` (sobre directorio temporal).
   - Persistencia atómica (`.tmp` + `rename`) y recuperación validada con Zod en `HybridStateRepository`.