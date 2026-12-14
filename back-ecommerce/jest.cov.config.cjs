// Cobertura de unitarias + e2e juntas, con los umbrales de CLAUDE.md:
// 80 % global y 90 % en domain/ y application/.
const base = require('../jest.base.cjs')(__dirname);

module.exports = {
  ...base,
  testMatch: ['<rootDir>/src/**/*.spec.ts', '<rootDir>/test/**/*.e2e-spec.ts'],
  testTimeout: 180_000,
  maxWorkers: 1,
  coverageThreshold: {
    global: { branches: 80, functions: 80, lines: 80, statements: 80 },
    './src/modules/**/domain/**': { branches: 90, functions: 90, lines: 90, statements: 90 },
    './src/modules/**/application/**': { branches: 90, functions: 90, lines: 90, statements: 90 },
  },
};
