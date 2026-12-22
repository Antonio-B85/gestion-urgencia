# Gestión de Urgencias — «Quién sigue y a quién se le pasó el tiempo»

![Node.js >= 22.12](https://img.shields.io/badge/Node.js-%3E%3D22.12-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-API_REST-000000?logo=fastify&logoColor=white)
![OpenAPI 3.0.3](https://img.shields.io/badge/OpenAPI-3.0.3_%7C_Swagger_UI-85EA2D?logo=swagger&logoColor=black)
![Vitest](https://img.shields.io/badge/Tests-Vitest-6E9F18?logo=vitest&logoColor=white)

Backend en **Node.js + TypeScript** para el **Desafío 5** (_Urgencia: quién sigue y a quién se le pasó
el tiempo_). Ordena la cola de un servicio de urgencia según la categoría de triage, detecta a los
pacientes que superaron su tiempo objetivo, los escala automáticamente, gestiona los boxes a través de
un sistema de camas externo poco confiable y deja una bitácora de auditoría inmutable de todo lo
ocurrido.

El sistema no tiene interfaz gráfica: se opera mediante una **API REST** documentada con
**Swagger/OpenAPI** (útil también para Postman) y un **CLI** de procesamiento por lote.

> [!NOTE]
> Todos los datos de `input/` son **100 % ficticios** (códigos `PAC-###` y `EV-####` inventados).

---

## Resumen visual de la solución

Láminas ejecutivas que sintetizan el funcionamiento clínico, la resiliencia operativa y la arquitectura interna del sistema:

### Flujo clínico y control de tiempos (`R2`, `R3`, `R4`, `R7`)

![Cómo protegemos al paciente: Prioridad y Control de Tiempos](docs/presentacion/1-flujo-clinico-y-tiempos.png)

### Continuidad operativa ante fallos de camas (`R5`, `R6`)

![Continuidad Operativa: ¿Qué pasa si falla el Sistema de Camas?](docs/presentacion/2-continuidad-operativa-camas.png)

### Anatomía del motor central, roles y auditoría

![Anatomía del Sistema: Motor Central, Roles y Auditoría](docs/presentacion/3-arquitectura-motor-y-modulos.png)

---

## El problema y arquitectura del sistema

En una urgencia llegan pacientes de forma continua. Cada uno recibe en el triage una categoría de
`C1` (más urgente) a `C5` (menos urgente), y cada categoría tiene un **tiempo objetivo** máximo de
espera hasta el inicio de la atención. El sistema debe responder en todo momento:

- **¿Quién sigue?** — una cola única (`MAIN_QUEUE`) ordenada por prioridad clínica.
- **¿A quién se le pasó el tiempo?** — quién excede su tiempo objetivo y quién debe escalar de
  categoría.

Además debe tolerar eventos repetidos y desordenados, rechazar secuencias clínicas imposibles, pedir
boxes a un sistema de camas que tarda y falla, avisar al Jefe de Turno cuando una categoría se satura
y dejar todo registrado para auditoría.

La lógica de negocio está separada en módulos con una responsabilidad cada uno. La API no contiene
reglas de negocio: valida con Zod, delega en los servicios y traduce errores tipados a códigos HTTP.
Todos los servicios se instancian en un único punto de composición
(`src/api_cli/composition.ts`), compartido por el servidor HTTP, el CLI y las pruebas de integración.

```mermaid
flowchart LR
    subgraph Clientes
        SW[Swagger UI / Postman]
        CLI[CLI procesar-lote]
    end

    subgraph API["API principal (Fastify + TypeScript) :3000"]
        R[api_cli<br/>rutas + Zod]
        ING[ingestion<br/>dedupe + orden + secuencia]
        Q[queue_engine<br/>MAIN_QUEUE R3 + escalamiento R4]
        BM[box_manager<br/>inventario de boxes]
        BA[bed_allocator<br/>conector resiliente R5/R6]
        AL[alerting<br/>saturación R7 + operativas R6]
        AU[audit<br/>audit.jsonl append-only]
        ST[storage<br/>memoria + snapshot atómico]
        DOM[domain<br/>entidades, máquina de estados, Clock]
    end

    SIM["bed_simulator<br/>servicio independiente :3001"]

    SW --> R
    CLI --> ING
    R --> ING & Q & BM & BA & AL
    R -. solo lectura .-> AU
    ING --> Q & BM & AL
    BA -- HTTP POST /asignar --> SIM
    BA --> BM
    ING & Q & BM & BA & AL --> AU
    ING & Q & BM & BA & AL --> ST
    ING & Q & BM & BA --> DOM
```

| Módulo               | Responsabilidad                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| `src/domain/`        | Esquemas Zod, máquina de estados pura, parámetros (`input/*.json`), `Clock` inyectable, rutas seguras. |
| `src/ingestion/`     | Deduplicación por `event_id`, orden cronológico determinista, validación de secuencia, carga JSONL.    |
| `src/queue_engine/`  | `MAIN_QUEUE`, orden `R3`, cálculo de espera/exceso y escalamiento automático único.                    |
| `src/box_manager/`   | Inventario de `input/boxes.json`, ocupación/liberación estricta y conflictos del replay.               |
| `src/bed_allocator/` | Cliente HTTP hacia camas (timeout, reintentos, idempotencia) y contingencia `R6`.                      |
| `src/alerting/`      | Alertas de saturación `R7` (Jefe de Turno) y alertas operativas `R6` (internas).                       |
| `src/audit/`         | Bitácora inmutable `data/audit.jsonl` y `AuditorService` de solo lectura.                              |
| `src/storage/`       | Repositorio híbrido: memoria + `data/state.snapshot.json` escrito de forma atómica.                    |
| `src/api_cli/`       | Fastify, Swagger UI, mapeo de errores y CLI.                                                           |
| `src/bed_simulator/` | Servicio independiente que simula el sistema de camas (`R5`).                                          |

---

## Arranque rápido

**Prerrequisitos:** **Node.js `>= 22.12`** y **npm** (incluido con Node.js).

```bash
git clone [https://github.com/Antonio-B85/gestion-urgencia.git](https://github.com/Antonio-B85/gestion-urgencia.git)
cd gestion-urgencia
npm install
```

### Levantar ambos servicios (dos terminales)

**Terminal 1 — simulador de camas (`:3001`)**

PowerShell:

```powershell
$env:BED_SIM_SEED = '42'; $env:BED_SIM_FAST = '1'; npm run sim:camas
```

Bash:

```bash
BED_SIM_SEED=42 BED_SIM_FAST=1 npm run sim:camas
```

**Terminal 2 — API principal (`:3000`)**

Con reloj real (retoma el estado guardado en `data/`):

```powershell
npm run dev
```

Arranque limpio con reloj manual, ideal para reproducir el día del desafío (`--clean` archiva la
sesión anterior en `data/archivo/<ISO>/`, ver detalle en **Decisiones técnicas → Auditoría inmutable** más abajo):

PowerShell:

```powershell
$env:CLOCK_MODE = 'manual'; $env:CLOCK_INICIO = '2026-12-16T06:00'; npm run dev -- --clean
```

Bash:

```bash
CLOCK_MODE=manual CLOCK_INICIO=2026-12-16T06:00 npm run dev -- --clean
```

> [!TIP]
> En PowerShell las variables `$env:` persisten en la sesión de la terminal. Para volver al reloj real ejecuta:
> `Remove-Item Env:CLOCK_MODE, Env:CLOCK_INICIO`

**Verificación rápida:** comprueba que la API responde `200 OK` y abre la documentación interactiva en <http://127.0.0.1:3000/docs>:

```bash
curl [http://127.0.0.1:3000/health](http://127.0.0.1:3000/health)
```

En `POST /api/eventos/lote` dentro de Swagger UI, elige el tipo en el selector «Request body»:
`application/json` para `{ "eventos": [...] }`, o `text/plain` / `application/x-ndjson` para pegar el
contenido de `input/eventos.jsonl` tal cual, sin convertirlo.

### CLI de procesamiento por lote y pruebas

Procesa un archivo `.jsonl` completo con el mismo pipeline que la API y emite un reporte (eventos
aceptados/duplicados/rechazados, cola final `R3`, escalamientos, boxes, alertas `R7` y métricas):

```bash
npm run procesar-lote -- --input input/eventos.jsonl --hasta 2026-12-16T12:00 --clean --json
```

Ejecutar pruebas y compuertas de calidad:

```bash
npm test
npm run typecheck && npm run lint && npm run format:check && npm run build
```

¿Necesitas consultar todos los scripts disponibles, variables de entorno o los archivos de configuración de `input/`?

<details>
<summary>⚙️ <b>Ver referencia completa de scripts, variables de entorno, CLI y archivos de <code>input/</code></b> <i>(desplegar)</i></summary>

### Scripts disponibles

| Script                  | Comando                             | Uso                                                   |
| ----------------------- | ----------------------------------- | ----------------------------------------------------- |
| `npm run dev`           | `tsx src/api_cli/main.ts`           | API principal en desarrollo.                          |
| `npm start`             | `node dist/api_cli/main.js`         | API compilada (requiere `npm run build`).             |
| `npm run sim:camas`     | `tsx src/bed_simulator/main.ts`     | Simulador de camas en desarrollo.                     |
| `npm run start:camas`   | `node dist/bed_simulator/main.js`   | Simulador compilado.                                  |
| `npm run procesar-lote` | `tsx src/api_cli/cli.ts`            | CLI de procesamiento por lote (alias: `npm run cli`). |
| `npm run build`         | `tsc -p tsconfig.build.json`        | Compila `src/` hacia `dist/`.                         |
| `npm run typecheck`     | `tsc --noEmit`                      | Verificación de tipos.                                |
| `npm run lint`          | `eslint src tests --max-warnings 0` | Análisis estático (incluye la regla de reloj).        |
| `npm run format:check`  | `prettier --check .`                | Verificación de formato.                              |
| `npm test`              | `vitest run`                        | Pruebas unitarias y de integración.                   |

### Variables de entorno

**Simulador de camas** (`src/bed_simulator/main.ts`; el resto sale de `input/sistema_camas.json`):

| Variable       | Valores     | Por defecto                                           |
| -------------- | ----------- | ----------------------------------------------------- |
| `BED_SIM_PORT` | `0`–`65535` | `3001` (`simulador.puerto`)                           |
| `BED_SIM_SEED` | entero      | derivado del reloj del sistema (se informa en el log) |
| `BED_SIM_FAST` | `0` \| `1`  | `0` (con `1`, latencias divididas por `10`)           |

**API principal** (`src/api_cli/config.ts`):

| Variable            | Valores                                        | Por defecto                 |
| ------------------- | ---------------------------------------------- | --------------------------- |
| `PORT`              | `0`–`65535`                                    | `3000`                      |
| `HOST`              | texto                                          | `127.0.0.1`                 |
| `CLOCK_MODE`        | `system` \| `manual`                           | `system`                    |
| `CLOCK_INICIO`      | `YYYY-MM-DDTHH:mm` (UTC) o ISO-8601 con zona   | — (obligatoria si `manual`) |
| `CLEAN_START`       | `true` \| `false` (equivale a `--clean`)       | `false`                     |
| `BED_SIMULATOR_URL` | URL `http`/`https`                             | `http://127.0.0.1:3001`     |
| `DATA_DIR`          | ruta relativa confinada a la raíz del proyecto | `data`                      |

### Opciones y restricciones del CLI

Opciones de `procesar-lote`: `--input <ruta>` (por defecto `input/eventos.jsonl`), `--hasta <instante>`,
`--data-dir <ruta>`, `--clean`, `--json`. Las rutas se confinan con `resolveWithin` (rechaza _path
traversal_). Código de salida `0` en éxito, `1` ante argumentos inválidos, rutas inseguras o errores
de archivo.

> [!IMPORTANT]
> **Formato de entrada del CLI:** `procesar-lote` acepta **exclusivamente archivos `.jsonl`** (un
> evento JSON por línea, como `input/eventos.jsonl`). **No admite archivos `.json` estándar**
> (`[...]` o `{ "eventos": [...] }`): cada línea se interpretaría como un evento y se reportaría
> como inválida. Para enviar JSON estándar, usa la API (`POST /api/eventos/lote`).

Las suites de integración (`tests/integration/`) levantan el simulador real en un puerto efímero con
semilla y modo rápido, reproducen `input/eventos.jsonl` y comparan contra
`input/ejemplos_aceptacion.json`.

### Archivos de configuración (`input/`)

| Archivo                     | Origen   | Contenido                                                   |
| --------------------------- | -------- | ----------------------------------------------------------- |
| `eventos.jsonl`             | Desafío  | 311 eventos de 06:00 a 18:00, con repetidos y desordenados. |
| `tiempos_objetivo.json`     | Desafío  | Tiempo objetivo por categoría (`R2`).                       |
| `ejemplos_aceptacion.json`  | Desafío  | Resultados esperados para `CA1`/`CA2` y el día completo.    |
| `sistema_camas_simulado.md` | Desafío  | Contrato de la API de camas.                                |
| `reglas_escalamiento.json`  | Proyecto | `factor_umbral: 2`, `categoria_tope: "C2"`.                 |
| `alertas_saturacion.json`   | Proyecto | Umbral, ventana de supresión y categorías `R7` por defecto. |
| `sistema_camas.json`        | Proyecto | Timeout, reintentos, puerto, latencias y tasa de fallos.    |
| `boxes.json`                | Proyecto | Inventario `BOX-1` a `BOX-8`.                               |

</details>

---

## Endpoints por rol y vista previa de Swagger UI (`/docs`)

Las rutas están agrupadas en Swagger UI por actor:

| Rol (tag Swagger)            | Método y ruta                              | Descripción                                                                                                |
| ---------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Salud**                    | `GET /health`                              | Estado, hora del `Clock`, `clock_mode` y URL del sistema de camas.                                         |
|                              | `GET /api/estado`                          | Resumen: cola por categoría, excedidos, `pendiente_de_box`, boxes y alertas.                               |
| **Triage**                   | `POST /api/eventos`                        | Ingesta de un evento: `201` aceptado, `200` duplicado (`CA3`), `422` (`CA4`).                              |
|                              | `POST /api/eventos/lote`                   | Lote JSON (`application/json`, `{ eventos: [...] }`) o JSONL crudo (`text/plain`, `application/x-ndjson`). |
| **Operador / Jefe de Turno** | `GET /api/cola`                            | Quién sigue: `MAIN_QUEUE` en orden `R3` con espera, objetivo, exceso.                                      |
|                              | `GET /api/boxes`                           | Inventario de boxes y pacientes en `pendiente_de_box`.                                                     |
|                              | `POST /api/boxes/solicitar/:pacienteId`    | Solicita box al sistema de camas (`R5`; contingencia `R6`).                                                |
|                              | `POST /api/boxes/reprocesar-pendientes`    | Reprocesa los `pendiente_de_box` en orden `R3` con su clave original.                                      |
|                              | `GET /api/alertas?canal=R7\|R6`            | Alertas de saturación `R7` y operativas `R6`, en canales separados.                                        |
|                              | `PATCH /api/alertas/config`                | Habilita/deshabilita categorías para `R7` en caliente.                                                     |
| **Auditor (solo lectura)**   | `GET /api/auditoria`                       | Lista la bitácora completa; admite filtros de manera opcional combinados (AND) y paginación.               |
|                              | `GET /api/auditoria/pacientes/:pacienteId` | Línea de tiempo inmutable de un paciente.                                                                  |
|                              | `GET /api/auditoria/eventos/:eventId`      | Registros de un `event_id` (original, duplicados, rechazos).                                               |
|                              | `GET /api/auditoria/metricas`              | Conteos por acción, escalamientos, camas/`R6` e ingesta.                                                   |
| **Simulación**               | `POST /api/simulacion/avanzar-tiempo`      | Avanza el `ManualClock` (`{ minutos }` o `{ hasta }`); `409` con reloj real.                               |

Además: `GET /openapi.json` (especificación OpenAPI 3.0.3) y `GET /docs` (Swagger UI).

> [!NOTE]
> **Formatos del lote web:** `POST /api/eventos/lote` acepta tanto **JSON** (`application/json`,
> `{ "eventos": [...] }`) como **JSONL crudo** (`text/plain` o `application/x-ndjson`, un evento
> JSON por línea). Ambos pasan por la misma validación Zod e ingesta; una línea JSONL mal formada
> responde `400` con su número de línea y un cuerpo sobre 256 KiB responde `413`.

El plugin del **Auditor** recibe únicamente `AuditorService` (contrato `ReadOnlyAuditLog`) y solo
registra rutas `GET`: no tiene acceso al logger que escribe ni al repositorio
(`tests/unit/api_cli/auditoria-solo-lectura.test.ts`).

**Códigos HTTP:** `400` validación Zod / propiedades desconocidas · `404` recurso inexistente ·
`409` operación incompatible con el modo de reloj · `422` regla clínica o secuencia inválida ·
`500` error inesperado sanitizado (sin _stack traces_ ni rutas internas).

### Capturas principales de operación

![Vista general de Swagger UI — Salud, Triage y Operador / Jefe de Turno](docs/img/api_1.jpg)
_Encabezado de Swagger UI (OpenAPI 3.0.3) y primeros grupos operativos: Salud, Triage y el inicio de Operador / Jefe de Turno._

![Respuesta consolidada de la ingesta por lote](docs/img/api_carga_lote_3.jpg)
_Respuesta `200 OK` de `POST /api/eventos/lote` con el resumen consolidado: 298 eventos aceptados, 9 duplicados ignorados por idempotencia (`CA3`), 4 secuencias clínicas inválidas rechazadas (`CA4`) y 1 alerta de saturación emitida (`R7`)._

![Respuesta de MAIN_QUEUE ordenada por prioridad R3](docs/img/api_cola_3.jpg)
_Respuesta `200 OK` de `GET /api/cola` con los 46 pacientes activos ordenados por categoría efectiva y tiempo de espera (`R3`), detallando el tiempo objetivo y si existe exceso o escalamiento._

![Registros devueltos por la bitácora de auditoría](docs/img/api_auditoria_3.jpg)
_Respuesta `200 OK` de `GET /api/auditoria?limit=50` devolviendo la secuencia cronológica de eventos auditados en `audit.jsonl`._

¿Quieres revisar todas las pantallas del flujo completo de prueba en Swagger UI?

<details>
<summary>📸 <b>Ver flujo completo paso a paso en Swagger UI (12 capturas en secuencia)</b> <i>(desplegar)</i></summary>

#### 1. Vista general de la API por roles

![Vista general de Swagger UI — Salud, Triage y Operador / Jefe de Turno](docs/img/api_1.jpg)
_Encabezado de Swagger UI (OpenAPI 3.0.3) y primeros grupos operativos: Salud, Triage y el inicio de Operador / Jefe de Turno._

![Vista general de Swagger UI — Endpoints de Operador / Jefe de Turno](docs/img/api_2.jpg)
_Detalle completo de los endpoints del módulo Operador / Jefe de Turno (`R3`, gestión de boxes `R5`/`R6` y alertas `R7`)._

![Vista general de Swagger UI — Auditor (Solo Lectura) y Simulación](docs/img/api_3.jpg)
_Secciones finales de la API: Auditor (Solo Lectura) con consultas `GET` sobre la bitácora inmutable y Simulación (`ManualClock`)._

#### 2. Ingesta masiva de eventos (`POST /api/eventos/lote`)

![Endpoint POST /api/eventos/lote en la sección Triage](docs/img/api_carga_lote_1.jpg)
_Sección Triage en Swagger UI destacando el endpoint `POST /api/eventos/lote` para procesamiento masivo._

![Carga de lote JSONL crudo en Swagger UI](docs/img/api_carga_lote_2.jpg)
_Petición en `POST /api/eventos/lote` recibiendo el contenido crudo de `input/eventos.jsonl` en formato `text/plain`._

![Respuesta consolidada de la ingesta por lote](docs/img/api_carga_lote_3.jpg)
_Respuesta `200 OK` del servidor con el resumen consolidado del lote: 298 eventos aceptados, 9 duplicados ignorados por idempotencia (`CA3`), 4 secuencias clínicas inválidas rechazadas (`CA4`) y 1 alerta de saturación emitida (`R7`)._

#### 3. Consulta de prioridad de cola (`GET /api/cola`)

![Endpoint de consulta de cola en el rol Operador / Jefe de Turno](docs/img/api_cola_1.jpg)
_Panel del Operador / Jefe de Turno en Swagger UI destacando el endpoint `GET /api/cola` para consultar el orden de atención (`MAIN_QUEUE`)._

![Detalle de ejecución de GET /api/cola en Swagger UI](docs/img/api_cola_2.jpg)
_Vista desplegada de `GET /api/cola` lista para ejecutar la consulta de prioridad clínica sin parámetros adicionales._

![Respuesta de MAIN_QUEUE ordenada por prioridad R3](docs/img/api_cola_3.jpg)
_Respuesta `200 OK` de `GET /api/cola` con los 46 pacientes activos ordenados por categoría efectiva y tiempo de espera (`R3`), detallando el tiempo objetivo y si existe exceso o escalamiento._

#### 4. Consulta de Auditoría de bitácora inmutable (`GET /api/auditoria`)

![Endpoints de solo lectura del rol Auditor](docs/img/api_auditoria_1.jpg)
_Sección Auditor (Solo Lectura) en Swagger UI, mostrando las rutas `GET` disponibles sobre la bitácora inmutable._

![Filtros de consulta de GET /api/auditoria en Swagger UI](docs/img/api_auditoria_2.jpg)
_Vista desplegada de `GET /api/auditoria` con sus filtros opcionales combinables (`AND`) para auditar eventos, acciones o pacientes._

![Registros devueltos por la bitácora de auditoría](docs/img/api_auditoria_3.jpg)
_Respuesta `200 OK` de `GET /api/auditoria?limit=50` sin filtros adicionales, devolviendo la secuencia cronológica de eventos auditados en `audit.jsonl`._

</details>

---

## Detalle técnico y especificaciones

Haz clic en cada bloque para desplegar la documentación técnica detallada:

---

<details>
<summary>🔄 <b>Ver modelo de estados del paciente y validación de secuencia (<code>CA4</code>)</b> <i>(desplegar)</i></summary>

```mermaid
stateDiagram-v2
    [*] --> en_espera: llegada
    en_espera --> en_espera: triage (asigna categoría C1–C5)
    en_espera --> pendiente_de_box: solicitud de box al sistema de camas
    pendiente_de_box --> en_atencion: camas confirma box (R5 / CA5)
    pendiente_de_box --> pendiente_de_box: reintentos agotados (contingencia R6 / CA6)
    en_espera --> en_atencion: inicio_atencion (box informado en el evento)
    en_atencion --> de_alta: alta | hospitalizacion
    de_alta --> [*]
```

| Estado             | Significado                                                                              | Entra por                                                   | Sale por                                                     |
| ------------------ | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| `en_espera`        | En `MAIN_QUEUE`. Tras el triage tiene categoría y corre su espera.                       | `llegada`; `triage` mantiene el estado y fija la categoría. | `inicio_atencion` o solicitud de box.                        |
| `pendiente_de_box` | Box en trámite ante el sistema de camas. **Sigue en `MAIN_QUEUE`** con su posición `R3`. | `POST /api/boxes/solicitar/:pacienteId`.                    | Confirmación del sistema de camas (directa o por reproceso). |
| `en_atencion`      | Atendido en un box (ocupado en el inventario).                                           | `inicio_atencion` o confirmación de camas.                  | `alta` u `hospitalizacion` (libera el box).                  |
| `de_alta`          | Terminal. Registra `tipo_egreso` (`alta` / `hospitalizacion`).                           | Egreso.                                                     | — (todo evento posterior se rechaza).                        |

### Validación de secuencia (`CA4`)

Las transiciones son funciones puras (`src/domain/state-machine/transiciones.ts`) que nunca mutan al
paciente: devuelven el nuevo estado o un rechazo tipado (`DomainTransitionError`). Ante un rechazo,
el paciente **no cambia**, el `event_id` queda marcado como procesado (para no reintentarlo en bucle),
se audita como `EVENTO_RECHAZADO` y la API responde **`422`**.

| Motivo                 | Caso                                                                  |
| ---------------------- | --------------------------------------------------------------------- |
| `PACIENTE_INEXISTENTE` | Evento distinto de `llegada` para un paciente que no llegó.           |
| `LLEGADA_DUPLICADA`    | Segunda `llegada` del mismo paciente.                                 |
| `TRIAGE_REPETIDO`      | Triage sobre un paciente ya triado.                                   |
| `SIN_TRIAGE`           | `inicio_atencion`, egreso o solicitud de box sin triage previo.       |
| `SIN_ATENCION`         | `alta`/`hospitalizacion` sin haber estado `en_atencion`.              |
| `ATENCION_DUPLICADA`   | Inicio de atención sobre un paciente ya en atención.                  |
| `BOX_YA_SOLICITADO`    | Segunda solicitud de box mientras la primera está en trámite.         |
| `BOX_EN_TRAMITE`       | Asignación local a un paciente cuyo box gestiona el sistema de camas. |
| `SIN_SOLICITUD_BOX`    | Confirmación/reversión de box sin solicitud en curso.                 |
| `PACIENTE_DE_ALTA`     | Cualquier evento posterior al egreso.                                 |
| `FECHA_ANTERIOR`       | Evento con fecha anterior al último evento aplicado al paciente.      |

Las operaciones de box tienen sus propios rechazos (`BOX_INEXISTENTE`, `BOX_OCUPADO`, `BOX_YA_LIBRE`,
`BOX_DE_OTRO_PACIENTE`, `PACIENTE_NO_EN_COLA`, `SIN_BOX_LIBRE`, `COLA_VACIA`), también auditados.

### Comportamiento ante fallos del sistema de camas

1. El paciente pasa `en_espera → pendiente_de_box`; el cambio se audita (`BOX_SOLICITADO`) y se
   persiste **antes** de llamar a la red.
2. El conector llama a `POST /asignar` con la clave `CAMA-<pacienteId>`.
3. **Éxito:** `pendiente_de_box → en_atencion` con el box recibido, sincronizado en `BoxManager`.
4. **Reintentos agotados:** el paciente **permanece en `pendiente_de_box`** dentro de `MAIN_QUEUE`,
   se audita `BOX_FALLIDO` con nota `R6_CONTINGENCIA` y métricas, y se emite la alerta operativa
   `R6`. La respuesta HTTP es `200` con `resultado: "contingencia"`.

</details>

---

<details>
<summary>📐 <b>Ver decisiones técnicas, reglas de negocio (<code>R1</code>–<code>R7</code>) y criterios (<code>CA1</code>–<code>CA6</code>)</b> <i>(desplegar)</i></summary>

### Reglas y criterios de aceptación

| Regla | Descripción                                                                                                                     | Implementación                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `R1`  | Idempotencia: un `event_id` se procesa una sola vez.                                                                            | `src/ingestion/`, `IStateRepository`         |
| `R2`  | Tiempos objetivo desde el triage hasta el inicio de atención: `C1` 0 (inmediato), `C2` 10, `C3` 60, `C4` 120, `C5` 240 minutos. | `input/tiempos_objetivo.json`, `src/domain/` |
| `R3`  | Orden de `MAIN_QUEUE`: categoría efectiva ascendente; a igual categoría, mayor espera primero.                                  | `src/queue_engine/priority.ts`               |
| `R4`  | Tiempo excedido y escalamiento automático único (+1 nivel) al superar 2× el objetivo.                                           | `src/queue_engine/escalation.ts`             |
| `R5`  | Sistema de camas: timeout 3 s, hasta 2 reintentos, misma clave, sin doble asignación.                                           | `src/bed_allocator/`, `src/bed_simulator/`   |
| `R6`  | Contingencia: si camas no responde, `pendiente_de_box` en cola + alerta operativa interna.                                      | `src/bed_allocator/`, `src/alerting/`        |
| `R7`  | Alerta de saturación al Jefe de Turno por categoría, máximo una por hora.                                                       | `src/alerting/`                              |

| Criterio | Qué verifica                                                                               | Pruebas principales                                             |
| -------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `CA1`    | Orden exacto de la cola (`R3`).                                                            | `queue_engine/priority`, `domain/acceptance-replay`, `api-rest` |
| `CA2`    | Escalamiento de un solo nivel, una sola vez, auditado.                                     | `queue_engine/escalation`, `avance-tiempo`, `api-rest`          |
| `CA3`    | Duplicados ignorados sin mutar estado y trazables.                                         | `ingestion/ingestion-service`, `replay-eventos`, `api-rest`     |
| `CA4`    | Secuencias inválidas rechazadas (`422`) y auditadas.                                       | `domain/state-machine`, `box_manager`, `api-rest`               |
| `CA5`    | Camas falla 2 veces y funciona al 3.º intento: un único box asignado.                      | `ciclo-bed-allocator`, `api-rest`                               |
| `CA6`    | Camas caído: `pendiente_de_box` conserva prioridad, alerta `R6`, reproceso sin duplicados. | `ciclo-bed-allocator`, `api-rest`                               |

### Asignación de boxes: solicitud explícita, prioridad garantizada por la cola

La asignación **no se dispara sola** al ingresar eventos ni al liberarse un box. El flujo real es:

- **Eventos clínicos (`inicio_atencion`)**: el evento trae el box usado. `BoxManager.onEventoAceptado`
  marca ese box como ocupado; si ya estaba ocupado por otra persona (datos reales inconsistentes),
  se audita como `BOX_CONFLICTO` sin rechazar el evento clínico. `alta`/`hospitalizacion` liberan el
  box (`BOX_LIBERADO`), pero no despachan automáticamente al siguiente.
- **Sistema de camas**: el Jefe de Turno pide box para un paciente con
  `POST /api/boxes/solicitar/:pacienteId`; `GET /api/cola` le indica quién sigue según `R3`.
- **Reproceso**: `POST /api/boxes/reprocesar-pendientes` toma la cola en el orden exacto de `R3`,
  procesa solo los `pendiente_de_box` y **se detiene ante la primera contingencia**, para no saltarse
  a un paciente más prioritario.

**Por qué no hay doble asignación:** `BoxManager` serializa sus comandos con un candado exclusivo; la
máquina de estados impide atender dos veces (`ATENCION_DUPLICADA`) o asignar localmente un box que
está en trámite remoto (`BOX_EN_TRAMITE`); y el sistema de camas es idempotente por clave
(`CAMA-<pacienteId>`).

> [!NOTE]
> `BoxManager.despacharSiguiente()` (primer paciente `en_espera` según `R3` → primer box libre)
> existe y está probado en `tests/unit/box_manager/`, pero hoy **no está expuesto** en la API ni
> conectado a la ingesta. Es el punto de extensión natural para un despacho automático.

### Priorización y escalamiento (`R2`–`R4`, `CA1`–`CA2`)

- **Orden `R3`:** categoría efectiva ascendente (`C1` primero); a igual categoría, `triage_at` más
  antiguo primero (mayor espera). `llegada_at` y `paciente_id` solo desempatan de forma determinista.
- **Espera y exceso:** se miden desde el triage con el `Clock` inyectado contra
  `input/tiempos_objetivo.json`. `GET /api/cola` devuelve `tiempo_espera_minutos`,
  `tiempo_objetivo_minutos`, `excedido` y `escalado` para cada paciente.
- **Escalamiento automático único (`R4`):** cuando la espera supera `factor_umbral × objetivo`
  (`2×`, en `input/reglas_escalamiento.json`), el paciente sube **un nivel, una sola vez**. La
  categoría más urgente alcanzable es `C2` (`categoria_tope`), así que `C1` y `C2` no escalan. Se
  audita como `ESCALAMIENTO` con un motivo legible, por ejemplo
  `escalada de C4 a C3: espera 245 min > 2 x 120 min`.
- Se evalúa tras cada ingesta y al avanzar el reloj (`POST /api/simulacion/avanzar-tiempo`).

Ejemplo de `CA1`/`CA2` (`ejemplos_aceptacion.json`, corte 11:05): la cola esperada es
`PAC-103` (C2) → `PAC-104` (C4 escalado a C3, mayor espera) → `PAC-101` (C3) → `PAC-102` (C4).

### Idempotencia (`R1`, `CA3`)

- **Eventos clínicos:** antes de aplicar un evento se consulta si su `event_id` ya fue procesado. Un
  duplicado no muta estado, se audita como `EVENTO_DUPLICADO` y la API responde `200` con
  `duplicado: true`. El `event_id` también se marca procesado si el evento fue rechazado.
- **Eventos desordenados:** el lote (`POST /api/eventos/lote` y el CLI) se ordena cronológicamente
  de forma determinista antes de aplicarse. Un evento individual con fecha anterior al último evento
  del paciente se rechaza como `FECHA_ANTERIOR`.
- **Boxes:** cada paciente usa siempre la misma clave `CAMA-<pacienteId>` en cada reintento, reproceso
  y reinicio, sin estado adicional que persistir. El simulador devuelve el mismo box para una clave ya
  vista y responde `409 CLAVE_EN_CONFLICTO` si otra persona intenta usar esa clave.

Resultado verificado al procesar el día hasta las 12:00: 161 eventos, 5 duplicados ignorados y los
rechazos `EV-9001`, `EV-9003`, `EV-9004` y `EV-0111`, tal como indica `ejemplos_aceptacion.json`.

### Resiliencia y contingencias (`R5`, `R6`, `CA5`, `CA6`)

- **Timeout de 3 s por intento** (`conector.timeout_ms: 3000`) y **hasta 2 reintentos**
  (`reintentos_max: 2`, máximo 3 intentos) ante `HTTP 503`, timeout o error de red. Los errores
  `4xx` nunca se reintentan. Todos los intentos usan la misma clave.
- **`CA5`:** si el sistema falla dos veces y responde al tercer intento, el box queda asignado una
  sola vez, tanto en `GET /estado` del simulador como en el repositorio local.
- **`CA6` / `R6`:** si se agotan los reintentos, el paciente queda en `pendiente_de_box` sin perder su
  posición `R3`, se registran `BOX_FALLIDO` (nota `R6_CONTINGENCIA`) con las métricas de intentos y
  tiempos, y se emite una alerta **operativa interna** (`GET /api/alertas?canal=R6`), separada de las
  alertas de saturación del Jefe de Turno.

**Caída prolongada del sistema de camas en turno nocturno.** Cada solicitud termina en contingencia
en unos 9 s como máximo (3 intentos × 3 s): el servicio sigue respondiendo y nadie queda bloqueado. Los
pacientes afectados se acumulan en `pendiente_de_box`, visibles en `GET /api/boxes` y en su lugar de
`GET /api/cola`; siguen acumulando espera y pueden escalar como cualquier otro paciente. El estado se
persiste en cada paso, de modo que un reinicio del servidor no pierde nada. Cuando el sistema de camas
vuelve, `POST /api/boxes/reprocesar-pendientes` los procesa en orden de prioridad con su clave
original (si camas ya había asignado un box antes de caerse, devuelve ese mismo box) y se detiene en
la primera nueva falla para no alterar el orden.

### Alertas de saturación (`R7`)

- Se alerta cuando una categoría habilitada tiene **al menos `umbral_pacientes`** esperando en
  `MAIN_QUEUE` (por defecto **5**, categoría habilitada por defecto **`C3`**), contando con la
  categoría vigente **después del escalamiento**.
- Máximo **una alerta por categoría cada `ventana_supresion_minutos`** (60 min); el control de la
  última alerta se persiste, por lo que sobrevive a un reinicio.
- Se evalúa tras cada ingesta y tras escalamientos por avance de reloj.
- Configuración en caliente con `PATCH /api/alertas/config`, con `{ "categoria": "C2", "habilitada": true }`
  o `{ "categorias_habilitadas": ["C2", "C3"] }`. Al habilitar una categoría se reevalúa de inmediato.

### Auditoría inmutable (`audit.jsonl`)

- **Append-only:** la única escritura es `FileAuditLogger.append` (`fs.appendFile` con `flag: 'a'`,
  una línea JSON por registro, serializada). No existen operaciones de edición ni de borrado.
- **Esquema validado con Zod al escribir y al leer:**
  `{ timestamp, operator_id, event_id, queue, action, details: { box?, assigned?, presencenot?, new_state?, notes? } }`.
- **Acciones registradas:** `EVENTO_ACEPTADO`, `EVENTO_DUPLICADO`, `EVENTO_RECHAZADO`, `ESCALAMIENTO`,
  `BOX_SOLICITADO`, `BOX_ASIGNADO`, `BOX_CONFLICTO`, `BOX_FALLIDO` (con métricas de intentos y
  contingencia `R6`), `BOX_RECHAZADO`, `BOX_LIBERADO` y `ALERTA_SATURACION`.
- **Lectura tolerante** para el Auditor: las líneas corruptas se omiten y se informan en
  `lineas_corruptas`, sin interrumpir la consulta.
- **Archivado al reiniciar con `--clean`:** `data/state.snapshot.json` y `data/audit.jsonl` se
  **mueven** (`fs.rename`) a `data/archivo/<ISO>/`. Nunca se truncan ni se borran.

![Esquema del módulo de auditoría inmutable](docs/img/diagrama_modulo_auditoria.jpg)

### Determinismo, seguridad y calidad

- **Reloj inyectable:** la lógica de negocio usa siempre `Clock` (`SystemClock` o `ManualClock`);
  `new Date()` y `Date.now()` están prohibidos en ella y ESLint lo verifica.
- **Validación en fronteras con Zod:** archivos de `input/`, `body`/`query`/`params` HTTP
  (`z.strictObject`: propiedades desconocidas → `400`) y respuestas del sistema de camas.
- **Límites de cuerpo:** 16 KiB para comandos y 256 KiB para lotes de eventos (`BODY_LIMIT_LOTE`).
- **Rutas confinadas** con `resolveWithin` (`path.resolve`) contra _path traversal_.
- **Persistencia atómica:** el snapshot se escribe en un archivo temporal y luego se renombra.
- **TypeScript estricto** (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), sin
  `any` ni `@ts-ignore`; dependencias mínimas (`fastify`, `@fastify/swagger`,
  `@fastify/swagger-ui`, `zod`).

![Funcionamiento del modo simulación con ManualClock](docs/img/diagrama_modulo_simulacion.jpg)

</details>

---

<details>
<summary>🛏️ <b>Ver contrato del simulador de camas (<code>src/bed_simulator/</code>)</b> <i>(desplegar)</i></summary>

Servicio HTTP independiente (Fastify, `127.0.0.1:3001` por defecto) que cumple el contrato de
`input/sistema_camas_simulado.md`.

### `POST /asignar`

```json
{ "paciente_id": "PAC-201", "clave": "CAMA-PAC-201" }
```

Respuesta `200`:

```json
{ "paciente_id": "PAC-201", "box": "BOX-3" }
```

| Código | Caso                                                                    |
| ------ | ----------------------------------------------------------------------- |
| `200`  | Box asignado, o el mismo box si la clave ya era de ese paciente.        |
| `400`  | Cuerpo inválido (`SOLICITUD_INVALIDA`).                                 |
| `409`  | `CLAVE_EN_CONFLICTO` (clave usada por otro paciente) o `SIN_BOX_LIBRE`. |
| `413`  | Cuerpo mayor a `body_limit_bytes` (16384).                              |
| `503`  | Falla simulada (`NO_DISPONIBLE`).                                       |

Una clave ya vista responde de inmediato con su box, sin consumir latencia ni fallas.

### `GET /estado`

Devuelve `asignaciones`, `boxes_libres`, `total_solicitudes` y `total_fallos`. Sirve para comprobar
que nadie tiene dos boxes.

### Comportamiento simulado

- **Latencia:** entre `0` y `6000 ms` por solicitud nueva (`latencia_min_ms` / `latencia_max_ms`).
  Con latencias sobre 3 s, el conector agota su timeout.
- **Fallas deterministas:** en cada ventana de **5** solicitudes, exactamente **una** falla con
  `HTTP 503` (`fallos.uno_de_cada: 5`). La posición de la falla dentro de la ventana y las latencias
  las elige el PRNG **`mulberry32`**, sembrado con `BED_SIM_SEED`: la misma semilla reproduce la misma
  secuencia.
- **Modo rápido:** `BED_SIM_FAST=1` divide las latencias por `factor_modo_rapido` (10).
- **Controles para pruebas** (solo programáticos, no expuestos por HTTP): `forzarFallas(n)`,
  `forzarLatencia(ms, n)`, `forzarSecuencia(pasos)`, `forzarCaida(activa)` y `restablecer()`, usados
  para escenificar `CA5` y `CA6` de forma determinista.

</details>

---

<details>
<summary>🤖 <b>Ver uso de inteligencia artificial en el desarrollo y compuertas de calidad</b> <i>(desplegar)</i></summary>

La IA se usó como herramienta de ingeniería dentro de un proceso gobernado de principio a fin por
una persona, articulado en **tres etapas** y con cierre validado fase por fase antes de cada
entrega en GitHub.

### Flujo de trabajo en tres etapas

1. **Análisis, arquitectura y borrador de planes (Humano + Gemini):** Antes de escribir código se
   trabajó con **Gemini** para descomponer el problema, auditar los datos de `input/`
   (`eventos.jsonl` y `ejemplos_aceptacion.json`), externalizar las reglas del negocio en archivos
   de configuración validados (`reglas_escalamiento.json`, `alertas_saturacion.json`,
   `sistema_camas.json`, `boxes.json`), diseñar la arquitectura modular y redactar las
   especificaciones incrementales en `specs/` (`fase-0-setup.md`, `fase-1-domain-audit.md`,
   `fase-2-ingestion-queue.md`, `fase-3-box-management.md`, `fase-4-bed-allocator.md`,
   `fase-5-alerting.md`, `fase-6-audit.md` y `fase-7-api-cli.md`) junto con las reglas de
   arquitectura y seguridad por módulo (`.claude/rules/*.md`).
2. **Revisión y ajuste manual de especificaciones (Humano):** Cada plan y archivo de reglas
   generado en la etapa anterior fue auditado a mano antes de aprobarlo, corrigiendo omisiones y
   ajustando casos borde donde el planteamiento inicial se quedaba corto. Ninguna especificación
   pasó a desarrollo sin validación previa.
3. **Implementación incremental fase por fase (Claude Code + Humano + Gemini):** Con los contratos
   cerrados, se entregó a **Claude Code** una especificación a la vez siguiendo la secuencia de
   `specs/`, acompañada de las reglas en `CLAUDE.md` y `.claude/rules/*.md`. Antes de modificar
   archivos, Claude Code debía presentar un plan técnico de implementación que pasaba por una
   auditoría cruzada entre el humano y **Gemini** hasta recibir aprobación explícita. Recién
   entonces se escribía el código y las pruebas en TypeScript y Vitest, contrastando también cada
   entrega y este `README.md` con Gemini para evitar desviaciones respecto a las reglas de negocio.

### Cierre y validación por fase antes de publicar en GitHub

Ninguna fase se dio por terminada solo con la salida de la IA. Antes de hacer `commit` y `push`
de cada etapa:

- **Compuertas automáticas de calidad y ciberseguridad:** ejecución de `typecheck`, `eslint` (con
  reglas estrictas de calidad y prohibición de `new Date()`/`Date.now()` en dominio), `prettier`,
  `build` y suites de Vitest (`CA1`–`CA6`), incluyendo pruebas específicas de seguridad
  (validación estricta con `z.strictObject`, confinamiento de rutas con `resolveWithin` contra
  _path traversal_, validación anti-SSRF en el conector de camas, `bodyLimit` acotado,
  aislamiento de solo lectura del Auditor y errores HTTP sanitizados).
- **Validación manual progresiva:** en las primeras fases (`fase-0` a `fase-3`), antes de existir
  la capa HTTP de la API, se probaron los flujos de cada módulo de forma individual; en las fases
  intermedias (`fase-4` a `fase-6`) se validaron flujos integrados con el simulador de camas,
  alertas y auditoría; y en `fase-7` se probaron todos los _endpoints_ REST desde Swagger UI
  (`/docs`) y el CLI.
- **Ajuste continuo:** corrección de cualquier discrepancia detectada entre las especificaciones
  iniciales y el comportamiento real del sistema.

</details>

---

## Estructura del repositorio

```text
gestion-urgencia/
├── input/            # Datos y configuración (ficticios)
├── data/             # audit.jsonl, state.snapshot.json y archivo/<ISO>/ (generado)
├── docs/
│   ├── img/          # Diagramas técnicos y capturas de Swagger UI
│   └── presentacion/ # Láminas resumen de flujo operativo y arquitectura
├── specs/            # Especificaciones por fase (fase-0 … fase-7)
├── .claude/rules/    # Reglas de arquitectura y seguridad por módulo
├── src/
│   ├── domain/       ├── ingestion/     ├── queue_engine/   ├── box_manager/
│   ├── bed_allocator/├── alerting/      ├── audit/          ├── storage/
│   ├── api_cli/      └── bed_simulator/
├── tests/
│   ├── unit/         # Pruebas por módulo
│   └── integration/  # Replay del día, API REST, reinicio, CLI y ciclo de camas
├── CLAUDE.md         # Reglas globales del proyecto
└── package.json
```