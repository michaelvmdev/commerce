import { createHash } from 'node:crypto';
import { Body, Controller, Get, Header, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';
import { type Response } from 'express';

import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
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
import { MaybeCustomer, OptionalCustomerAuth } from '../../../customers/infrastructure/http/customer-auth';
import { type VerifiedCustomer } from '../../../customers/infrastructure/security/customer-security';
import { type ReturnSummary } from '../../application/ports';
import {
  CancelReturnCommand,
  DecideReturnCommand,
  GetReturnOptionsQuery,
  GetReturnQuery,
  ListOrderReturnsQuery,
  ListReturnsQuery,
  RefundReturnCommand,
  RequestReturnCommand,
  type ReturnDetail,
  type ReturnOptions,
} from '../../application/return-commands';
import { type ReturnRequestProps } from '../../domain/return-request';
import {
  BackofficeReturnResponseDto,
  ListReturnsQueryDto,
  OrderReturnItemParamsDto,
  OrderReturnParamsDto,
  RejectReturnDto,
  RequestReturnDto,
  ReturnListResponseDto,
  ReturnOptionsDto,
  ReturnParamsDto,
  ReturnResponseDto,
  VersionDto,
} from './return-dtos';

/**
 * Devoluciones del pedido en la tienda (doc 06 §3): el cliente con sesión, o el invitado con el
 * token del carrito que originó el pedido, ve qué puede devolver, la pide y puede desistir mientras
 * espera revisión.
 */
@ApiTags('store-returns')
@Controller('store/orders/:orderId/returns')
@OptionalCustomerAuth()
@ApiHeader({ name: 'X-Cart-Token', required: false, description: 'Token del carrito de invitado' })
@ApiHeader({ name: 'X-Order-Token', required: false, description: 'Enlace firmado del pedido de invitado' })
export class StoreReturnsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    private readonly idempotency: IdempotentRequests,
    private readonly requesters: StoreOrderRequesters,
  ) {}

  @Get('options')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Qué se puede devolver hoy y con qué motivos',
    description:
      'Por línea: unidades entregadas, ya en otra devolución, las que se pueden devolver y el último día (30 días desde la entrega, hora de Lima). Los regalos no se devuelven solos.',
  })
  @ApiOkResponse({ type: ReturnOptionsDto })
  @ApiNotFoundResponse({ description: 'No existe o no es de quien pide' })
  async options(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() params: OrderReturnParamsDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
    @Headers(ORDER_TOKEN_HEADER) orderToken?: string,
  ): Promise<ReturnOptionsDto> {
    const result = await this.queries.execute<GetReturnOptionsQuery, Result<ReturnOptions, DomainError>>(
      new GetReturnOptionsQuery(
        params.orderId,
        this.requesters.of(customer, params.orderId, token, orderToken),
      ),
    );
    return ReturnOptionsDto.from(unwrapOrThrow(result));
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Devoluciones del pedido' })
  @ApiOkResponse({ type: [ReturnResponseDto] })
  @ApiNotFoundResponse({ description: 'No existe o no es de quien pide' })
  async list(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() params: OrderReturnParamsDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
    @Headers(ORDER_TOKEN_HEADER) orderToken?: string,
  ): Promise<ReturnResponseDto[]> {
    const result = await this.queries.execute<
      ListOrderReturnsQuery,
      Result<ReturnRequestProps[], DomainError>
    >(
      new ListOrderReturnsQuery(
        params.orderId,
        this.requesters.of(customer, params.orderId, token, orderToken),
      ),
    );
    return unwrapOrThrow(result).map((request) => ReturnResponseDto.from(request));
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'UUID nuevo por solicitud' })
  @ApiOperation({
    summary: 'Pide la devolución de productos entregados',
    description:
      'Calcula el reembolso estimado (precio efectivo prorrateado de las unidades, más el envío si la tienda paga el retorno). Se aprueba sola si el motivo es reponible; un defecto o un daño lo revisa el personal. Envía la constancia por correo.',
  })
  @ApiCreatedResponse({ type: ReturnResponseDto })
  @ApiUnprocessableEntityResponse({
    description:
      'Motivo inexistente, producto no entregado, plazo vencido, cantidad inválida o falta el comentario',
  })
  async request(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() params: OrderReturnParamsDto,
    @Body() body: RequestReturnDto,
    @Res({ passthrough: true }) response: Response,
    @Headers(CART_TOKEN_HEADER) token?: string,
    @Headers(ORDER_TOKEN_HEADER) orderToken?: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey?: string,
  ): Promise<ReturnResponseDto> {
    const requester = this.requesters.of(customer, params.orderId, token, orderToken);
    const who = requesterFingerprint(requester, (value) => createHash('sha256').update(value).digest('hex'));
    const outcome = await this.idempotency.run(
      'returns',
      idempotencyKey,
      { who, orderId: params.orderId, body },
      201,
      async () => {
        const result = await this.commands.execute<
          RequestReturnCommand,
          Result<ReturnRequestProps, DomainError>
        >(
          new RequestReturnCommand(params.orderId, requester, {
            reasonCode: body.reasonCode,
            items: body.items.map((item) => ({ orderLineId: item.orderLineId, quantity: item.quantity })),
            comment: body.comment ?? null,
          }),
        );
        return ReturnResponseDto.from(unwrapOrThrow(result));
      },
    );
    if (outcome.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return outcome.body;
  }

  @Post(':returnId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Desiste de una devolución que aún espera revisión' })
  @ApiOkResponse({ type: ReturnResponseDto })
  @ApiConflictResponse({ description: 'Ya fue revisada (`returns.not_cancellable`)' })
  async cancel(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() params: OrderReturnItemParamsDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
    @Headers(ORDER_TOKEN_HEADER) orderToken?: string,
  ): Promise<ReturnResponseDto> {
    const result = await this.commands.execute<CancelReturnCommand, Result<ReturnRequestProps, DomainError>>(
      new CancelReturnCommand(
        params.orderId,
        params.returnId,
        this.requesters.of(customer, params.orderId, token, orderToken),
      ),
    );
    return ReturnResponseDto.from(unwrapOrThrow(result));
  }
}

const READ = 'ecommerce:orders.read';
const MANAGE = 'ecommerce:returns.manage';
const REFUND = 'ecommerce:payments.refund';

/** Devoluciones en el backoffice (atención al cliente): revisión y reembolso tras la inspección. */
@ApiTags('backoffice · devoluciones')
@StaffAuth()
@Controller('backoffice/returns')
export class BackofficeReturnsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get()
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Bandeja de devoluciones (las que esperan revisión primero)' })
  @ApiOkResponse({ type: ReturnListResponseDto })
  async list(@Query() query: ListReturnsQueryDto): Promise<ReturnListResponseDto> {
    const result = await this.queries.execute<ListReturnsQuery, { items: ReturnSummary[]; total: number }>(
      new ListReturnsQuery({
        status: query.status ?? null,
        q: query.q?.trim() || null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return ReturnListResponseDto.from(result, query);
  }

  @Get(':returnId')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Detalle con la inspección y el estado del reembolso' })
  @ApiOkResponse({ type: BackofficeReturnResponseDto })
  @ApiNotFoundResponse()
  async get(@Param() params: ReturnParamsDto): Promise<BackofficeReturnResponseDto> {
    return this.detail(params.returnId);
  }

  @Post(':returnId/approve')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Aprueba la devolución (el ERP abre la recepción)' })
  @ApiOkResponse({ type: BackofficeReturnResponseDto })
  @ApiConflictResponse({ description: 'Ya revisada o versión distinta' })
  async approve(
    @Param() params: ReturnParamsDto,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<BackofficeReturnResponseDto> {
    unwrapOrThrow(
      await this.commands.execute<DecideReturnCommand, Result<ReturnRequestProps, DomainError>>(
        new DecideReturnCommand(params.returnId, staff.userId, body.version, { approve: true }),
      ),
    );
    return this.detail(params.returnId);
  }

  @Post(':returnId/reject')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Rechaza la devolución con un motivo que se le comunica al cliente' })
  @ApiOkResponse({ type: BackofficeReturnResponseDto })
  @ApiConflictResponse({ description: 'Ya revisada o versión distinta' })
  async reject(
    @Param() params: ReturnParamsDto,
    @Body() body: RejectReturnDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<BackofficeReturnResponseDto> {
    unwrapOrThrow(
      await this.commands.execute<DecideReturnCommand, Result<ReturnRequestProps, DomainError>>(
        new DecideReturnCommand(params.returnId, staff.userId, body.version, {
          approve: false,
          reason: body.reason,
        }),
      ),
    );
    return this.detail(params.returnId);
  }

  @Post(':returnId/refund')
  @HttpCode(200)
  @RequirePermissions(REFUND)
  @ApiOperation({
    summary: 'Reembolsa por Culqi lo aprobado en la inspección',
    description:
      'Devuelve `approvedRefundCents` al medio de pago y resuelve la devolución; el ERP emite la nota de crédito (`RefundCompleted`). Si ya hay un reembolso confirmado, solo la resuelve.',
  })
  @ApiOkResponse({ type: BackofficeReturnResponseDto })
  @ApiConflictResponse({
    description:
      'Sin inspeccionar, reembolso pendiente de confirmar (`payments.refund_pending`) o versión distinta',
  })
  @ApiUnprocessableEntityResponse({ description: 'Culqi rechazó el reembolso' })
  async refund(
    @Param() params: ReturnParamsDto,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<BackofficeReturnResponseDto> {
    unwrapOrThrow(
      await this.commands.execute<RefundReturnCommand, Result<ReturnRequestProps, DomainError>>(
        new RefundReturnCommand(params.returnId, staff.userId, body.version),
      ),
    );
    return this.detail(params.returnId);
  }

  private async detail(returnId: string): Promise<BackofficeReturnResponseDto> {
    const result = await this.queries.execute<GetReturnQuery, Result<ReturnDetail, DomainError>>(
      new GetReturnQuery(returnId),
    );
    return BackofficeReturnResponseDto.fromDetail(unwrapOrThrow(result));
  }
}
