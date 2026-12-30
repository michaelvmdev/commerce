import { createHash, timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiExcludeController,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';
import { type Request, type Response } from 'express';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  IDEMPOTENCY_KEY_HEADER,
  IdempotentRequests,
} from '../../../../shared/infrastructure/idempotency/idempotent-requests';
import { CART_TOKEN_HEADER } from '../../../cart/infrastructure/http/cart.controllers';
import {
  ORDER_TOKEN_HEADER,
  requesterFingerprint,
  StoreOrderRequesters,
} from '../../../orders/infrastructure/http/order-requester';
import {
  clientContext,
  MaybeCustomer,
  OptionalCustomerAuth,
} from '../../../customers/infrastructure/http/customer-auth';
import { type VerifiedCustomer } from '../../../customers/infrastructure/security/customer-security';
import { type OrderRequester } from '../../../orders/application/order-commands';
import { OrderParamsDto } from '../../../orders/infrastructure/http/order-dtos';
import {
  GetPaymentSettingsQuery,
  HandlePaymentWebhookCommand,
  ListOrderPaymentsQuery,
  type OrderPayments,
  PayOrderCommand,
  type PayOutcome,
  type PaymentSettings,
  RefundOrderCommand,
  SyncPaymentCommand,
  type WebhookOutcome,
} from '../../application/payment-commands';
import {
  ListDisputesQuery,
  OpenDisputeCommand,
  ResolveDisputeCommand,
  SubmitDisputeEvidenceCommand,
} from '../../application/dispute-commands';
import { type DisputeSummary, PAYMENT_GATEWAY, type PaymentGateway } from '../../application/ports';
import {
  DisputeEvidenceRequestDto,
  DisputeListResponseDto,
  DisputeParamsDto,
  ListDisputesQueryDto,
  OpenDisputeRequestDto,
  OrderPaymentsResponseDto,
  PaymentParamsDto,
  PaymentSettingsResponseDto,
  PayOrderRequestDto,
  PayOrderResponseDto,
  RefundOrderRequestDto,
  ResolveDisputeRequestDto,
} from './payment-dtos';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';

/** Configuración pública para Culqi Checkout en la tienda. */
@ApiTags('store-payments')
@Controller('store/payments')
export class StorePaymentsController {
  constructor(private readonly queries: QueryBus) {}

  @Public()
  @Get('config')
  @Header('Cache-Control', 'public, s-maxage=300')
  @ApiOperation({ summary: 'Llave pública de Culqi y si la tienda puede cobrar' })
  @ApiOkResponse({ type: PaymentSettingsResponseDto })
  async config(): Promise<PaymentSettingsResponseDto> {
    const settings = await this.queries.execute<GetPaymentSettingsQuery, PaymentSettings>(
      new GetPaymentSettingsQuery(),
    );
    return PaymentSettingsResponseDto.from(settings);
  }
}

/**
 * Pago de un pedido `pending_payment` con el token de Culqi (doc 04 §3). Quien pide es el dueño
 * (JWT) o el invitado con el token del carrito que originó el pedido. Exige `Idempotency-Key`
 * (una nueva por intento): el doble clic no cobra dos veces.
 */
@ApiTags('store-orders')
@Controller('store/orders')
@OptionalCustomerAuth()
@ApiHeader({ name: 'X-Cart-Token', required: false, description: 'Token del carrito de invitado' })
@ApiHeader({ name: 'X-Order-Token', required: false, description: 'Enlace firmado del pedido de invitado' })
@ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Nueva por intento de pago' })
export class StoreOrderPaymentsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly idempotency: IdempotentRequests,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly requesters: StoreOrderRequesters,
  ) {}

  @Post(':orderId/payments')
  @RateLimit(RATE_LIMITS.paymentAttempt)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Paga el pedido con el token de Culqi (tarjeta o Yape)',
    description:
      'Aprobado → `paid` y el pedido queda confirmado. Si el banco pide 3DS → `requires_authentication`: completar la autenticación con la librería de Culqi y reintentar con `authentication3DS` (mismo token, nueva Idempotency-Key). Rechazado → 422 `payments.declined` con el mensaje para el cliente. Sin respuesta de Culqi → `processing`.',
  })
  @ApiOkResponse({ type: PayOrderResponseDto })
  @ApiConflictResponse({ description: 'Ya pagado, otro intento en curso o clave repetida' })
  @ApiUnprocessableEntityResponse({ description: 'Rechazado, pedido vencido o cancelado, token inválido' })
  @ApiServiceUnavailableResponse({ description: 'La tienda aún no tiene llaves de Culqi' })
  async pay(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() params: OrderParamsDto,
    @Body() body: PayOrderRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Headers(CART_TOKEN_HEADER) token?: string,
    @Headers(ORDER_TOKEN_HEADER) orderToken?: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey?: string,
  ): Promise<PayOrderResponseDto> {
    if (!this.gateway.enabled) {
      throw new ServiceUnavailableException('La tienda aún no puede recibir pagos');
    }
    const requester: OrderRequester = this.requesters.of(customer, params.orderId, token, orderToken);
    const who = requesterFingerprint(requester, (value) => createHash('sha256').update(value).digest('hex'));
    const scope = `payment:${params.orderId}`;
    const outcome = await this.idempotency.run(scope, idempotencyKey, { who, body }, 200, async () => {
      const result = await this.commands.execute<PayOrderCommand, Result<PayOutcome, DomainError>>(
        new PayOrderCommand(
          params.orderId,
          requester,
          PayOrderRequestDto.toInput(body),
          idempotencyKey!.trim(),
          clientContext(request),
        ),
      );
      return PayOrderResponseDto.from(unwrapOrThrow(result));
    });
    if (outcome.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return outcome.body;
  }
}

/**
 * Webhook de Culqi (CulqiPanel → Eventos → Webhooks, eventos de cargos). Con
 * `CULQI_WEBHOOK_USERNAME`/`PASSWORD` exige autenticación básica; en todo caso **no confía en el
 * cuerpo**: consulta el cargo a Culqi con la llave secreta antes de cambiar nada.
 */
@ApiExcludeController()
@Controller('payments/culqi')
export class CulqiWebhookController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  @Public()
  @Post('webhook')
  @HttpCode(200)
  async receive(
    @Body() body: unknown,
    @Req() request: Request & { rawBody?: Buffer },
    @Headers('authorization') authorization?: string,
  ): Promise<{ result: WebhookOutcome }> {
    const auth = this.config.culqi.webhookAuth;
    const expected =
      auth === null ? null : `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`;
    if (expected !== null && !sameText(authorization ?? '', expected)) {
      throw new UnauthorizedException('Credenciales del webhook inválidas');
    }
    if (!this.gateway.enabled) {
      // Sin llaves no se puede verificar el cargo: que Culqi reintente cuando estén.
      throw new ServiceUnavailableException('Pasarela no configurada');
    }
    const event = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const raw = request.rawBody ?? Buffer.from(JSON.stringify(body ?? null));
    const eventId =
      typeof event.id === 'string' && event.id.length > 0
        ? event.id
        : `sha256:${createHash('sha256').update(raw).digest('hex')}`;
    const result = await this.commands.execute<HandlePaymentWebhookCommand, WebhookOutcome>(
      new HandlePaymentWebhookCommand(
        eventId,
        typeof event.type === 'string' ? event.type : 'unknown',
        decodeData(event.data),
        body ?? null,
        expected !== null,
      ),
    );
    return { result };
  }
}

/** Culqi envía `data` como texto JSON en algunos eventos y como objeto en otros. */
function decodeData(data: unknown): unknown {
  if (typeof data !== 'string') return data ?? null;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return null;
  }
}

const READ = 'ecommerce:orders.read';
const MANAGE = 'ecommerce:orders.manage';
const REFUND = 'ecommerce:payments.refund';

/** Pagos y devoluciones en el backoffice (atención al cliente, tesorería). */
@ApiTags('backoffice · pagos')
@StaffAuth()
@Controller('backoffice')
export class BackofficePaymentsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get('orders/:orderId/payments')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Pagos del pedido con sus intentos y devoluciones' })
  @ApiOkResponse({ type: OrderPaymentsResponseDto })
  async list(@Param() params: OrderParamsDto): Promise<OrderPaymentsResponseDto> {
    const result = await this.queries.execute<ListOrderPaymentsQuery, Result<OrderPayments, DomainError>>(
      new ListOrderPaymentsQuery(params.orderId),
    );
    return OrderPaymentsResponseDto.from(unwrapOrThrow(result));
  }

  @Post('orders/:orderId/refunds')
  @HttpCode(200)
  @RequirePermissions(REFUND)
  @ApiOperation({
    summary: 'Devuelve total o parcialmente lo cobrado (y opcionalmente cancela el pedido)',
    description:
      'La devolución se pide a Culqi y, confirmada, el pedido queda `partially_refunded` o `refunded`. Con `cancelOrder` (solo devolución total de un pedido sin preparar) el pedido se cancela y los cupones se liberan.',
  })
  @ApiOkResponse({ type: OrderPaymentsResponseDto })
  @ApiConflictResponse({ description: 'Pedido cambiado o devolución pendiente' })
  @ApiUnprocessableEntityResponse({ description: 'Monto inválido, sin pago o Culqi la rechazó' })
  async refund(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: OrderParamsDto,
    @Body() body: RefundOrderRequestDto,
  ): Promise<OrderPaymentsResponseDto> {
    const result = await this.commands.execute<RefundOrderCommand, Result<OrderPayments, DomainError>>(
      new RefundOrderCommand(
        params.orderId,
        staff.userId,
        body.amountCents,
        body.reason,
        body.cancelOrder ?? false,
        body.version,
      ),
    );
    return OrderPaymentsResponseDto.from(unwrapOrThrow(result));
  }

  @Post('payments/:paymentId/sync')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({
    summary: 'Concilia el pago con Culqi',
    description:
      'Consulta el cargo en Culqi: aplica un cobro aprobado que no se registró y resuelve una devolución pendiente.',
  })
  @ApiOkResponse({ type: OrderPaymentsResponseDto })
  async sync(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: PaymentParamsDto,
  ): Promise<OrderPaymentsResponseDto> {
    const result = await this.commands.execute<SyncPaymentCommand, Result<OrderPayments, DomainError>>(
      new SyncPaymentCommand(params.paymentId, staff.userId),
    );
    return OrderPaymentsResponseDto.from(unwrapOrThrow(result));
  }

  // ─── Contracargos (doc 04 §5.1) ─────────────────────────────────────────────

  @Get('disputes')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Contracargos: en curso primero (por fecha límite de la defensa)' })
  @ApiOkResponse({ type: DisputeListResponseDto })
  async disputes(@Query() query: ListDisputesQueryDto): Promise<DisputeListResponseDto> {
    const filter = query.toFilter();
    const result = await this.queries.execute<ListDisputesQuery, { items: DisputeSummary[]; total: number }>(
      new ListDisputesQuery(filter),
    );
    return DisputeListResponseDto.from(result, filter);
  }

  @Post('orders/:orderId/disputes')
  @RequirePermissions(REFUND)
  @ApiOperation({
    summary: 'Registra un contracargo que informó Culqi',
    description:
      'El pago y el pedido quedan `disputed` (no se puede devolver mientras tanto) y `ChargeDisputed` va al ERP para la cuenta por cobrar a Culqi.',
  })
  @ApiOkResponse({ type: OrderPaymentsResponseDto })
  @ApiConflictResponse({ description: 'Pedido cambiado, contracargo abierto o devolución pendiente' })
  @ApiUnprocessableEntityResponse({ description: 'Monto inválido o pedido sin cobro' })
  async openDispute(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: OrderParamsDto,
    @Body() body: OpenDisputeRequestDto,
  ): Promise<OrderPaymentsResponseDto> {
    const result = await this.commands.execute<OpenDisputeCommand, Result<OrderPayments, DomainError>>(
      new OpenDisputeCommand(
        params.orderId,
        staff.userId,
        {
          amountCents: body.amountCents,
          reason: body.reason ?? null,
          providerDisputeId: body.providerDisputeId ?? null,
          evidenceDueAt: body.evidenceDueAt ?? null,
        },
        body.version,
      ),
    );
    return OrderPaymentsResponseDto.from(unwrapOrThrow(result));
  }

  @Post('disputes/:disputeId/evidence')
  @HttpCode(200)
  @RequirePermissions(REFUND)
  @ApiOperation({ summary: 'Anota la defensa presentada a Culqi' })
  @ApiOkResponse({ type: OrderPaymentsResponseDto })
  async disputeEvidence(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: DisputeParamsDto,
    @Body() body: DisputeEvidenceRequestDto,
  ): Promise<OrderPaymentsResponseDto> {
    const result = await this.commands.execute<
      SubmitDisputeEvidenceCommand,
      Result<OrderPayments, DomainError>
    >(new SubmitDisputeEvidenceCommand(params.disputeId, staff.userId, body.notes));
    return OrderPaymentsResponseDto.from(unwrapOrThrow(result));
  }

  @Post('disputes/:disputeId/resolution')
  @HttpCode(200)
  @RequirePermissions(REFUND)
  @ApiOperation({
    summary: 'Registra el resultado del contracargo',
    description:
      'Ganado: el pago vuelve a como estaba. Perdido: el monto cuenta como devuelto. `DisputeResolved` va al ERP.',
  })
  @ApiOkResponse({ type: OrderPaymentsResponseDto })
  @ApiConflictResponse({ description: 'Ya resuelto o pago cambiado' })
  async resolveDispute(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: DisputeParamsDto,
    @Body() body: ResolveDisputeRequestDto,
  ): Promise<OrderPaymentsResponseDto> {
    const result = await this.commands.execute<ResolveDisputeCommand, Result<OrderPayments, DomainError>>(
      new ResolveDisputeCommand(params.disputeId, staff.userId, body.outcome),
    );
    return OrderPaymentsResponseDto.from(unwrapOrThrow(result));
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
