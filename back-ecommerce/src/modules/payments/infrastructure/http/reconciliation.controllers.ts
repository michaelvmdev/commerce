import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiExcludeController,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { PAYMENT_GATEWAY, type PaymentGateway } from '../../application/ports';
import {
  GetPaymentReconciliationQuery,
  ListPaymentReconciliationsQuery,
  ReviewPaymentReconciliationCommand,
  RunPaymentReconciliationCommand,
} from '../../application/reconciliation-commands';
import { type PaymentReconciliationProps } from '../../domain/reconciliation';
import {
  ListReconciliationsQueryDto,
  ReconciliationDateParamsDto,
  ReconciliationListResponseDto,
  ReconciliationResponseDto,
  ReviewReconciliationRequestDto,
  RunReconciliationRequestDto,
} from './reconciliation-dtos';

/** Tesorería: cuadra la operación diaria con Culqi. */
const RECONCILE = 'ecommerce:payments.refund';

type RunResult = Result<PaymentReconciliationProps, DomainError>;

/** Conciliación operativa diaria Culqi ↔ tienda en el backoffice (doc 04 §6). */
@ApiTags('backoffice · pagos')
@StaffAuth()
@Controller('backoffice/payment-reconciliations')
export class BackofficePaymentReconciliationsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  @Get()
  @RequirePermissions(RECONCILE)
  @ApiOperation({ summary: 'Conciliaciones diarias con Culqi, las más recientes primero' })
  @ApiOkResponse({ type: ReconciliationListResponseDto })
  async list(@Query() query: ListReconciliationsQueryDto): Promise<ReconciliationListResponseDto> {
    const filter = query.toFilter();
    const result = await this.queries.execute<
      ListPaymentReconciliationsQuery,
      { items: PaymentReconciliationProps[]; total: number }
    >(new ListPaymentReconciliationsQuery(filter));
    return ReconciliationListResponseDto.from(result, filter);
  }

  @Get(':date')
  @RequirePermissions(RECONCILE)
  @ApiOperation({ summary: 'Conciliación de un día con sus diferencias' })
  @ApiOkResponse({ type: ReconciliationResponseDto })
  async get(@Param() params: ReconciliationDateParamsDto): Promise<ReconciliationResponseDto> {
    const result = await this.queries.execute<GetPaymentReconciliationQuery, RunResult>(
      new GetPaymentReconciliationQuery(params.date),
    );
    return ReconciliationResponseDto.from(unwrapOrThrow(result));
  }

  @Post()
  @HttpCode(200)
  @RequirePermissions(RECONCILE)
  @ApiOperation({
    summary: 'Corre (o vuelve a correr) la conciliación de un día',
    description:
      'Lista en Culqi los cargos y devoluciones del día de Lima y los cruza con la tienda. Tras sincronizar un pago, correrla de nuevo quita la diferencia.',
  })
  @ApiOkResponse({ type: ReconciliationResponseDto })
  @ApiConflictResponse({ description: 'Ya revisada, Culqi no respondió o corrida en curso' })
  @ApiUnprocessableEntityResponse({ description: 'Fecha inválida o futura' })
  @ApiServiceUnavailableResponse({ description: 'Pasarela no configurada' })
  async run(@Body() body: RunReconciliationRequestDto): Promise<ReconciliationResponseDto> {
    if (!this.gateway.enabled)
      throw new ServiceUnavailableException('Los pagos con Culqi no están configurados');
    const result = await this.commands.execute<RunPaymentReconciliationCommand, RunResult>(
      new RunPaymentReconciliationCommand(body.date ?? null),
    );
    return ReconciliationResponseDto.from(unwrapOrThrow(result));
  }

  @Post(':date/review')
  @HttpCode(200)
  @RequirePermissions(RECONCILE)
  @ApiOperation({
    summary: 'Da el día por revisado',
    description: 'Con diferencias exige explicar qué se hizo. Revisada, la conciliación ya no cambia.',
  })
  @ApiOkResponse({ type: ReconciliationResponseDto })
  @ApiConflictResponse({ description: 'Ya revisada o versión distinta' })
  @ApiUnprocessableEntityResponse({ description: 'Falta la explicación o el día no terminó' })
  async review(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: ReconciliationDateParamsDto,
    @Body() body: ReviewReconciliationRequestDto,
  ): Promise<ReconciliationResponseDto> {
    const result = await this.commands.execute<ReviewPaymentReconciliationCommand, RunResult>(
      new ReviewPaymentReconciliationCommand(params.date, staff.userId, body.notes ?? null, body.version),
    );
    return ReconciliationResponseDto.from(unwrapOrThrow(result));
  }
}

/**
 * Conciliación del día anterior para **Vercel Cron** (`vercel.json`, diario), con
 * `Authorization: Bearer $CRON_SECRET`. Sin secreto responde siempre 401; sin llaves de Culqi no hace
 * nada.
 */
@ApiExcludeController()
@Controller('internal/payments')
export class PaymentsMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  @Public()
  @Get('reconcile')
  async reconcile(
    @Headers('authorization') authorization?: string,
  ): Promise<ReconciliationResponseDto | { skipped: 'gateway_disabled' }> {
    const secret = this.config.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    if (!this.gateway.enabled) return { skipped: 'gateway_disabled' };
    const result = await this.commands.execute<RunPaymentReconciliationCommand, RunResult>(
      new RunPaymentReconciliationCommand(null),
    );
    return ReconciliationResponseDto.from(unwrapOrThrow(result));
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
