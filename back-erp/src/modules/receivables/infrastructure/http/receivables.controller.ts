import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiExcludeController,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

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
  type Page,
  type ReceivableDetail,
  type ReceivableRow,
  type SettlementRow,
} from '../../application/ports';
import {
  CloseDailyClosingCommand,
  DepositSettlementCommand,
  GetDailyClosingQuery,
  RegisterSettlementCommand,
  RematchSettlementCommand,
  RunDailyClosingCommand,
} from '../../application/receivables-commands';
import {
  GetReceivableQuery,
  GetSettlementQuery,
  ListDailyClosingsQuery,
  ListReceivablesQuery,
  ListSettlementsQuery,
} from '../../application/receivables-queries';
import { CLOSING_LIMITS, type DailySalesClosingProps } from '../../domain/daily-closing';
import { type ReceivableStatus } from '../../domain/psp-receivable';
import {
  type PspSettlementProps,
  SETTLEMENT_ITEM_KINDS,
  SETTLEMENT_LIMITS,
  type SettlementItemKind,
  type SettlementStatus,
} from '../../domain/psp-settlement';

const READ = 'erp:receivables.read';
const RECONCILE = 'erp:treasury.reconcile';
const RECEIVABLE_STATUSES: readonly ReceivableStatus[] = ['open', 'partially_paid', 'paid', 'cancelled'];
const SETTLEMENT_STATUSES: readonly SettlementStatus[] = ['matched', 'exception', 'deposited'];
const CURRENCIES = ['PEN', 'USD'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const nullable = (_o: object, value: unknown) => value !== null;

class ReceivableQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Cargo de Culqi, número de pedido (WEB-1001) o cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: RECEIVABLE_STATUSES })
  @IsOptional()
  @IsIn(RECEIVABLE_STATUSES)
  status?: ReceivableStatus;

  @ApiPropertyOptional({ description: 'Solo lo que Culqi aún debe (o debe descontar)' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  outstanding?: boolean;
}

class DateRangeQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @Matches(DATE)
  @IsISO8601({ strict: true })
  from?: string;
  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @Matches(DATE)
  @IsISO8601({ strict: true })
  to?: string;
}

class SettlementQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ enum: SETTLEMENT_STATUSES })
  @IsOptional()
  @IsIn(SETTLEMENT_STATUSES)
  status?: SettlementStatus;
}

class SettlementItemDto {
  @ApiProperty({ enum: SETTLEMENT_ITEM_KINDS }) @IsIn(SETTLEMENT_ITEM_KINDS) kind!: SettlementItemKind;
  @ApiProperty({ description: 'Id del cargo en Culqi (`chr_…`)' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  chargeId!: string;

  @ApiProperty({ description: 'Monto bruto en céntimos (positivo)' }) @IsInt() @Min(1) amountCents!: number;
  @ApiPropertyOptional({ description: 'Comisión sin IGV (solo cargos)', default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  feeCents?: number;

  @ApiPropertyOptional({ description: 'IGV de la comisión (solo cargos)', default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  feeTaxCents?: number;
}

class RegisterSettlementDto {
  @ApiPropertyOptional({
    description: 'Quién liquida: `culqi` o el código de la cuenta de marketplace en minúsculas',
    default: 'culqi',
  })
  @IsOptional()
  @Matches(/^[a-z][a-z0-9]{1,19}$/)
  provider?: string;

  @ApiProperty({ description: 'Id de la liquidación en el reporte de Culqi o del marketplace' })
  @IsString()
  @MinLength(1)
  @MaxLength(SETTLEMENT_LIMITS.externalId)
  externalId!: string;

  @ApiProperty({ format: 'date' }) @Matches(DATE) @IsISO8601({ strict: true }) settlementDate!: string;
  @ApiPropertyOptional({ enum: CURRENCIES, default: 'PEN' })
  @IsOptional()
  @IsIn(CURRENCIES)
  currency?: string;
  @ApiProperty({ description: 'Neto que declara el reporte (debe cuadrar con las filas)' })
  @IsInt()
  declaredNetCents!: number;

  @ApiProperty({ type: [SettlementItemDto] })
  @ValidateNested({ each: true })
  @Type(() => SettlementItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(SETTLEMENT_LIMITS.items)
  items!: SettlementItemDto[];
}

class VersionDto {
  @ApiProperty({ description: 'Versión que se ve (concurrencia optimista)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

class DepositDto extends VersionDto {
  @ApiProperty({ format: 'date-time' }) @IsISO8601() depositedAt!: string;
  @ApiPropertyOptional({ nullable: true, description: 'Número de operación o referencia del extracto' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SETTLEMENT_LIMITS.reference)
  reference?: string | null;
}

class RunClosingDto {
  @ApiPropertyOptional({ format: 'date', description: 'Fecha de Lima; por defecto, ayer' })
  @IsOptional()
  @Matches(DATE)
  @IsISO8601({ strict: true })
  date?: string;
}

class CloseDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'Obligatorio si hay excepciones: por qué se cierra igual',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(CLOSING_LIMITS.notes)
  notes?: string | null;
}

function dateParam(value: string): IsoDate {
  if (!DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new NotFoundException('No hay un cierre para esa fecha');
  }
  return value;
}

/**
 * Cobros de Culqi (doc 15 §6.1, §8.3 y §10): cuentas por cobrar por cargo, liquidaciones cruzadas
 * con ellas y el cierre diario de ventas.
 */
@ApiTags('receivables')
@Controller('receivables')
@StaffAuth()
export class ReceivablesController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get()
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cuentas por cobrar a Culqi, las más recientes primero' })
  list(@Query() query: ReceivableQueryDto): Promise<Page<ReceivableRow>> {
    return this.queryBus.execute(
      new ListReceivablesQuery({
        status: query.status ?? null,
        q: query.q ?? null,
        outstanding: query.outstanding === true,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
  }

  @Get('settlements')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Liquidaciones de Culqi con cuántas filas no cruzan' })
  settlements(@Query() query: SettlementQueryDto): Promise<Page<SettlementRow>> {
    return this.queryBus.execute(
      new ListSettlementsQuery({
        status: query.status ?? null,
        from: query.from ?? null,
        to: query.to ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
  }

  @Post('settlements')
  @RequirePermissions(RECONCILE)
  @ApiCreatedResponse({
    description:
      'Registra el reporte de liquidación y lo cruza con las cuentas por cobrar (409 `receivables.settlement_exists`, 422 `receivables.settlement_net_mismatch`)',
  })
  async registerSettlement(
    @Body() body: RegisterSettlementDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<PspSettlementProps> {
    const result: Result<PspSettlementProps, DomainError> = await this.commandBus.execute(
      new RegisterSettlementCommand(
        {
          provider: body.provider ?? 'culqi',
          externalId: body.externalId,
          settlementDate: body.settlementDate,
          currency: body.currency ?? 'PEN',
          declaredNetCents: body.declaredNetCents,
          items: body.items.map((item) => ({
            kind: item.kind,
            chargeId: item.chargeId,
            amountCents: item.amountCents,
            feeCents: item.feeCents ?? 0,
            feeTaxCents: item.feeTaxCents ?? 0,
          })),
        },
        staff,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Get('settlements/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Liquidación con sus filas y el motivo de las que no cruzan' })
  async settlement(@Param('id') id: string): Promise<PspSettlementProps> {
    const settlement: PspSettlementProps | null = await this.queryBus.execute(new GetSettlementQuery(id));
    if (settlement === null) throw new NotFoundException('No encontramos esa liquidación');
    return settlement;
  }

  @Post('settlements/:id/rematch')
  @HttpCode(200)
  @RequirePermissions(RECONCILE)
  @ApiOkResponse({ description: 'Vuelve a cruzar las filas pendientes (llegó el cobro o el reembolso)' })
  async rematch(@Param('id') id: string, @Body() body: VersionDto): Promise<PspSettlementProps> {
    const result: Result<PspSettlementProps, DomainError> = await this.commandBus.execute(
      new RematchSettlementCommand(id, body.version),
    );
    return unwrapOrThrow(result);
  }

  @Post('settlements/:id/deposit')
  @HttpCode(200)
  @RequirePermissions(RECONCILE)
  @ApiOkResponse({
    description:
      'El neto llegó al banco (422 `receivables.settlement_has_exceptions` si hay filas sin cruzar)',
  })
  async deposit(@Param('id') id: string, @Body() body: DepositDto): Promise<PspSettlementProps> {
    const result: Result<PspSettlementProps, DomainError> = await this.commandBus.execute(
      new DepositSettlementCommand(id, body.version, new Date(body.depositedAt), body.reference ?? null),
    );
    return unwrapOrThrow(result);
  }

  @Get('closings')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cierres diarios de ventas, los más recientes primero' })
  closings(@Query() query: DateRangeQueryDto): Promise<Page<DailySalesClosingProps>> {
    return this.queryBus.execute(
      new ListDailyClosingsQuery({
        from: query.from ?? null,
        to: query.to ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
  }

  @Post('closings')
  @HttpCode(200)
  @RequirePermissions(RECONCILE)
  @ApiOkResponse({ description: 'Calcula (o recalcula) el cierre de un día con sus excepciones' })
  async runClosing(@Body() body: RunClosingDto): Promise<DailySalesClosingProps> {
    const result: Result<DailySalesClosingProps, DomainError> = await this.commandBus.execute(
      new RunDailyClosingCommand(body.date ?? null),
    );
    return unwrapOrThrow(result);
  }

  @Get('closings/:date')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cierre de un día: resumen y excepciones por control' })
  async closing(@Param('date') date: string): Promise<DailySalesClosingProps> {
    const closing: DailySalesClosingProps | null = await this.queryBus.execute(
      new GetDailyClosingQuery(dateParam(date)),
    );
    if (closing === null) throw new NotFoundException('No hay un cierre para esa fecha');
    return closing;
  }

  @Post('closings/:date/close')
  @HttpCode(200)
  @RequirePermissions(RECONCILE)
  @ApiOkResponse({
    description: 'Cierra el día (422 `receivables.closing_notes_required` si hay excepciones sin explicar)',
  })
  async close(
    @Param('date') date: string,
    @Body() body: CloseDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<DailySalesClosingProps> {
    const result: Result<DailySalesClosingProps, DomainError> = await this.commandBus.execute(
      new CloseDailyClosingCommand(dateParam(date), body.notes ?? null, staff),
    );
    return unwrapOrThrow(result);
  }

  @Get(':id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cuenta por cobrar con sus reembolsos y liquidaciones' })
  async get(@Param('id') id: string): Promise<ReceivableDetail> {
    const receivable: ReceivableDetail | null = await this.queryBus.execute(new GetReceivableQuery(id));
    if (receivable === null) throw new NotFoundException('No encontramos esa cuenta por cobrar');
    return receivable;
  }
}

/**
 * Cierre diario para **Vercel Cron** (`vercel.json`, 06:00 de Lima): calcula el día anterior.
 * `Authorization: Bearer $CRON_SECRET`.
 */
@ApiExcludeController()
@Controller('internal/receivables')
export class ReceivablesCronController {
  constructor(
    private readonly config: AppConfig,
    private readonly commandBus: CommandBus,
  ) {}

  @Public()
  @Get('daily-closing')
  async dailyClosing(@Headers('authorization') authorization?: string): Promise<DailySalesClosingProps> {
    const secret = this.config.integration.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    const result: Result<DailySalesClosingProps, DomainError> = await this.commandBus.execute(
      new RunDailyClosingCommand(null),
    );
    return unwrapOrThrow(result);
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
