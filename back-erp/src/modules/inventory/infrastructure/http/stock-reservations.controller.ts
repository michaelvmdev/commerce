import { timingSafeEqual } from 'node:crypto';
import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
  type RawBodyRequest,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { ApiExcludeController } from '@nestjs/swagger';
import { type Request } from 'express';
import {
  INTEGRATION_WEBHOOK_HEADERS,
  reserveStockRequestSchema,
  type ReserveStockResponse,
  verifyIntegrationWebhook,
} from '@commerce/contracts';
import { type Clock, type DomainError, type Result } from '@commerce/kernel';
import { AppConfig } from '../../../../config/app-config';
import { CLOCK } from '../../../../shared/application/tokens';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { ExpireReservationsCommand, ReserveStockCommand } from '../../application/reservation-commands';

/**
 * Reserva síncrona de stock (doc 17 §3.4): el e-commerce la llama ANTES de cobrar, firmada con el
 * mismo HMAC de los eventos (ADR 0003). 200 `reserved` | `insufficient_stock`; 401 firma; 409 una
 * línea ya reservada con otro SKU o cantidad; 422 cuerpo inválido.
 */
@ApiExcludeController()
@Controller()
export class StockReservationsController {
  constructor(
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly commandBus: CommandBus,
  ) {}

  @Public()
  @Post('stock-reservations')
  @HttpCode(200)
  async reserve(@Req() request: RawBodyRequest<Request>): Promise<ReserveStockResponse> {
    const secrets = this.config.integration.receiveSecrets;
    if (secrets.length === 0)
      throw new ServiceUnavailableException('Integración con el e-commerce no configurada');
    const verified = await verifyIntegrationWebhook({
      id: request.header(INTEGRATION_WEBHOOK_HEADERS.id),
      timestamp: request.header(INTEGRATION_WEBHOOK_HEADERS.timestamp),
      signature: request.header(INTEGRATION_WEBHOOK_HEADERS.signature),
      body: request.rawBody ?? new Uint8Array(),
      secrets,
      now: this.clock.now(),
    });
    if (!verified.ok) throw new UnauthorizedException(`Firma inválida (${verified.reason})`);
    const parsed = reserveStockRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new UnprocessableEntityException(
        `Reserva inválida: ${parsed.error.issues[0]?.message ?? 'cuerpo'}`,
      );
    }
    const result: Result<ReserveStockResponse, DomainError> = await this.commandBus.execute(
      new ReserveStockCommand(parsed.data),
    );
    return unwrapOrThrow(result);
  }

  /** Vercel Cron: libera las reservas de pagos que no llegaron (15 min). */
  @Public()
  @Get('internal/stock-reservations/expire')
  async expire(@Headers('authorization') authorization?: string): Promise<{ expired: number }> {
    const secret = this.config.integration.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commandBus.execute(new ExpireReservationsCommand());
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
