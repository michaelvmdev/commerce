// Configuración Jest compartida: transpila TypeScript con SWC (rápido y sin depender
// de la versión de TypeScript). El chequeo de tipos lo hace `tsc --noEmit` (typecheck).
const path = require('node:path');

/** @param {string} packageDir */
module.exports = function jestBase(packageDir) {
  const root = path.resolve(__dirname);
  return {
    rootDir: packageDir,
    testEnvironment: 'node',
    transform: {
      '^.+\\.ts$': [
        '@swc/jest',
        {
          jsc: {
            parser: { syntax: 'typescript', decorators: true },
            transform: { legacyDecorator: true, decoratorMetadata: true },
            target: 'es2022',
            keepClassNames: true,
          },
          module: { type: 'commonjs' },
        },
      ],
    },
    moduleFileExtensions: ['ts', 'js', 'json'],
    // Los paquetes internos se prueban desde su código fuente (no hace falta compilarlos antes).
    moduleNameMapper: {
      '^@commerce/(kernel|peru|contracts|files)$': path.join(root, 'packages/$1/src/index.ts'),
      // El cliente generado por Prisma importa './x.js' (estilo ESM) apuntando a archivos .ts.
      '^(\\.{1,2}/.*)\\.js$': '$1',
    },
    testMatch: ['<rootDir>/src/**/*.spec.ts'],
    collectCoverageFrom: [
      'src/**/*.ts',
      '!src/**/index.ts',
      '!src/**/*.spec.ts',
      '!src/**/*.module.ts',
      '!src/generated/**',
      '!src/main.ts',
      '!src/cli/**',
    ],
    coverageThreshold: {
      global: { branches: 80, functions: 80, lines: 80, statements: 80 },
    },
  };
};
