---
paths:
  - "src/box_manager/**"
  - "tests/unit/box_manager/**"
---
# Reglas del Módulo de Gestión de Boxes

1. **Inventario desde `input/boxes.json`:** Cargar con `loadBoxesConfig` (Zod estricto + `resolveWithin`). El orden del archivo define el despacho (primer box libre). Es un archivo propio del proyecto, no del desafío. Prohibido hardcodear ids de box.
2. **Estados:** Solo `libre` y `ocupado` (`ocupado` exige `paciente_id` + `ocupado_desde`). Los datos no definen tipos de box, compatibilidad por categoría ni tiempos de limpieza: no se inventan hasta que exista una fuente en `input/`.
3. **Invariantes de ocupación:** Un box tiene a lo sumo un ocupante y un paciente ocupa a lo sumo un box. Cada box ocupado apunta a un paciente `en_atencion` con ese mismo `box` (lo valida también el snapshot v2).
4. **Comandos estrictos (`CA4`):** `asignarBox`, `despacharSiguiente` y `liberarBox` validan su entrada con Zod. Ante box inexistente u ocupado, paciente fuera de cola, liberar un box libre o de otro paciente, cola vacía o sin box libre, **no mutan estado**, auditan `BOX_RECHAZADO` y devuelven `{ resultado: 'rechazado', reason }`. Las transiciones del paciente pasan por `asignarBox` de `src/domain/state-machine`.
5. **Despacho `R3`:** `despacharSiguiente` llama a `refrescarCola()` (aplica `CA2`) y toma el primer paciente `en_espera`. Los pacientes en `pendiente_de_box` pertenecen al flujo del sistema de camas (`R5`) y se omiten.
6. **Hooks tolerantes (`ObservadorBoxes`):** Los eventos aceptados por la ingesta son hechos y **nunca** se convierten en rechazos.
   - `inicio_atencion` sobre un box ocupado: el box pasa al nuevo paciente y se audita `BOX_CONFLICTO` (`BOX_OCUPADO: …`). Sobre un box fuera del inventario: `BOX_CONFLICTO` (`BOX_INEXISTENTE: …`) sin tocar el inventario.
   - `alta` / `hospitalizacion`: libera el box solo si el paciente es su ocupante (`BOX_LIBERADO`). Si no, `BOX_CONFLICTO` (`EGRESO_SIN_BOX: …`).
   - Referencia contra `input/eventos.jsonl` hasta las 12:00: 14 conflictos `BOX_OCUPADO`, ninguno `BOX_INEXISTENTE`.
7. **Concurrencia:** Todas las operaciones se serializan con un candado (cadena de promesas): dos despachos simultáneos nunca toman el mismo box.
8. **Auditoría y reloj:** `event_id` deterministas (`ASG-<paciente>`, `DSP-<ISO>`, `LIB-<box>-<ISO>`, o el `event_id` original en los hooks). Las horas salen siempre de `Clock`.
9. **Persistencia:** Cada comando exitoso hace un único `persist()`; los hooks dejan la persistencia a la ingesta.
