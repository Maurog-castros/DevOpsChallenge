import { defineConfig } from 'vitest/config';

const isCI = process.env.CI === 'true';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],

    // [EXTRA] Reporte JUnit en CI (pestaña "Tests" de Bitbucket Pipelines).
    reporters: isCI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: './test-results/infra-junit.xml' },

    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Los index.ts solo leen la configuración del stack y llaman a los módulos; su lógica
      // se valida con los tests de cada módulo y con `pulumi preview`.
      exclude: ['src/index.ts', 'src/bootstrap/index.ts'],
      reporter: ['text', 'lcov', 'cobertura'],
      // [EXTRA] Mismos umbrales que la API.
      thresholds: { lines: 90, functions: 90, branches: 90, statements: 90 },
    },
  },
});
