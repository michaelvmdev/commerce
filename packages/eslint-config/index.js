// Configuración ESLint (flat config) compartida por todo el monorepo.
import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/src/generated/**',
      '**/.turbo/**',
      '**/.next/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always'],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    // NestJS inyecta dependencias leyendo los metadatos de los decoradores: un tipo usado
    // en un constructor decorado debe seguir siendo un import de valor. Con estas opciones
    // consistent-type-imports lo sabe y no los convierte en `import type`.
    files: ['back-*/**/*.ts', 'packages/files/**/*.ts'],
    languageOptions: {
      parserOptions: { emitDecoratorMetadata: true, experimentalDecorators: true },
    },
  },
  {
    // Scripts, semillas y pruebas de base de datos sí escriben por consola.
    files: ['**/prisma/**/*.ts', 'scripts/**', '**/*.config.*', '**/*.cjs', '**/*.mjs'],
    rules: { 'no-console': 'off', '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['**/*.spec.ts', '**/test/**/*.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    // React (front-erp y packages/ui): reglas de los hooks y el navegador como entorno.
    files: ['front-erp/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: { ...reactHooks.configs.flat.recommended.rules },
  },
  {
    files: ['front-erp/**/*.{ts,tsx}'],
    plugins: { '@next/next': nextPlugin },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
      // Solo App Router: no hay carpeta `pages/`.
      '@next/next/no-html-link-for-pages': 'off',
    },
  },
  {
    // Backends falsos y lanzadores del e2e.
    files: ['front-erp/e2e/**'],
    rules: { 'no-console': 'off' },
  },
  prettier,
);
