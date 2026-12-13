/**
 * Reglas de arquitectura hexagonal (CLAUDE.md). El CI falla si se rompen.
 *   infrastructure → application → domain   (nunca al revés)
 *   domain/ solo TypeScript: sin NestJS, Prisma, pg ni SDKs.
 */
const FRAMEWORKS =
  '^(@nestjs|@prisma|prisma|pg|@vercel|express|nestjs-pino|class-validator|class-transformer|zod)($|/)';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'domain-is-pure',
      comment:
        'domain/ no puede importar frameworks ni infraestructura (solo TypeScript y paquetes de dominio).',
      severity: 'error',
      from: { path: '/domain/' },
      to: { dependencyTypes: ['npm', 'npm-dev', 'npm-optional', 'npm-peer'], path: FRAMEWORKS },
    },
    {
      name: 'domain-not-to-outer-layers',
      comment: 'domain/ no conoce application/ ni infrastructure/.',
      severity: 'error',
      from: { path: '/domain/' },
      to: { path: '/(application|infrastructure)/' },
    },
    {
      name: 'application-not-to-infrastructure',
      comment: 'application/ depende de puertos, nunca de adaptadores concretos.',
      severity: 'error',
      from: { path: '/application/' },
      to: { path: '/infrastructure/' },
    },
    {
      name: 'application-no-persistence-or-http',
      comment: 'application/ no usa Prisma, pg ni Express directamente.',
      severity: 'error',
      from: { path: '/application/' },
      to: { path: '^(@prisma|prisma|pg|express)($|/)|/generated/prisma/' },
    },
    {
      name: 'shared-packages-framework-free',
      comment: 'kernel y peru son dominio puro reutilizable.',
      severity: 'error',
      from: { path: '^packages/(kernel|peru)/src' },
      to: { dependencyTypes: ['npm', 'npm-dev', 'npm-optional', 'npm-peer'], path: FRAMEWORKS },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'not-to-spec',
      comment: 'El código de producción no importa pruebas.',
      severity: 'error',
      from: { pathNot: '\\.(spec|e2e-spec)\\.ts$' },
      to: { path: '\\.(spec|e2e-spec)\\.ts$' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(dist|coverage|generated)/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.depcruise.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
    },
  },
};
