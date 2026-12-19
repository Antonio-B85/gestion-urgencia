import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Los replays del día completo (con E/S de disco por evento) superan los 5 s por defecto
    // cuando ~50 archivos corren en paralelo; aislados tardan < 2 s.
    testTimeout: 20_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reportsDirectory: 'coverage',
    },
  },
});
