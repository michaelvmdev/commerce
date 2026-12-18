import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  applyDecorators,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiServiceUnavailableResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { type CookieOptions, type Request, type Response } from 'express';
import { DomainError } from '@commerce/kernel';
import { AppConfig } from '../../../../config/app-config';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { DomainErrorException } from '../../../../shared/infrastructure/http/problem-details';
import { type ClientContext } from '../../domain/session';
import { type HmacCustomerTokens, type VerifiedCustomer } from '../security/customer-security';
import { clientIpOf } from '../../../../shared/infrastructure/http/client-ip';

/** Firmador/verificador de los JWT de clientes; null si falta `CUSTOMER_TOKEN_SECRET`. */
export const CUSTOMER_TOKENS = Symbol('CustomerTokens');

export type CustomerRequest = Request & { customer?: VerifiedCustomer };

/** 503 mientras no esté configurado el secreto de los tokens de clientes. */
@Injectable()
export class CustomerIdentityEnabledGuard implements CanActivate {
  constructor(private readonly config: AppConfig) {}

  canActivate(): boolean {
    if (this.config.customerAuth.tokenSecret === null) {
      throw new ServiceUnavailableException('Cuentas de clientes no configuradas (CUSTOMER_TOKEN_SECRET)');
    }
    return true;
  }
}

/** Exige el JWT de acceso de un CLIENTE (`Authorization: Bearer`). */
@Injectable()
export class CustomerAuthGuard implements CanActivate {
  constructor(@Inject(CUSTOMER_TOKENS) private readonly tokens: HmacCustomerTokens | null) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<CustomerRequest>();
    request.customer = await verifyBearer(this.tokens, request);
    return true;
  }
}

/**
 * Cliente OPCIONAL (p. ej. el carrito): sin `Authorization` la petición sigue como invitado;
 * si la trae, debe ser un JWT de cliente válido (401 si no, para no tratar como invitado a
 * quien creía tener sesión).
 */
@Injectable()
export class OptionalCustomerAuthGuard implements CanActivate {
  constructor(@Inject(CUSTOMER_TOKENS) private readonly tokens: HmacCustomerTokens | null) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<CustomerRequest>();
    if (request.headers.authorization === undefined) return true;
    request.customer = await verifyBearer(this.tokens, request);
    return true;
  }
}

async function verifyBearer(tokens: HmacCustomerTokens | null, request: Request): Promise<VerifiedCustomer> {
  if (tokens === null) {
    throw new ServiceUnavailableException('Cuentas de clientes no configuradas (CUSTOMER_TOKEN_SECRET)');
  }
  const [scheme, token] = (request.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) {
    throw deny('customers.missing_token', 'Falta el token de acceso (Authorization: Bearer)');
  }
  const customer = await tokens.verify(token);
  if (customer === null) throw deny('customers.invalid_token', 'El token de acceso no es válido o expiró');
  return customer;
}

function deny(code: string, message: string): DomainErrorException {
  return new DomainErrorException(DomainError.unauthorized(code, message));
}

/**
 * Endpoint del cliente autenticado: salta el guard del personal (`@Public()`) y exige el JWT
 * del cliente en su lugar.
 */
export const CustomerAuth = () =>
  applyDecorators(
    Public(),
    UseGuards(CustomerAuthGuard),
    ApiBearerAuth(),
    ApiUnauthorizedResponse({ description: 'Falta el token del cliente o no es válido' }),
    ApiServiceUnavailableResponse({ description: 'Cuentas de clientes no configuradas' }),
  );

/** Inyecta el cliente autenticado (`@CurrentCustomer() customer: VerifiedCustomer`). */
export const CurrentCustomer = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const customer = context.switchToHttp().getRequest<CustomerRequest>().customer;
  if (customer === undefined) throw new Error('CurrentCustomer usado sin @CustomerAuth()');
  return customer;
});

/**
 * Endpoint de la tienda para invitados y clientes: salta el guard del personal y, si llega
 * `Authorization`, exige el JWT del cliente.
 */
export const OptionalCustomerAuth = () =>
  applyDecorators(
    Public(),
    UseGuards(OptionalCustomerAuthGuard),
    ApiBearerAuth(),
    ApiUnauthorizedResponse({ description: 'El token del cliente no es válido' }),
  );

/** Cliente de la request o null si es un invitado (con `@OptionalCustomerAuth()`). */
export const MaybeCustomer = createParamDecorator(
  (_data: unknown, context: ExecutionContext): VerifiedCustomer | null =>
    context.switchToHttp().getRequest<CustomerRequest>().customer ?? null,
);

// ─── Cookies de sesión ────────────────────────────────────────────────────────

/**
 * Igual que el ERP: refresh token en cookie `httpOnly` + `Secure` + `SameSite=Strict`
 * acotada a las rutas de auth de clientes, y CSRF por doble envío (`shop_csrf` legible +
 * cabecera `X-CSRF-Token`). Las fija el BFF de front-ecommerce en su dominio.
 */
export const REFRESH_COOKIE = 'shop_refresh';
export const CSRF_COOKIE = 'shop_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const REFRESH_COOKIE_PATH = '/api/v1/customers/auth';

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function setSessionCookies(
  response: Response,
  session: { refreshToken: string; refreshTokenExpiresAt: Date },
  secure: boolean,
): void {
  const base: CookieOptions = { secure, sameSite: 'strict', expires: session.refreshTokenExpiresAt };
  response.cookie(REFRESH_COOKIE, session.refreshToken, {
    ...base,
    httpOnly: true,
    path: REFRESH_COOKIE_PATH,
  });
  response.cookie(CSRF_COOKIE, randomBytes(32).toString('base64url'), {
    ...base,
    httpOnly: false,
    path: '/',
  });
}

export function clearSessionCookies(response: Response, secure: boolean): void {
  response.clearCookie(REFRESH_COOKIE, {
    secure,
    sameSite: 'strict',
    httpOnly: true,
    path: REFRESH_COOKIE_PATH,
  });
  response.clearCookie(CSRF_COOKIE, { secure, sameSite: 'strict', path: '/' });
}

/** Rechaza (403) si la cabecera CSRF no coincide con la cookie. */
export function assertCsrf(request: Request): void {
  const cookie = readCookie(request, CSRF_COOKIE);
  const header = request.header(CSRF_HEADER);
  const valid =
    cookie !== undefined &&
    header !== undefined &&
    cookie.length === header.length &&
    timingSafeEqual(Buffer.from(cookie), Buffer.from(header));
  if (!valid) {
    throw new DomainErrorException(
      DomainError.forbidden('customers.csrf_mismatch', `Falta o no coincide la cabecera ${CSRF_HEADER}`),
    );
  }
}

export function clientContext(request: Request): ClientContext {
  return { ip: clientIpOf(request), userAgent: request.header('user-agent')?.slice(0, 500) ?? null };
}
