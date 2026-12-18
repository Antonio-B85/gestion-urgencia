// @ts-check
import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';

const strictTypeChecked = tsPlugin.configs['flat/strict-type-checked'] ?? [];
const stylisticTypeChecked = tsPlugin.configs['flat/stylistic-type-checked'] ?? [];

export default [
  {
    ignores: ['dist/', 'coverage/', 'node_modules/', 'data/', 'input/', 'paquete datos/'],
  },
  ...strictTypeChecked,
  ...stylisticTypeChecked,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-ignore': true, 'ts-nocheck': true, 'ts-expect-error': 'allow-with-description' },
      ],
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/explicit-function-return-type': [
        'error',
        { allowExpressions: true, allowTypedFunctionExpressions: true },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'Prohibido new Date() en lógica de negocio: usar la abstracción Clock.',
        },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: 'Prohibido Date.now() en lógica de negocio: usar la abstracción Clock.',
        },
      ],
    },
  },
  {
    // Única implementación autorizada a leer el reloj del sistema.
    files: ['src/domain/clock*.ts', 'src/domain/clock/**/*.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
];
