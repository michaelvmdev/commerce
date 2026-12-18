import { applyDecorators, Injectable, UseGuards, type ExecutionContext } from '@nestjs/common';
import { normalizeIp, Throttle, ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import { type Request } from 'express';
import { clientIpOf } from '../http/client-ip';
import { RateLimitExceededException } from '../http/problem-details';

/** Un límite por IP: `limit` peticiones cada `windowSeconds`; al pasarlo, bloqueo por la misma ventana. */
export interface RateLimitRule {
  readonly limit: number;
  readonly windowSeconds: number;
}

/**
 * Límites por IP del ERP (doc 17 §3.2). Por ruta: cada endpoint lleva su propio contador.
 * El bloqueo por cuenta (5 fallos → 15 min) sigue aparte en `iam`.
 */
export const RATE_LIMITS = {
  /** Contraseñas y códigos TOTP probados desde una IP contra muchas cuentas. */
  staffLogin: { limit: 10, windowSeconds: 600 },
} as const satisfies Record<string, RateLimitRule>;

/** Nombre del único throttler registrado (los límites van por ruta con `@RateLimit`). */
export const RATE_LIMIT_THROTTLER = 'default';

/** IPv6: se cuenta por /64 (un cliente suele tener la subred entera). */
export function rateLimitTracker(request: Request): string {
  const ip = clientIpOf(request);
  return ip === null ? 'unknown' : normalizeIp(ip, 64);
}

/** ThrottlerGuard con la IP real del cliente y la respuesta en Problem Details. */
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  protected override async getTracker(request: Record<string, unknown>): Promise<string> {
    return rateLimitTracker(request as unknown as Request);
  }

  protected override async throwThrottlingException(
    _context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    throw new RateLimitExceededException(detail.timeToBlockExpire);
  }
}

/** Límite por IP de un endpoint (responde 429 `rate_limit.exceeded` con `Retry-After`). */
export function RateLimit(rule: RateLimitRule): MethodDecorator & ClassDecorator {
  const ttl = rule.windowSeconds * 1000;
  return applyDecorators(
    Throttle({ [RATE_LIMIT_THROTTLER]: { limit: rule.limit, ttl, blockDuration: ttl } }),
    UseGuards(RateLimitGuard),
  );
}
