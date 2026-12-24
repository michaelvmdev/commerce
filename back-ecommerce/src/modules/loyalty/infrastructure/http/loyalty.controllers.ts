import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Res,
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
import { type DomainError, type Result } from '@commerce/kernel';
import { type Response } from 'express';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  IDEMPOTENCY_KEY_HEADER,
  IdempotentRequests,
} from '../../../../shared/infrastructure/idempotency/idempotent-requests';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';
import { CurrentCustomer, CustomerAuth } from '../../../customers/infrastructure/http/customer-auth';
import { type VerifiedCustomer } from '../../../customers/infrastructure/security/customer-security';
import { limaDayBounds } from '../../../feedback/infrastructure/http/feedback-dtos';
import {
  type AccountDetail,
  AdjustPointsCommand,
  CancelPointsCouponCommand,
  GetLoyaltyProgramQuery,
  GetMyLoyaltyQuery,
  GetPointsAccountQuery,
  GetPointsLiabilityQuery,
  type LiabilityReport,
  ListPointsAccountsQuery,
  ListPointsTransactionsQuery,
  type MaintenanceResult,
  type MyLoyalty,
  type ProgramDetail,
  RedeemPointsCommand,
  type RedeemResult,
  RunLoyaltyMaintenanceCommand,
  UpdateLoyaltyProgramCommand,
} from '../../application/loyalty-commands';
import { type AccountSummary, type TransactionView } from '../../application/ports';
import {
  AccountDetailDto,
  AccountListDto,
  AccountSummaryDto,
  AdjustPointsDto,
  BackofficeTransactionDto,
  BackofficeTransactionListDto,
  BalanceDto,
  CouponParamsDto,
  CustomerParamsDto,
  LiabilityDto,
  LiabilityQueryDto,
  ListAccountsQueryDto,
  MaintenanceResultDto,
  MyLoyaltyDto,
  ProgramDto,
  RedeemPointsDto,
  RedeemResultDto,
  TransactionDto,
  TransactionListDto,
  UpdateProgramDto,
} from './loyalty-dtos';

const MANAGE = 'ecommerce:loyalty.manage';

/**
 * Puntos del cliente (doc 08 §4): saldo, por llegar, lo que vence, historial y canje por un cupón
 * personal de monto fijo que se aplica en el carrito como cualquier cupón.
 */
@ApiTags('customer-loyalty')
@Controller('customers/me/loyalty')
@CustomerAuth()
export class CustomerLoyaltyController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    private readonly idempotency: IdempotentRequests,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Mis puntos',
    description:
      'Saldo, lo canjeable hoy, puntos por llegar (pedidos pagados que aún no se cierran), lo que vence en 30 días, las opciones de canje y los últimos cupones.',
  })
  @ApiOkResponse({ type: MyLoyaltyDto })
  async get(@CurrentCustomer() customer: VerifiedCustomer): Promise<MyLoyaltyDto> {
    const result = await this.queries.execute<GetMyLoyaltyQuery, Result<MyLoyalty, DomainError>>(
      new GetMyLoyaltyQuery(customer.customerId),
    );
    return MyLoyaltyDto.from(unwrapOrThrow(result));
  }

  @Get('transactions')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Historial de movimientos de puntos (los más recientes primero)' })
  @ApiOkResponse({ type: TransactionListDto })
  async transactions(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Query() query: PaginationQueryDto,
  ): Promise<TransactionListDto> {
    const page = await this.queries.execute<
      ListPointsTransactionsQuery,
      { items: TransactionView[]; total: number }
    >(new ListPointsTransactionsQuery(customer.customerId, query.page, query.pageSize));
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: page.total,
      items: page.items.map((t) => TransactionDto.from(t)),
    };
  }

  @Post('redemptions')
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.pointsRedeem)
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'UUID nuevo por canje' })
  @ApiOperation({
    summary: 'Canjea puntos por un cupón personal',
    description:
      'Descuenta los puntos (primero los que vencen antes) y crea un código de un solo uso, solo para esta cuenta, por el valor del canje y con compra mínima según el tope del programa. Vence a los días del programa; si vence sin usarse, los puntos vuelven solos.',
  })
  @ApiCreatedResponse({ type: RedeemResultDto })
  @ApiConflictResponse({
    description:
      'Programa inactivo, cuenta cerrada o demasiados cupones sin usar (`loyalty.too_many_coupons`)',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Monto que no es una opción del programa o puntos insuficientes (`loyalty.insufficient_points`)',
  })
  async redeem(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Body() body: RedeemPointsDto,
    @Res({ passthrough: true }) response: Response,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey?: string,
  ): Promise<RedeemResultDto> {
    const outcome = await this.idempotency.run(
      'loyalty_redeem',
      idempotencyKey,
      { who: customer.customerId, body },
      201,
      async () => {
        const result = await this.commands.execute<RedeemPointsCommand, Result<RedeemResult, DomainError>>(
          new RedeemPointsCommand(customer.customerId, body.points),
        );
        return RedeemResultDto.from(unwrapOrThrow(result));
      },
    );
    if (outcome.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return outcome.body;
  }

  @Delete('coupons/:couponId')
  @HttpCode(200)
  @RateLimit(RATE_LIMITS.pointsRedeem)
  @ApiOperation({ summary: 'Anula un cupón de puntos sin usar y devuelve los puntos' })
  @ApiOkResponse({ type: BalanceDto })
  @ApiNotFoundResponse({ description: 'No es un cupón de puntos de esta cuenta' })
  @ApiConflictResponse({
    description: 'Ya se usó, está en un pedido o venció (`loyalty.coupon_not_cancellable`)',
  })
  async cancel(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: CouponParamsDto,
  ): Promise<BalanceDto> {
    const result = await this.commands.execute<
      CancelPointsCouponCommand,
      Result<{ balance: number }, DomainError>
    >(new CancelPointsCouponCommand(customer.customerId, params.couponId));
    return unwrapOrThrow(result);
  }
}

/** Programa de puntos en el backoffice: configuración, cuentas, ajustes y pasivo. */
@ApiTags('backoffice · puntos')
@StaffAuth()
@Controller('backoffice/loyalty')
export class BackofficeLoyaltyController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get('program')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Configuración del programa con sus opciones de canje' })
  @ApiOkResponse({ type: ProgramDto })
  async program(): Promise<ProgramDto> {
    const result = await this.queries.execute<GetLoyaltyProgramQuery, Result<ProgramDetail, DomainError>>(
      new GetLoyaltyProgramQuery(),
    );
    return ProgramDto.from(unwrapOrThrow(result));
  }

  @Put('program')
  @RequirePermissions(MANAGE)
  @ApiOperation({
    summary: 'Cambia el programa (activarlo, puntos por sol, valor, montos de canje, vencimientos)',
    description:
      'No es retroactivo: los lotes ganados conservan su vencimiento y los cupones creados, su valor. Activarlo por primera vez fija desde cuándo acumulan los pedidos pagados.',
  })
  @ApiOkResponse({ type: ProgramDto })
  @ApiConflictResponse({ description: 'Otra persona lo cambió (`loyalty.version_mismatch`)' })
  @ApiUnprocessableEntityResponse({ description: 'Valores fuera de rango (`loyalty.invalid_program`)' })
  async updateProgram(@Body() body: UpdateProgramDto): Promise<ProgramDto> {
    const { version, ...settings } = body;
    const result = await this.commands.execute<
      UpdateLoyaltyProgramCommand,
      Result<ProgramDetail, DomainError>
    >(new UpdateLoyaltyProgramCommand(settings, version));
    return ProgramDto.from(unwrapOrThrow(result));
  }

  @Get('accounts')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Cuentas de puntos (búsqueda por correo o nombre)' })
  @ApiOkResponse({ type: AccountListDto })
  async accounts(@Query() query: ListAccountsQueryDto): Promise<AccountListDto> {
    const page = await this.queries.execute<
      ListPointsAccountsQuery,
      { items: AccountSummary[]; total: number }
    >(new ListPointsAccountsQuery({ q: query.q ?? null, page: query.page, pageSize: query.pageSize }));
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: page.total,
      items: page.items.map((a) => AccountSummaryDto.from(a)),
    };
  }

  @Get('accounts/:customerId')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Puntos de un cliente: saldo, por llegar, vencimientos y cupones' })
  @ApiOkResponse({ type: AccountDetailDto })
  @ApiNotFoundResponse({ description: '`loyalty.customer_not_found`' })
  async account(@Param() params: CustomerParamsDto): Promise<AccountDetailDto> {
    const result = await this.queries.execute<GetPointsAccountQuery, Result<AccountDetail, DomainError>>(
      new GetPointsAccountQuery(params.customerId),
    );
    return AccountDetailDto.from(unwrapOrThrow(result));
  }

  @Get('accounts/:customerId/transactions')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Movimientos de un cliente con su autor' })
  @ApiOkResponse({ type: BackofficeTransactionListDto })
  async accountTransactions(
    @Param() params: CustomerParamsDto,
    @Query() query: PaginationQueryDto,
  ): Promise<BackofficeTransactionListDto> {
    const page = await this.queries.execute<
      ListPointsTransactionsQuery,
      { items: TransactionView[]; total: number }
    >(new ListPointsTransactionsQuery(params.customerId, query.page, query.pageSize));
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: page.total,
      items: page.items.map((t) => BackofficeTransactionDto.fromView(t)),
    };
  }

  @Post('accounts/:customerId/adjustments')
  @RequirePermissions(MANAGE)
  @ApiOperation({
    summary: 'Ajuste manual con motivo (suma o resta)',
    description:
      'Una resta no deja la cuenta por debajo de cero; una suma forma un lote con el vencimiento del programa.',
  })
  @ApiCreatedResponse({ type: BalanceDto })
  @ApiNotFoundResponse({ description: '`loyalty.customer_not_found`' })
  @ApiUnprocessableEntityResponse({
    description: '`loyalty.invalid_adjustment`, `loyalty.invalid_reason` o `loyalty.insufficient_points`',
  })
  async adjust(
    @Param() params: CustomerParamsDto,
    @Body() body: AdjustPointsDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<BalanceDto> {
    const result = await this.commands.execute<AdjustPointsCommand, Result<{ balance: number }, DomainError>>(
      new AdjustPointsCommand(params.customerId, body.points, body.reason, staff.userId),
    );
    return unwrapOrThrow(result);
  }

  @Get('liability')
  @RequirePermissions(MANAGE)
  @ApiOperation({
    summary: 'Pasivo de puntos',
    description:
      'Puntos ganados, canjeados, devueltos, revertidos, vencidos y ajustados en el periodo (fechas de Lima; sin fechas, todo), el saldo vigente con su valor y lo que está en cupones sin usar.',
  })
  @ApiOkResponse({ type: LiabilityDto })
  async liability(@Query() query: LiabilityQueryDto): Promise<LiabilityDto> {
    const result = await this.queries.execute<GetPointsLiabilityQuery, Result<LiabilityReport, DomainError>>(
      new GetPointsLiabilityQuery(
        query.from === undefined ? null : limaDayBounds(query.from, 'start'),
        query.to === undefined ? null : limaDayBounds(query.to, 'end'),
      ),
    );
    return LiabilityDto.from(unwrapOrThrow(result));
  }
}

/** Vercel Cron: vencimientos, cupones vencidos sin usar, puntos de pedidos cerrados y reversiones. */
@ApiExcludeController()
@Controller('internal/loyalty')
export class LoyaltyMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('run')
  async run(@Headers('authorization') authorization?: string): Promise<MaintenanceResultDto> {
    const secret = this.config.cronSecret;
    const expected = Buffer.from(`Bearer ${secret ?? ''}`);
    const given = Buffer.from(authorization ?? '');
    if (secret === null || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<RunLoyaltyMaintenanceCommand, MaintenanceResult>(
      new RunLoyaltyMaintenanceCommand(),
    );
  }
}
