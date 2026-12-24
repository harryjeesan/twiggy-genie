// Flat ESLint config (ESLint v9+), shared by every workspace package.
// Consistent with tsconfig.base.json ("strict") and .prettierrc.json
// (Prettier owns formatting; eslint-config-prettier disables clashing rules).
//
// Every package's "lint" script is `eslint .`; ESLint walks up from the
// package directory and finds this file.
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    // Build output, generated files and untrusted data are never linted.
    ignores: [
      '**/dist/**',
      '**/build/**',
      '**/.next/**',
      '**/.turbo/**',
      '**/.vercel/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/next-env.d.ts',
      '**/*.tsbuildinfo',
      'packages/db/migrations/**',
      'evals/results/**',
      'evals/baseline/**',
      'data/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': ['error', { disallowTypeAnnotations: false }],
      // SDK glue (MCP RequestHandlerExtra generics etc.) sometimes needs `any`; flag, don't block.
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // `x == null` / `x != null` is the idiomatic null-or-undefined check.
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },
  {
    // CLIs, seeds, migrations, smoke clients and the eval harness print to stdout by design.
    files: [
      '**/*.config.{js,mjs,cjs,ts}',
      '**/scripts/**',
      '**/cli/**',
      '**/seed.ts',
      '**/migrate.ts',
      '**/start.ts',
      'evals/**',
      '.github/scripts/**',
    ],
    rules: {
      'no-console': 'off',
    },
  },
  // Must be last: turns off stylistic rules that would conflict with Prettier.
  eslintConfigPrettier,
);
