import {
  Controller,
  HttpCode,
  Inject,
  Post,
  type RawBodyRequest,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { type Request } from 'express';
import { INTEGRATION_WEBHOOK_HEADERS, verifyIntegrationWebhook } from '@commerce/contracts';
import { type Clock } from '@commerce/kernel';
import { AppConfig } from '../../../../config/app-config';
import { CLOCK } from '../../../../shared/application/tokens';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { type ReceivedEvent, ReceiveEcommerceEvent } from '../../application/receive-ecommerce-event';

/**
 * Endpoint de eventos del e-commerce (ADR 0003). Lo llama el relay del outbox de back-ecommerce con un
 * POST firmado (HMAC, cabeceras `webhook-*`). Respuestas: 200 procesado/duplicado/atrasado,
 * 401 firma inválida, 409 reintentar más tarde, 422 inválido o sin consumidor.
 */
@ApiExcludeController()
@Controller('integration')
export class EcommerceEventsController {
  constructor(
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly receive: ReceiveEcommerceEvent,
  ) {}

  @Public()
  @Post('ecommerce-events')
  @HttpCode(200)
  async receiveEvent(@Req() request: RawBodyRequest<Request>): Promise<ReceivedEvent> {
    const secrets = this.config.integration.receiveSecrets;
    if (secrets.length === 0) {
      throw new ServiceUnavailableException('Integración con el e-commerce no configurada');
    }
    const verified = await verifyIntegrationWebhook({
      id: request.header(INTEGRATION_WEBHOOK_HEADERS.id),
      timestamp: request.header(INTEGRATION_WEBHOOK_HEADERS.timestamp),
      signature: request.header(INTEGRATION_WEBHOOK_HEADERS.signature),
      // La firma cubre los bytes recibidos (NestFactory con `rawBody: true`).
      body: request.rawBody ?? new Uint8Array(),
      secrets,
      now: this.clock.now(),
    });
    if (!verified.ok) throw new UnauthorizedException(`Firma del evento inválida (${verified.reason})`);
    return unwrapOrThrow(await this.receive.execute(request.body));
  }
}
