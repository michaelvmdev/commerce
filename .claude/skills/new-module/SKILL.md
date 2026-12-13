---
name: new-module
description: Crea un módulo (bounded context / subdominio) nuevo en back-erp o back-ecommerce con la estructura hexagonal del proyecto (domain, application, infrastructure/http, infrastructure/persistence), lo registra en AppModule y deja pruebas de dominio. Usar cuando el usuario pida "crear el módulo X", "nuevo módulo", "/new-module".
argument-hint: <back-erp|back-ecommerce> <nombre-del-modulo>
---

# /new-module — nuevo módulo hexagonal

Argumentos: `$ARGUMENTS` → `<app> <modulo>` (ej. `back-erp purchasing`). Si falta alguno, pregúntalo.

## 1. Antes de escribir código

1. Lee la fila del módulo en `<app>/CLAUDE.md` y el documento de dominio que cite (`docs/domain/NN-*.md`). Si el módulo no figura, pregunta antes de inventarlo.
2. Lee las tablas del módulo en `<app>/prisma/schema/*.prisma` (la capa de datos ya existe: **no** crear tablas nuevas sin pedirlo; si faltan, es una migración aparte — ver `docs/database.md`).
3. Usa como referencia el módulo `back-erp/src/modules/settings` (el más completo) y `files`.

## 2. Estructura

```
<app>/src/modules/<modulo>/
  domain/                      solo TypeScript + @commerce/kernel y @commerce/peru
    <agregado>.ts              AggregateRoot / Entity / ValueObject, invariantes, eventos
    <agregado>.spec.ts         TDD: primero las pruebas de invariantes
    <agregado>.repository.ts   puerto (interface) + token: export const X_REPOSITORY = Symbol('X')
  application/                 casos de uso (usa /new-use-case para cada uno)
  infrastructure/
    http/<modulo>.controller.ts           controller + DTOs class-validator + @nestjs/swagger
    persistence/prisma-<agregado>.repository.ts   adaptador Prisma + mapper explícito
  <modulo>.module.ts
```

Reglas (las verifica `pnpm depcruise`; el CI falla si se rompen):
- `domain/` no importa `@nestjs/*`, Prisma, `src/generated`, `infrastructure/` ni `application/`.
- `application/` no importa `infrastructure/`. Recibe puertos por token (`@Inject(X_REPOSITORY)`), y `CLOCK` / `ID_GENERATOR` de `src/shared/application/tokens.ts` (nunca `new Date()` ni `randomUUID()` directo).
- Errores de negocio con `Result<T, DomainError>` (`ok`/`err`, `DomainError.validation|notFound|conflict|businessRule|forbidden`), nunca `throw` en dominio. El controller usa `unwrapOrThrow` → Problem Details (RFC 9457).
- Dinero con `Money` (céntimos) de `@commerce/peru`; documentos con `Dni`/`Ruc`; fechas UTC, fechas de negocio con `limaDate`.
- Nunca devolver modelos de Prisma ni entidades: DTOs de respuesta + mappers.
- Clases inyectadas por constructor se importan **como valor** (no `import type`): NestJS usa los metadatos del decorador.

## 3. Cablear

1. `<modulo>.module.ts`: `imports: [CqrsModule]`, controllers, handlers y `{ provide: X_REPOSITORY, useClass: PrismaXRepository }`.
2. Agregar el módulo a `imports` de `<app>/src/app.module.ts`.
3. Si el módulo publica o consume eventos de integración, el esquema va en `packages/contracts/src/events.ts` (Zod, con versión) — no definir payloads sueltos.

## 4. Pruebas y verificación

- Unitarias junto al código (`*.spec.ts`); dominio y aplicación deben quedar **≥ 90 %** (umbral en `<app>/jest.cov.config.cjs`; en `back-ecommerce` agregar ahí los globs `./src/modules/**/domain/**` y `application/**` con el primer módulo con dominio).
- Un caso e2e en `<app>/test/app.e2e-spec.ts` por endpoint (Testcontainers; requiere Docker).
- Ejecutar desde la raíz y dejar todo en verde:

```
pnpm --filter ./<app> typecheck
pnpm --filter ./<app> lint
pnpm --filter ./<app> test
pnpm depcruise
```

Al terminar, resume qué tablas usa el módulo, qué endpoints expone, con qué permisos (`@RequirePermissions`), y qué falta.
