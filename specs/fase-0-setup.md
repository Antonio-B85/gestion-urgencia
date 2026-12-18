# Especificación Fase 0: Inicialización, Calidad y Estructura Modular

## Objetivo
Preparar la base del repositorio en Node.js + TypeScript con configuración estricta, herramientas de calidad/seguridad y el árbol de carpetas vacío (con sus archivos `CLAUDE.md` por módulo aún pendientes de poblar).

## Entregables Requeridos
1. **`package.json`:**
   - Dependencias de producción: `fastify`, `@fastify/swagger`, `@fastify/swagger-ui`, `zod`.
   - Dependencias de desarrollo: `typescript`, `@types/node`, `tsx`, `vitest`, `eslint`, `@typescript-eslint/parser`, `@typescript-eslint/eslint-plugin`, `prettier`.
   - Scripts mínimos: `build` (`tsc`), `test` (`vitest run`), `lint` (`eslint src tests`), `typecheck` (`tsc --noEmit`).
2. **`tsconfig.json`:**
   - Target `ES2022`, módulo `NodeNext`, `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, salida en `dist/`.
3. **Configuración de ESLint y Prettier:**
   - Reglas estrictas prohibiendo `any` explícito, variables sin usar y promesas sin manejar (`no-floating-promises`).
4. **Estructura de directorios:**
   - Crear carpetas vacías (con `.gitkeep`):
     `src/domain`, `src/ingestion`, `src/queue_engine`, `src/bed_allocator`, `src/alerting`, `src/audit`, `src/storage`, `src/api_cli`, `src/bed_simulator`, `tests/unit`, `tests/integration`, `data`, `specs`.
   - Verificar que `input/` conserve los archivos originales del desafío sin modificarlos.
5. **`.gitignore`:**
   - Ignorar `node_modules/`, `dist/`, `coverage/`, `data/*.tmp`, `data/state.snapshot.json`, `data/audit.jsonl`, `.env`.

## Criterios de Verificación de Fase 0
- `npm run typecheck` y `npm run lint` pasan con 0 errores y 0 advertencias.
- `npm test` ejecuta correctamente (aunque aún no haya suites).