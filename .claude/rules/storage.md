---
paths:
  - "src/storage/**"
  - "tests/unit/storage/**"
---
# Reglas del Módulo de Persistencia Híbrida

1. **Contrato desacoplado:** Exponer una interfaz `IStateRepository` para desacoplar el motor de cola de los detalles de disco.
2. **Estructuras en RAM:** Mantener acceso $O(1)$ para pacientes activos (`Map<string, Paciente>`), índice de eventos procesados para idempotencia (`Set<string>`) y registro de última alerta enviada por categoría (`Map<Categoria, string>`).
3. **Escritura atómica:** Persistir primero en `data/state.snapshot.json.tmp` y reemplazar atómicamente mediante `fs.rename` hacia `data/state.snapshot.json`.
4. **Recuperación controlada:** Hidratar el estado desde `state.snapshot.json` validándolo con Zod al iniciar (o arrancar limpio si no existe).
5. **Snapshot v2 (boxes):** Incluye `boxes: BoxState[]` (`Map<string, BoxState>` en RAM). El esquema exige ids únicos y que cada box ocupado apunte a un paciente `en_atencion` en ese box. Un snapshot v1 se migra reconstruyendo la ocupación desde los pacientes `en_atencion` (gana el `atencion_at` más reciente).