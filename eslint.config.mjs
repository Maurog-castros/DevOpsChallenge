// @ts-check
import eslint from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * ESLint (flat config).
 *
 * - typescript-eslint en modo estricto con información de tipos: detecta errores que el
 *   compilador no ve (promesas sin manejar, `any` implícitos, APIs obsoletas, etc.).
 * - eslint-config-prettier va al final para desactivar reglas de formato: el formato es
 *   responsabilidad exclusiva de Prettier.
 * - infra/ tiene su propio proyecto y configuración (Paso 3).
 */
export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'coverage/**',
      'test-results/**',
      'node_modules/**',
      'infra/**',
      // Sitio estático de la demo (JS de navegador y librerías minificadas de terceros).
      'democumplo.maurocastro.cl/**',
    ],
  },

  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,

  {
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // [EXTRA] Todo se registra con el logger estructurado: un console.log saldría sin
      // formato JSON ni campos base, y no sería filtrable en CloudWatch.
      'no-console': 'error',
      // Permite números en template strings (`${port}`), caso habitual y seguro.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },

  // Archivos JavaScript de configuración: sin reglas basadas en tipos.
  {
    files: ['**/*.mjs', '**/*.js'],
    ...tseslint.configs.disableTypeChecked,
  },

  // Scripts de línea de comandos: la salida por consola es su propósito.
  {
    files: ['scripts/**/*.mjs'],
    rules: { 'no-console': 'off' },
  },

  prettier,
);
