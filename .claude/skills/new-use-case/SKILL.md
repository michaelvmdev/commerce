---
name: new-use-case
description: Agrega un caso de uso (command o query CQRS) a un módulo existente de back-erp o back-ecommerce siguiendo TDD - prueba primero, handler con puertos inyectados y Result, endpoint HTTP con DTOs y Swagger. Usar cuando el usuario pida "caso de uso", "command", "query", "endpoint para X" o "/new-use-case".
argument-hint: <back-erp|back-ecommerce> <modulo> <NombreDelCasoDeUso>
---

# /new-use-case — command o query con TDD

Argumentos: `$ARGUMENTS` → `<app> <modulo> <Nombre>` (ej. `back-erp purchasing ApprovePurchaseOrder`). Si el módulo no existe, usa primero `/new-module`.

## 1. Decidir

- **Command** si cambia estado (devuelve `Result<id | void, DomainError>`); **query** si solo lee (puede devolver un read model plano).
- Lee el documento de dominio del módulo: invariantes, estados, quién puede hacerlo (separación de funciones: nadie aprueba lo que creó), eventos que debe emitir.
- Operaciones de dinero o pedidos: considerar `Idempotency-Key` y concurrencia optimista (`version`).

## 2. TDD (en este orden)

1. **Prueba** `application/<nombre-kebab>.spec.ts` con dobles en memoria de los puertos (o los `InMemory*` existentes) y `FixedClock` / generador de ids fijo de `@commerce/kernel`. Cubrir: camino feliz, cada `DomainError` posible y los eventos emitidos (`aggregate.pullDomainEvents()`).
2. Ver la prueba fallar (`pnpm --filter ./<app> test -- <nombre>`).
3. Si hace falta, ampliar el agregado en `domain/` (con su propia prueba).
4. **Handler** en `application/`:

```ts
export class ApproveXCommand {
  constructor(readonly id: string, readonly actorId: string) {}
}

@CommandHandler(ApproveXCommand)
export class ApproveXHandler implements ICommandHandler<ApproveXCommand, Result<void, DomainError>> {
  constructor(
    @Inject(X_REPOSITORY) private readonly repository: XRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ApproveXCommand): Promise<Result<void, DomainError>> {
    const x = await this.repository.findById(cmd.id);
    if (!x) return err(DomainError.notFound('x.not_found', `No existe ${cmd.id}`));
    const result = x.approve(cmd.actorId, this.clock.now());
    if (!result.ok) return result;
    await this.repository.save(x);
    return ok(undefined);
  }
}
```

5. Registrar el handler en `providers` de `<modulo>.module.ts`.

## 3. Borde HTTP

- En `infrastructure/http/<modulo>.controller.ts`: DTO de request con `class-validator` + `@ApiProperty`, DTO de respuesta explícito, `@ApiOkResponse`/`@ApiCreatedResponse`, y `unwrapOrThrow(await this.commandBus.execute(...))`. Nunca exponer el agregado ni el modelo Prisma.
- Rutas en inglés y plural (`/purchase-orders/:id/approve`); el prefijo `/api/v1` lo pone `app.setup.ts`.
- Autenticación y permisos (back-erp, `src/shared/infrastructure/auth/staff-auth.ts`): todo endpoint exige el JWT del personal por el guard global; agregar `@StaffAuth()` (Swagger) y `@RequirePermissions('<app-prefix>:<modulo>.<accion>')` con un permiso que exista en `prisma/seed/02_iam_approvals.sql` (si no existe, agregarlo a la semilla y asignarlo a los roles). El actor sale de `@CurrentStaff() staff` (`staff.userId`), nunca del body. `@Public()` solo para endpoints sin sesión (health, webhooks firmados).

## 4. Cerrar

- Caso e2e en `<app>/test/app.e2e-spec.ts` (respuesta OK + un Problem Details de error).
- `pnpm --filter ./<app> typecheck`, `lint`, `test` y `pnpm depcruise` en verde; `application/` del módulo ≥ 90 % de cobertura.
