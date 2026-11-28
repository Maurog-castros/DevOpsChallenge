// @ts-check
import eslint from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * ESLint de infra/: mismas reglas estrictas que la API, con información de tipos.
 * En IaC esto es especialmente útil: detecta Outputs usados como strings, promesas sin
 * manejar y propiedades opcionales mal tipadas antes de llegar a `pulumi preview`.
 */
export default tseslint.config(
  {
    ignores: ['bin/**', 'coverage/**', 'test-results/**', 'node_modules/**'],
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
      'no-console': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },

  {
    files: ['**/*.mjs', '**/*.js'],
    ...tseslint.configs.disableTypeChecked,
  },

  prettier,
);
