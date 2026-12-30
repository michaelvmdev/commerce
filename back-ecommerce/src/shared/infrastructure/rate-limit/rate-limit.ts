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
 * Límites por IP de la tienda (doc 17 §3.2, doc 03 §4.6). Por ruta: cada endpoint lleva su propio
 * contador. El bloqueo por cuenta (5 fallos → 15 min) sigue aparte en `customers`.
 */
export const RATE_LIMITS = {
  /** Contraseñas probadas desde una IP contra muchas cuentas. */
  customerLogin: { limit: 10, windowSeconds: 600 },
  customerRegister: { limit: 5, windowSeconds: 3_600 },
  /** Envía correos: evita usarlo para inundar buzones. */
  passwordForgot: { limit: 5, windowSeconds: 900 },
  /** Tokens de un solo uso (restablecer contraseña, verificar correo). */
  oneTimeToken: { limit: 10, windowSeconds: 900 },
  /** Libro de Reclamaciones: hoja pública sin cuenta. */
  complaintFile: { limit: 5, windowSeconds: 3_600 },
  complaintLookup: { limit: 10, windowSeconds: 600 },
  /** Seguimiento de pedido de invitado por número y correo (búsqueda a ciegas de pedidos). */
  orderLookup: { limit: 10, windowSeconds: 600 },
  /** Fuerza bruta de códigos de cupón. */
  couponApply: { limit: 10, windowSeconds: 600 },
  /** Prueba de tarjetas robadas (carding) contra Culqi. */
  paymentAttempt: { limit: 10, windowSeconds: 600 },
  /** Reseñas: escribir, editar y reportar (con cuenta, pero contra cuentas creadas en masa). */
  reviewWrite: { limit: 20, windowSeconds: 3_600 },
  reviewVote: { limit: 60, windowSeconds: 600 },
  /** Preguntas y respuestas de producto: preguntar y responder como comprador. */
  questionWrite: { limit: 10, windowSeconds: 3_600 },
  /** Encuestas: abrir y responder con el enlace del correo (el token ya es imposible de adivinar). */
  surveyResponse: { limit: 30, windowSeconds: 600 },
  /** Programa de puntos: canjear por un cupón y anularlo. */
  pointsRedeem: { limit: 10, windowSeconds: 600 },
  /** Avisos de «volvió a stock» y «bajó de precio» (sin sesión se pide el correo). */
  productAlert: { limit: 20, windowSeconds: 3_600 },
  /** Baja en un clic desde el correo de marketing (el token es imposible de adivinar). */
  unsubscribe: { limit: 30, windowSeconds: 600 },
  /** Atención al cliente: abrir un ticket (con o sin cuenta) y escribir en él. */
  supportTicket: { limit: 5, windowSeconds: 3_600 },
  supportMessage: { limit: 20, windowSeconds: 3_600 },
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
