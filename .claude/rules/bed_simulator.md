---
paths:
  - "src/bed_simulator/**"
  - "tests/unit/bed_simulator/**"
---
# Reglas del Simulador de Camas (`R5`)

1. **Contrato (`input/sistema_camas_simulado.md`):** `POST /asignar` recibe `{ paciente_id, clave }` y responde `{ paciente_id, box }`. `GET /estado` lista asignaciones, boxes libres y contadores para comprobar que nadie tiene dos boxes.
2. **Servicio independiente:** `main.ts` lee `input/sistema_camas.json` e `input/boxes.json` con `resolveWithin`, escucha en `127.0.0.1` y en `simulador.puerto` (**3001**). Overrides por entorno validados con Zod: `BED_SIM_PORT`, `BED_SIM_SEED`, `BED_SIM_FAST`. En pruebas se usa `crearSimuladorCamas` y `listen({ port: 0 })`.
3. **Idempotencia y unicidad:** Clave ya vista con el mismo paciente → mismo box de inmediato (sin latencia ni sorteo). Clave reutilizada con otro paciente → `409 CLAVE_EN_CONFLICTO`. Un paciente con otra clave recibe el box que ya tenía. Sin box libre → `409 SIN_BOX_LIBRE`.
4. **Fallas deterministas:** `PlanDeFallas` (PRNG `mulberry32` con `seed`) hace fallar con `503` **exactamente una** solicitud por ventana de `fallos.uno_de_cada` (5). Latencia uniforme en `[latencia_min_ms, latencia_max_ms]` (0–6000 ms), dividida por `factor_modo_rapido` (10) con `fastMode`.
5. **Modos forzados (pruebas `CA5` / `CA6`):** `forzarFallas(n)`, `forzarLatencia(ms, n)` (sin dividir), `forzarCaida(on)`, `restablecer()`. Tienen prioridad sobre el sorteo.
6. **Abortos y cierre:** Cada `setTimeout` de latencia se rastrea. Si el cliente corta la conexión, se cancela y **no se confirma** la asignación. `close()` y el hook `preClose` cancelan todos los temporizadores en vuelo (responden `503`) para no dejar handles abiertos.
7. **Seguridad HTTP:** Cuerpos validados con `z.strictObject` (identificadores acotados), `bodyLimit` de `body_limit_bytes` (16 KiB, `413`). Los errores responden `{ codigo, mensaje }` genéricos y nunca exponen stack ni detalles internos.
8. **Reloj:** `asignado_at` sale del `Clock` inyectado; prohibido `new Date()` / `Date.now()`.
