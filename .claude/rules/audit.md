---
paths:
  - "src/audit/**"
  - "tests/unit/audit/**"
---
# Reglas del Módulo de Auditoría

1. **Inmutabilidad (`append-only`):** Prohibido sobrescribir, truncar o eliminar registros existentes en `audit.jsonl`. Toda escritura usa `fs.appendFile` añadiendo una línea JSON válida terminada en `\n`.
2. **Esquema único obligatorio:** Validar cada entrada con Zod respetando exactamente la estructura:
   `{ timestamp, operator_id, event_id, queue, action, details }`
   donde `details` incluye `{ box?, assigned?, presencenot?, new_state?, notes? }`.
3. **Lectura segura para Auditor:** Proveer consulta de solo lectura con filtros opcionales (`event_id`, `action`, `notes`) tolerante a archivo inexistente o vacío en el primer arranque.
4. **Confinamiento de ruta:** Validar con `path.resolve` que el archivo de bitácora resida estrictamente dentro de `data/`.