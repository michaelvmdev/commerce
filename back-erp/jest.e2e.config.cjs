// Pruebas e2e/integración: PostgreSQL 17 real con Testcontainers (requiere Docker).
const base = require('../jest.base.cjs')(__dirname);

module.exports = {
  ...base,
  testMatch: ['<rootDir>/test/**/*.e2e-spec.ts'],
  testTimeout: 180_000,
  maxWorkers: 1,
};
