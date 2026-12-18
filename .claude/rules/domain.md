---
paths:
  - "src/domain/**"
  - "tests/unit/domain/**"
---
# Reglas del Módulo de Dominio

1. **Pureza total:** Prohibido importar módulos de red (`http`, `fastify`) o dependencias de `api_cli` / `bed_simulator`.
2. **Reloj inyectable (`Clock`):** Toda operación temporal recibe `Clock` (`now(): Date`). Solo `SystemClock` en `src/domain/clock/` puede instanciar `new Date()`.
3. **Parámetros dinámicos:** Los tiempos objetivo por categoría (`C1`–`C5`) se leen y validan desde `input/tiempos_objetivo.json` mediante Zod; prohibido hardcodear minutos.
4. **Máquina de estados clínica (`CA4`):** Validar estrictamente el ciclo de vida del paciente. Rechazar con error tipado de dominio (`DomainTransitionError`) cualquier evento fuera de secuencia (ej. `alta` o `inicio_atencion` sin `triage` previo, o eventos posteriores a pasar a `de_alta`).
5. **Seguridad de rutas:** Al cargar archivos desde `input/`, validar con `path.resolve` que la ruta final permanezca confinada dentro de `input/`.