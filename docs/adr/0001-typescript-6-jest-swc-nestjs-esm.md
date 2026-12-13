# 0001. TypeScript 6, Jest con SWC y NestJS 12 (ESM) sobre CommonJS

- Estado: propuesto
- Fecha: 2026-12-10
- Decisores: usuario (+ Claude como asistente)

## Contexto

Al iniciar la fase 0 (2026-12) las últimas versiones estables eran TypeScript **7.0.2**, NestJS **12.6.3**, Jest **30.5.2**, typescript-eslint **8.75.0** y Node **24** (LTS).

- typescript-eslint 8 declara soporte para TypeScript `< 6.1`; `ts-jest` pide `< 7`; los schematics de `@nestjs/cli` 12 piden `^6`.
- NestJS 12 se publica **solo como ESM** (`"type": "module"`).
- Los backends compilan a CommonJS (`module: nodenext` sin `"type": "module"`), lo habitual en NestJS y lo que espera Vercel Functions con `nest build`. Node 24 permite `require()` de módulos ESM sin banderas, así que el código compilado funciona.
- Jest ejecuta las pruebas en su propio cargador (`vm`). Solo puede cargar ESM desde CommonJS con `vm.SourceTextModule`, que exige `--experimental-vm-modules` (detalle en `jest-runtime`: `supportsSyncEvaluate`).

## Opciones consideradas

1. **TypeScript 7** — más rápido, pero sin linter ni transformador de Jest compatibles: perderíamos el lint tipado que exige el CI.
2. **TypeScript 6.0.3 + `ts-jest`** — funciona, pero `ts-jest` es lento y no resuelve el problema de ESM.
3. **TypeScript 6.0.3 + `@swc/jest`** (decoradores legacy + `decoratorMetadata`) y Jest lanzado con `node --experimental-vm-modules` — compatible con todo el toolchain y rápido.
4. Pasar los backends a ESM (`"type": "module"`) — más cambios (extensiones `.js` en imports, Jest en modo ESM completo, `nest build` y Prisma a revisar) para el mismo resultado.

## Decisión

Opción 3:

- `typescript@6.0.3` fijo en la raíz; `tsc` solo hace typecheck y build de paquetes.
- Jest transforma con `@swc/jest` (`jest.base.cjs`) y se lanza con `node --experimental-vm-modules --disable-warning=ExperimentalWarning ../node_modules/jest/bin/jest.js` en los scripts `test`, `test:e2e` y `test:cov` de cada backend.
- ESLint (`packages/eslint-config`) activa `emitDecoratorMetadata`/`experimentalDecorators` para los backends, para que `consistent-type-imports` no convierta en `import type` las clases que NestJS inyecta por constructor (eso rompería la inyección en ejecución sin que fallen los tests unitarios).

## Consecuencias

- Positivas: toolchain completo (lint tipado, Jest rápido, CLI de Nest) con versiones actuales de NestJS y Node.
- Negativas / deuda aceptada: dependemos de una API experimental de Node (`vm` modules) **solo en pruebas**; producción no la usa. TypeScript queda una versión mayor por detrás.
- Cuándo revisarla: cuando typescript-eslint, `@swc/jest`/Jest y `@nestjs/cli` soporten TypeScript 7, o cuando Jest cargue `require(esm)` sin bandera. Probar entonces quitar la bandera y subir TypeScript.
