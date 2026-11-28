import { defineConfig } from 'vitest/config';

const isCI = process.env.CI === 'true';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],

    // [EXTRA] En CI se genera además un reporte JUnit en test-results/, carpeta que
    // Bitbucket Pipelines detecta automáticamente para mostrar la pestaña "Tests".
    reporters: isCI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: './test-results/api-junit.xml' },

    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // server.ts (punto de entrada: listen, señales, process.exit) y healthcheck.ts
      // (script independiente del HEALTHCHECK) se validan contra el contenedor real
      // (estado "healthy", smoke tests y SIGTERM), no con tests unitarios.
      exclude: ['src/server.ts', 'src/healthcheck.ts'],
      reporter: ['text', 'lcov', 'cobertura'],
      // [EXTRA] El build falla si la cobertura baja de estos umbrales.
      thresholds: { lines: 90, functions: 90, branches: 90, statements: 90 },
    },
  },
});
