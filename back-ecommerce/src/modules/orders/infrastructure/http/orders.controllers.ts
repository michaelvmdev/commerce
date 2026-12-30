import { createHash, timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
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
  ApiCreatedResponse,
  ApiExcludeController,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { DomainError, type Result } from '@commerce/kernel';
import { type Request, type Response } from 'express';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { DomainErrorException, unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  IDEMPOTENCY_KEY_HEADER,
  IdempotentRequests,
} from '../../../../shared/infrastructure/idempotency/idempotent-requests';
import { type CartIdentity } from '../../../cart/application/cart-access';
import { CART_TOKEN_HEADER } from '../../../cart/infrastructure/http/cart.controllers';
import {
  clientContext,
  CurrentCustomer,
  CustomerAuth,
  MaybeCustomer,
  OptionalCustomerAuth,
} from '../../../customers/infrastructure/http/customer-auth';
import { type VerifiedCustomer } from '../../../customers/infrastructure/security/customer-security';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';
import { PlaceOrderCommand } from '../../application/checkout';
import { type GuestOrderAccessGrant, LookupGuestOrderQuery } from '../../application/guest-order-lookup';
import { ORDER_TOKEN_HEADER, StoreOrderRequesters } from './order-requester';
import {
  CancelOrderCommand,
  type ExpireOrdersResult,
  CompleteOrdersCommand,
  type CompleteOrdersResult,
  ExpireOrdersCommand,
  GetOrderQuery,
  ListOrdersQuery,
} from '../../application/order-commands';
import { GetOrderDocumentsQuery, type OrderDocument } from '../../application/order-documents';
import { GetOrderShipmentsQuery } from '../../application/order-shipments';
import { type OrderShipment } from '../../domain/order-shipments';
import { type OrderSummary } from '../../application/ports';
import { type OrderProps } from '../../domain/order';
import {
  BackofficeOrderResponseDto,
  CheckoutRequestDto,
  GuestOrderAccessResponseDto,
  LookupGuestOrderRequestDto,
  ListOrdersQueryDto,
  OrderDocumentDto,
  OrderShipmentDto,
  OrderListResponseDto,
  OrderParamsDto,
  OrderResponseDto,
  StaffCancelOrderRequestDto,
  StoreCancelOrderRequestDto,
} from './order-dtos';

/**
 * Checkout de la tienda (doc 04): crea el pedido `pending_payment` desde el carrito de quien pide
 * (cliente con JWT o invitado con `X-Cart-Token`). Exige `Idempotency-Key` (un UUID por intento):
 * repetir la petición devuelve el mismo pedido sin crear otro.
 */
@ApiTags('store-checkout')
@Controller('store/checkout')
@OptionalCustomerAuth()
@ApiHeader({ name: 'X-Cart-Token', required: false, description: 'Token del carrito de invitado' })
@ApiHeader({ name: 'Idempotency-Key', required: true, description: 'UUID nuevo por intento de confirmación' })
export class StoreCheckoutController {
  constructor(
    private readonly commands: CommandBus,
    private readonly idempotency: IdempotentRequests,
  ) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Confirma el carrito y crea el pedido pendiente de pago',
    description:
      'Recalcula precios, promociones (con el correo del invitado) y envío; si el total no es el que el cliente vio (`expectedTotalCents`) responde 409 `checkout.total_changed`. Congela líneas, descuentos, IGV, dirección, comprobante y envío, reserva los canjes de promociones y convierte el carrito. El pedido vence a los 30 minutos si no se paga.',
  })
  @ApiCreatedResponse({ type: OrderResponseDto })
  @ApiConflictResponse({
    description: 'Total cambiado, carrito cambiado, promoción agotada o petición en curso',
  })
  @ApiUnprocessableEntityResponse({ description: 'Datos inválidos, carrito no listo o sin envío' })
  async place(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Body() body: CheckoutRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Headers(CART_TOKEN_HEADER) token?: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey?: string,
  ): Promise<OrderResponseDto> {
    const checkout = CheckoutRequestDto.toRequest(body);
    if (checkout === null) {
      throw new DomainErrorException(
        DomainError.validation(
          'checkout.address_required',
          'Indica la dirección de entrega: `shippingAddressId` (de tu libreta) o `shippingAddress`',
        ),
      );
    }
    const identity: CartIdentity =
      customer !== null
        ? { kind: 'customer', customerId: customer.customerId }
        : { kind: 'guest', token: token?.trim() || null };
    // La huella incluye quién pide (el token, hasheado) para que nadie repita la clave de otro.
    const who =
      identity.kind === 'customer'
        ? `customer:${identity.customerId}`
        : `guest:${createHash('sha256')
            .update(identity.token ?? '')
            .digest('hex')}`;
    const outcome = await this.idempotency.run('checkout', idempotencyKey, { who, body }, 201, async () => {
      const result = await this.commands.execute<PlaceOrderCommand, Result<OrderProps, DomainError>>(
        new PlaceOrderCommand(identity, checkout, clientContext(request)),
      );
      return OrderResponseDto.from(unwrapOrThrow(result));
    });
    if (outcome.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return outcome.body;
  }
}

/** Pedidos del cliente (con sesión) o del invitado (con el token del carrito que los originó). */
@ApiTags('store-orders')
@Controller('store/orders')
@OptionalCustomerAuth()
@ApiHeader({ name: 'X-Cart-Token', required: false, description: 'Token del carrito de invitado' })
@ApiHeader({ name: 'X-Order-Token', required: false, description: 'Enlace firmado del pedido de invitado' })
export class StoreOrdersController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    private readonly requesters: StoreOrderRequesters,
  ) {}

  @Post('lookup')
  @RateLimit(RATE_LIMITS.orderLookup)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Seguimiento de un pedido de invitado con su número y el correo del pedido',
    description:
      'Entrega el enlace firmado del pedido (`accessToken`, para la cabecera `X-Order-Token`). Un número que no existe y un correo que no coincide responden igual (404). Si el pedido ya está en una cuenta, 409 `orders.lookup_account_order`: se ve iniciando sesión.',
  })
  @ApiOkResponse({ type: GuestOrderAccessResponseDto })
  @ApiNotFoundResponse({ description: 'No existe o el correo no coincide (`orders.lookup_not_found`)' })
  @ApiConflictResponse({ description: 'El pedido está en una cuenta (`orders.lookup_account_order`)' })
  async lookup(@Body() body: LookupGuestOrderRequestDto): Promise<GuestOrderAccessResponseDto> {
    const result = await this.queries.execute<
      LookupGuestOrderQuery,
      Result<GuestOrderAccessGrant, DomainError>
    >(new LookupGuestOrderQuery(LookupGuestOrderRequestDto.number(body), body.email));
    if (!result.ok && result.error.code === 'orders.lookup_unavailable') {
      throw new ServiceUnavailableException(result.error.message);
    }
    return unwrapOrThrow(result);
  }

  @Get()
  @CustomerAuth()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Mis pedidos (más recientes primero)' })
  @ApiOkResponse({ type: OrderListResponseDto })
  async list(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Query() query: ListOrdersQueryDto,
  ): Promise<OrderListResponseDto> {
    const result = await this.queries.execute<ListOrdersQuery, { items: OrderSummary[]; total: number }>(
      new ListOrdersQuery(
        customer.customerId,
        query.status ?? null,
        query.q ?? null,
        query.page,
        query.pageSize,
      ),
    );
    return OrderListResponseDto.from(result, query);
  }

  @Get(':orderId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Detalle del pedido (página de confirmación y «mis pedidos»)' })
  @ApiOkResponse({ type: OrderResponseDto })
  @ApiNotFoundResponse({ description: 'No existe o no es de quien pide' })
  async get(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() params: OrderParamsDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
    @Headers(ORDER_TOKEN_HEADER) orderToken?: string,
  ): Promise<OrderResponseDto> {
    const result = await this.queries.execute<GetOrderQuery, Result<OrderProps, DomainError>>(
      new GetOrderQuery(params.orderId, this.requesters.of(customer, params.orderId, token, orderToken)),
    );
    return OrderResponseDto.from(unwrapOrThrow(result));
  }

  @Get(':orderId/documents')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Boletas, facturas y notas de crédito del pedido (aceptadas por SUNAT)' })
  @ApiOkResponse({ type: [OrderDocumentDto] })
  @ApiNotFoundResponse({ description: 'No existe o no es de quien pide' })
  async documents(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() params: OrderParamsDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
    @Headers(ORDER_TOKEN_HEADER) orderToken?: string,
  ): Promise<OrderDocumentDto[]> {
    const result = await this.queries.execute<GetOrderDocumentsQuery, Result<OrderDocument[], DomainError>>(
      new GetOrderDocumentsQuery(
        params.orderId,
        this.requesters.of(customer, params.orderId, token, orderToken),
      ),
    );
    return unwrapOrThrow(result).map((document) => OrderDocumentDto.from(document));
  }

  @Get(':orderId/shipments')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Despachos del pedido: courier, guía, seguimiento y entrega' })
  @ApiOkResponse({ type: [OrderShipmentDto] })
  @ApiNotFoundResponse({ description: 'No existe o no es de quien pide' })
  async shipments(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() params: OrderParamsDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
    @Headers(ORDER_TOKEN_HEADER) orderToken?: string,
  ): Promise<OrderShipmentDto[]> {
    const result = await this.queries.execute<GetOrderShipmentsQuery, Result<OrderShipment[], DomainError>>(
      new GetOrderShipmentsQuery(
        params.orderId,
        this.requesters.of(customer, params.orderId, token, orderToken),
      ),
    );
    return unwrapOrThrow(result).map((shipment) => OrderShipmentDto.from(shipment));
  }

  @Post(':orderId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Cancela un pedido pendiente de pago (libera los cupones)' })
  @ApiOkResponse({ type: OrderResponseDto })
  @ApiUnprocessableEntityResponse({ description: 'Ya pagado o ya cancelado' })
  async cancel(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() params: OrderParamsDto,
    @Body() body: StoreCancelOrderRequestDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
    @Headers(ORDER_TOKEN_HEADER) orderToken?: string,
  ): Promise<OrderResponseDto> {
    const result = await this.commands.execute<CancelOrderCommand, Result<OrderProps, DomainError>>(
      new CancelOrderCommand(
        params.orderId,
        this.requesters.of(customer, params.orderId, token, orderToken),
        body.reason ?? null,
        null,
      ),
    );
    return OrderResponseDto.from(unwrapOrThrow(result));
  }
}

const READ = 'ecommerce:orders.read';
const MANAGE = 'ecommerce:orders.manage';

/** Pedidos en el backoffice (atención al cliente, ventas). */
@ApiTags('backoffice · pedidos')
@StaffAuth()
@Controller('backoffice/orders')
export class BackofficeOrdersController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get()
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Busca pedidos por número o correo y estado' })
  @ApiOkResponse({ type: OrderListResponseDto })
  async list(@Query() query: ListOrdersQueryDto): Promise<OrderListResponseDto> {
    const result = await this.queries.execute<ListOrdersQuery, { items: OrderSummary[]; total: number }>(
      new ListOrdersQuery(null, query.status ?? null, query.q ?? null, query.page, query.pageSize),
    );
    return OrderListResponseDto.from(result, query);
  }

  @Get(':orderId')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Pedido con historial completo y canjes' })
  @ApiOkResponse({ type: BackofficeOrderResponseDto })
  async get(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: OrderParamsDto,
  ): Promise<BackofficeOrderResponseDto> {
    const result = await this.queries.execute<GetOrderQuery, Result<OrderProps, DomainError>>(
      new GetOrderQuery(params.orderId, { kind: 'staff', staffId: staff.userId }),
    );
    return BackofficeOrderResponseDto.from(unwrapOrThrow(result));
  }

  @Get(':orderId/documents')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Comprobantes electrónicos del pedido emitidos por el ERP' })
  @ApiOkResponse({ type: [OrderDocumentDto] })
  async documents(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: OrderParamsDto,
  ): Promise<OrderDocumentDto[]> {
    const result = await this.queries.execute<GetOrderDocumentsQuery, Result<OrderDocument[], DomainError>>(
      new GetOrderDocumentsQuery(params.orderId, { kind: 'staff', staffId: staff.userId }),
    );
    return unwrapOrThrow(result).map((document) => OrderDocumentDto.from(document));
  }

  @Get(':orderId/shipments')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Despachos del pedido informados por el ERP' })
  @ApiOkResponse({ type: [OrderShipmentDto] })
  async shipments(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: OrderParamsDto,
  ): Promise<OrderShipmentDto[]> {
    const result = await this.queries.execute<GetOrderShipmentsQuery, Result<OrderShipment[], DomainError>>(
      new GetOrderShipmentsQuery(params.orderId, { kind: 'staff', staffId: staff.userId }),
    );
    return unwrapOrThrow(result).map((shipment) => OrderShipmentDto.from(shipment));
  }

  @Post(':orderId/cancel')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Cancela un pedido pendiente de pago (con motivo y versión)' })
  @ApiOkResponse({ type: BackofficeOrderResponseDto })
  @ApiConflictResponse({ description: 'El pedido cambió (`orders.version_mismatch`)' })
  async cancel(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: OrderParamsDto,
    @Body() body: StaffCancelOrderRequestDto,
  ): Promise<BackofficeOrderResponseDto> {
    const result = await this.commands.execute<CancelOrderCommand, Result<OrderProps, DomainError>>(
      new CancelOrderCommand(
        params.orderId,
        { kind: 'staff', staffId: staff.userId },
        body.reason,
        body.version,
      ),
    );
    return BackofficeOrderResponseDto.from(unwrapOrThrow(result));
  }
}

/**
 * Vencimiento de pedidos impagos y cierre de los entregados para **Vercel Cron** (`vercel.json`), con
 * `Authorization: Bearer $CRON_SECRET`. Sin secreto responde siempre 401.
 */
@ApiExcludeController()
@Controller('internal/orders')
export class OrderMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('expire')
  async expire(@Headers('authorization') authorization?: string): Promise<ExpireOrdersResult> {
    this.assertCron(authorization);
    return this.commands.execute<ExpireOrdersCommand, ExpireOrdersResult>(new ExpireOrdersCommand());
  }

  /** Diario: cierra los pedidos entregados cuyo plazo de devolución venció. */
  @Public()
  @Get('complete')
  async complete(@Headers('authorization') authorization?: string): Promise<CompleteOrdersResult> {
    this.assertCron(authorization);
    return this.commands.execute<CompleteOrdersCommand, CompleteOrdersResult>(new CompleteOrdersCommand());
  }

  private assertCron(authorization: string | undefined): void {
    const secret = this.config.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
