import { timingSafeEqual } from 'node:crypto';
import {
  type CallHandler,
  Controller,
  type ExecutionContext,
  Get,
  Headers,
  Inject,
  Injectable,
  type NestInterceptor,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { type Request } from 'express';
import { type Observable, tap } from 'rxjs';
import { AppConfig } from '../../../../config/app-config';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { type OutboxRelay, type RelayReport, type RelayTrigger } from '../../application/outbox-relay';

export const OUTBOX_RELAY = Symbol('OutboxRelay');
export const RELAY_TRIGGER = Symbol('RelayTrigger');

/**
 * Barrido de seguridad del outbox para **Vercel Cron** (`vercel.json`): Vercel envía
 * `Authorization: Bearer $CRON_SECRET`. Sin secreto configurado responde siempre 401.
 */
@ApiExcludeController()
@Controller('internal/outbox')
export class OutboxRelayController {
  constructor(
    private readonly config: AppConfig,
    @Inject(OUTBOX_RELAY) private readonly relay: OutboxRelay | null,
  ) {}

  @Public()
  @Get('relay')
  async run(@Headers('authorization') authorization?: string): Promise<RelayReport> {
    const secret = this.config.integration.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    if (this.relay === null) {
      throw new ServiceUnavailableException('Relay deshabilitado: falta ECOMMERCE_EVENTS_URL');
    }
    return this.relay.runOnce();
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Publica tras cada escritura exitosa (latencia de segundos en vez de esperar al Cron).
 * El trabajo corre después de responder (`waitUntil` en Vercel).
 */
@Injectable()
export class RelayAfterWriteInterceptor implements NestInterceptor {
  constructor(@Inject(RELAY_TRIGGER) private readonly trigger: RelayTrigger | null) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const method = context.switchToHttp().getRequest<Request>().method;
    if (this.trigger === null || !WRITE_METHODS.has(method)) return next.handle();
    const trigger = this.trigger;
    return next.handle().pipe(tap({ next: () => trigger.trigger() }));
  }
}
