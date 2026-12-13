const base = require('../../jest.base.cjs')(__dirname);

module.exports = {
  ...base,
  // Paquetes de dominio: umbral 90 % (CLAUDE.md).
  coverageThreshold: { global: { branches: 90, functions: 90, lines: 90, statements: 90 } },
};
