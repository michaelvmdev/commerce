import {
  applyDecorators,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiBearerAuth, ApiForbiddenResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { type Request } from 'express';
import { DomainError } from '@commerce/kernel';
import {
  ACCESS_TOKEN_VERIFIER,
  type AccessTokenVerifier,
  type AuthenticatedStaff,
} from '../../application/auth';
import { DomainErrorException } from '../http/problem-details';

const IS_PUBLIC = 'auth:public';
const ALLOW_PENDING_STEPS = 'auth:allow-pending-steps';
const REQUIRED_PERMISSIONS = 'auth:required-permissions';

export type StaffRequest = Request & { staff?: AuthenticatedStaff };

/**
 * Copia del guard de back-erp (mismo contrato de token). Si cambia uno, cambiar el otro;
 * deuda anotada: moverlos a un paquete compartido junto con Problem Details.
 */

/** Endpoint sin autenticación del personal (health, webhooks firmados, tienda pública). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * Endpoint usable aunque el usuario tenga pasos pendientes (contraseña temporal, 2FA
 * obligatorio): solo los que permiten resolverlos.
 */
export const AllowPendingSteps = () => SetMetadata(ALLOW_PENDING_STEPS, true);

/** Exige TODOS los permisos indicados (además de estar autenticado). */
export const RequirePermissions = (...permissions: string[]) =>
  applyDecorators(
    SetMetadata(REQUIRED_PERMISSIONS, permissions),
    ApiForbiddenResponse({ description: `Requiere: ${permissions.join(', ')}` }),
  );

/** Documenta en Swagger que el endpoint usa el JWT del personal. */
export const StaffAuth = () =>
  applyDecorators(ApiBearerAuth(), ApiUnauthorizedResponse({ description: 'Falta el token o no es válido' }));

/** Inyecta el personal autenticado (`@CurrentStaff() staff: AuthenticatedStaff`). */
export const CurrentStaff = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedStaff => {
    const staff = context.switchToHttp().getRequest<StaffRequest>().staff;
    if (staff === undefined) throw new Error('CurrentStaff usado en un endpoint público');
    return staff;
  },
);

/**
 * Guard global (APP_GUARD): todo endpoint exige el JWT del personal salvo `@Public()`.
 * Luego revisa pasos pendientes y permisos (`@RequirePermissions`).
 */
@Injectable()
export class StaffAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(ACCESS_TOKEN_VERIFIER) private readonly verifier: AccessTokenVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const request = context.switchToHttp().getRequest<StaffRequest>();
    const [scheme, token] = (request.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) {
      throw deny(
        DomainError.unauthorized('auth.missing_token', 'Falta el token de acceso (Authorization: Bearer)'),
      );
    }
    const staff = await this.verifier.verify(token);
    if (staff === null) {
      throw deny(DomainError.unauthorized('auth.invalid_token', 'El token de acceso no es válido o expiró'));
    }

    if (
      staff.pending.length > 0 &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_STEPS, targets)
    ) {
      throw deny(
        DomainError.forbidden(
          'auth.pending_steps',
          'Completa los pasos pendientes de tu cuenta antes de continuar',
          {
            pending: staff.pending,
          },
        ),
      );
    }

    const required = this.reflector.getAllAndMerge<string[]>(REQUIRED_PERMISSIONS, targets);
    const missing = required.filter((permission) => !staff.permissions.includes(permission));
    if (missing.length > 0) {
      throw deny(
        DomainError.forbidden('auth.missing_permissions', 'No tienes permiso para esta operación', {
          missing,
        }),
      );
    }

    request.staff = staff;
    return true;
  }
}

function deny(error: DomainError): DomainErrorException {
  return new DomainErrorException(error);
}
