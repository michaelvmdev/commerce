import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  type PipeTransform,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { DomainError, err, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  ClosePeriodCommand,
  CreateAccountCommand,
  GenerateJournalEntriesCommand,
  type GenerationRun,
  GetEntryQuery,
  journalCsv,
  JournalExportQuery,
  ListAccountsQuery,
  ListDeterminationsQuery,
  ListEntriesQuery,
  ListPendingQuery,
  ListPeriodsQuery,
  ListRulesQuery,
  type PendingView,
  ReopenPeriodCommand,
  ReverseEntryCommand,
  SaveDeterminationCommand,
  SaveRuleCommand,
  TrialBalanceQuery,
  type TrialBalanceView,
  UpdateAccountCommand,
} from '../../application/accounting';
import {
  type AccountRow,
  type EntryDetail,
  type EntryRow,
  type JournalExportRow,
  type Page,
  type PeriodRow,
} from '../../application/ports';
import { ACCOUNT_NATURES, type AccountRecord, parsePeriod, RULE_LIMITS } from '../../domain/ledger';
import {
  type AccountDetermination,
  type Conditions,
  POSTING_EVENTS,
  type PostingRule,
} from '../../domain/posting';

const READ = 'erp:accounting.read';
const POST = 'erp:accounting.post';
const CONFIGURE = 'erp:accounting.configure';
const CLOSE = 'erp:accounting.close_period';
const REOPEN = 'erp:periods.reopen';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD = /^\d{4}-\d{2}$/;

type Paged<T> = Page<T> & { page: number; pageSize: number };

/** `YYYY-MM` → año y mes (1–12) o 422 `accounting.invalid_period`. */
const periodOrThrow = (text: string) => unwrapOrThrow(parsePeriod(text));

/** Un id que no es UUID no existe (404) en vez de romper la consulta. */
class UuidPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      unwrapOrThrow(err(DomainError.notFound('accounting.entry_not_found', 'El asiento no existe')));
    }
    return value;
  }
}

// ─── DTOs ──────────────────────────────────────────────────────────────────

class AccountQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Código (prefijo) o nombre' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({ enum: ['true', 'false'], description: 'Solo imputables o solo de agrupación' })
  @IsOptional()
  @IsIn(['true', 'false'])
  postable?: 'true' | 'false';
}

class AccountFlagsDto {
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() requiresThirdParty?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() requiresDocument?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() requiresCostCenter?: boolean;
  @ApiPropertyOptional({ default: false, description: 'Partida monetaria (se revalúa si es en dólares)' })
  @IsOptional()
  @IsBoolean()
  isMonetary?: boolean;

  @ApiPropertyOptional({ enum: ['PEN', 'USD'], nullable: true })
  @IsOptional()
  @IsIn(['PEN', 'USD'])
  currency?: 'PEN' | 'USD';
}

class CreateAccountDto extends AccountFlagsDto {
  @ApiProperty({ example: '6392', description: 'Empieza con el código del padre y es más largo' })
  @IsString()
  @MaxLength(12)
  code!: string;

  @ApiProperty() @IsString() @MaxLength(200) name!: string;

  @ApiProperty({ example: '639' }) @IsString() @MaxLength(12) parentCode!: string;

  @ApiPropertyOptional({ enum: ACCOUNT_NATURES, description: 'Por defecto, la del padre' })
  @IsOptional()
  @IsIn(ACCOUNT_NATURES)
  nature?: (typeof ACCOUNT_NATURES)[number];
}

class UpdateAccountDto extends AccountFlagsDto {
  @ApiProperty() @IsString() @MaxLength(200) name!: string;
  @ApiProperty() @IsBoolean() isActive!: boolean;
}

class RuleLineDto {
  @ApiProperty({ enum: ['debit', 'credit'] }) @IsIn(['debit', 'credit']) side!: 'debit' | 'credit';

  @ApiPropertyOptional({ description: 'Cuenta fija (imputable); o bien `determinationKey`' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  accountCode?: string;

  @ApiPropertyOptional({ example: 'sales_account', description: 'Clave de determinación de la cuenta' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  determinationKey?: string;

  @ApiProperty({
    example: 'items.baseCents',
    description: 'Monto del evento o `items.<monto>` (una por ítem)',
  })
  @IsString()
  @MaxLength(80)
  amountSource!: string;

  @ApiPropertyOptional({ description: 'Condiciones sobre las dimensiones del documento' })
  @IsOptional()
  @IsObject()
  conditions?: Conditions;

  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() withCostCenter?: boolean;
  @ApiPropertyOptional({ default: false, description: 'Lleva el tercero y el comprobante del documento' })
  @IsOptional()
  @IsBoolean()
  withParty?: boolean;
}

class RuleDto {
  @ApiProperty({ example: 'sales-invoice', description: 'Único; no cambia al editar' })
  @IsString()
  @MaxLength(60)
  code!: string;

  @ApiProperty() @IsString() @MaxLength(160) name!: string;

  @ApiProperty({ enum: Object.keys(POSTING_EVENTS), description: 'No cambia al editar' })
  @IsIn(Object.keys(POSTING_EVENTS))
  eventType!: string;

  @ApiPropertyOptional({ example: { documentType: 'sale_shipment' } })
  @IsOptional()
  @IsObject()
  conditions?: Conditions;

  @ApiProperty({ example: 'VEN' }) @IsString() @MaxLength(5) journalCode!: string;

  @ApiPropertyOptional({ example: 'Venta {document}' })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  descriptionTemplate?: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(-RULE_LIMITS.priority)
  @Max(RULE_LIMITS.priority)
  priority?: number;

  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiProperty({ example: '2027-01-01' }) @Matches(ISO_DATE) validFrom!: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Matches(ISO_DATE) validTo?: string;

  @ApiProperty({ type: [RuleLineDto] })
  @ValidateNested({ each: true })
  @Type(() => RuleLineDto)
  @ArrayMinSize(2)
  @ArrayMaxSize(RULE_LIMITS.lines)
  lines!: RuleLineDto[];
}

class RuleQueryDto {
  @ApiPropertyOptional({ enum: Object.keys(POSTING_EVENTS) })
  @IsOptional()
  @IsIn(Object.keys(POSTING_EVENTS))
  eventType?: string;
}

class DeterminationDto {
  @ApiProperty({ example: 'bank_concept' }) @IsString() @MaxLength(60) key!: string;

  @ApiPropertyOptional({ example: { matchType: 'itf' }, description: 'Vacío = por defecto' })
  @IsOptional()
  @IsObject()
  dimensions?: Record<string, string>;

  @ApiProperty({ example: '6412' }) @IsString() @MaxLength(20) accountCode!: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(-RULE_LIMITS.priority)
  @Max(RULE_LIMITS.priority)
  priority?: number;

  @ApiProperty({ example: '2027-01-01' }) @Matches(ISO_DATE) validFrom!: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Matches(ISO_DATE) validTo?: string;
}

class DeterminationQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) key?: string;
}

class PeriodQueryDto {
  @ApiPropertyOptional({ example: '2026-12', description: 'YYYY-MM; sin él, todo' })
  @IsOptional()
  @Matches(PERIOD)
  period?: string;
}

class RequiredPeriodQueryDto {
  @ApiProperty({ example: '2026-12' }) @Matches(PERIOD) period!: string;
}

class EntryQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: '2026-12' }) @IsOptional() @Matches(PERIOD) period?: string;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year?: number;

  @ApiPropertyOptional({ example: 'VEN' }) @IsOptional() @IsString() @MaxLength(5) journalCode?: string;

  @ApiPropertyOptional({ example: 'invoice' }) @IsOptional() @IsString() @MaxLength(40) sourceType?: string;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() sourceId?: string;

  @ApiPropertyOptional({ example: '16821' }) @IsOptional() @IsString() @MaxLength(20) accountCode?: string;

  @ApiPropertyOptional({ description: 'CUO (prefijo) o glosa' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

class YearQueryDto {
  @ApiProperty({ example: 2026 }) @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year!: number;
}

class ReasonDto {
  @ApiProperty({ minLength: 3, maxLength: 200 }) @IsString() @MaxLength(500) reason!: string;
}

class CloseDto {
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

const ruleInput = (body: RuleDto) => ({
  code: body.code,
  name: body.name,
  eventType: body.eventType,
  conditions: body.conditions ?? {},
  journalCode: body.journalCode,
  descriptionTemplate: body.descriptionTemplate ?? null,
  priority: body.priority ?? 0,
  isActive: body.isActive ?? true,
  validFrom: body.validFrom,
  validTo: body.validTo ?? null,
  lines: body.lines.map((line) => ({
    side: line.side,
    accountCode: line.accountCode ?? null,
    determinationKey: line.determinationKey ?? null,
    amountSource: line.amountSource,
    conditions: line.conditions ?? null,
    withCostCenter: line.withCostCenter ?? false,
    withParty: line.withParty ?? false,
  })),
});

const determinationInput = (body: DeterminationDto) => ({
  key: body.key,
  dimensions: body.dimensions ?? {},
  accountCode: body.accountCode,
  priority: body.priority ?? 0,
  validFrom: body.validFrom,
  validTo: body.validTo ?? null,
});

const flags = (body: AccountFlagsDto) => ({
  requiresThirdParty: body.requiresThirdParty ?? false,
  requiresDocument: body.requiresDocument ?? false,
  requiresCostCenter: body.requiresCostCenter ?? false,
  isMonetary: body.isMonetary ?? false,
  currency: body.currency ?? null,
});

/**
 * Contabilidad fase A (doc 16): asientos automáticos desde los módulos con reglas configurables,
 * extornos, cierre mensual y lo que necesita el contador (balance de comprobación y libro diario).
 */
@ApiTags('accounting')
@Controller('accounting')
@StaffAuth()
export class AccountingController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('event-types')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Eventos que se contabilizan, con sus dimensiones y montos' })
  eventTypes() {
    return Object.entries(POSTING_EVENTS).map(([eventType, event]) => ({ eventType, ...event }));
  }

  // ─── Plan de cuentas ───

  @Get('accounts')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Plan de cuentas (PCGE), por código' })
  async accounts(@Query() query: AccountQueryDto): Promise<Paged<AccountRow>> {
    const postable = query.postable === undefined ? null : query.postable === 'true';
    const result: Page<AccountRow> = await this.queryBus.execute(
      new ListAccountsQuery(query.q?.trim() || null, postable, query.page, query.pageSize),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Post('accounts')
  @RequirePermissions(CONFIGURE)
  @ApiCreatedResponse({ description: 'Subcuenta imputable; el padre pasa a ser de agrupación' })
  async createAccount(
    @Body() body: CreateAccountDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<AccountRecord> {
    return unwrapOrThrow(
      await this.commandBus.execute(
        new CreateAccountCommand(
          {
            code: body.code,
            name: body.name,
            parentCode: body.parentCode,
            nature: body.nature ?? null,
            ...flags(body),
          },
          staff,
        ),
      ),
    );
  }

  @Put('accounts/:code')
  @RequirePermissions(CONFIGURE)
  @ApiOkResponse({ description: 'Nombre, exigencias y estado (el código y la ubicación no cambian)' })
  async updateAccount(
    @Param('code') code: string,
    @Body() body: UpdateAccountDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<AccountRecord> {
    return unwrapOrThrow(
      await this.commandBus.execute(
        new UpdateAccountCommand(code, { name: body.name, isActive: body.isActive, ...flags(body) }, staff),
      ),
    );
  }

  // ─── Reglas y determinaciones ───

  @Get('posting-rules')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Reglas de contabilización por evento y prioridad' })
  rules(@Query() query: RuleQueryDto): Promise<PostingRule[]> {
    return this.queryBus.execute(new ListRulesQuery(query.eventType ?? null));
  }

  @Post('posting-rules')
  @RequirePermissions(CONFIGURE)
  @ApiCreatedResponse({
    description: 'Nueva regla (valida cuentas, eventos, condiciones y que tenga debe y haber)',
  })
  async createRule(
    @Body() body: RuleDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ id: string }> {
    return unwrapOrThrow(await this.commandBus.execute(new SaveRuleCommand(null, ruleInput(body), staff)));
  }

  @Put('posting-rules/:id')
  @RequirePermissions(CONFIGURE)
  @ApiOkResponse({
    description:
      'Reemplaza la regla (no cambia lo ya contabilizado: para rehacerlo, extornar y volver a generar)',
  })
  async updateRule(
    @Param('id') id: string,
    @Body() body: RuleDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ id: string }> {
    return unwrapOrThrow(await this.commandBus.execute(new SaveRuleCommand(id, ruleInput(body), staff)));
  }

  @Get('account-determinations')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cuentas por clave y dimensiones' })
  determinations(@Query() query: DeterminationQueryDto): Promise<AccountDetermination[]> {
    return this.queryBus.execute(new ListDeterminationsQuery(query.key ?? null));
  }

  @Post('account-determinations')
  @RequirePermissions(CONFIGURE)
  @ApiCreatedResponse({ description: 'Nueva determinación de cuenta' })
  async createDetermination(
    @Body() body: DeterminationDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ id: string }> {
    return unwrapOrThrow(
      await this.commandBus.execute(new SaveDeterminationCommand(null, determinationInput(body), staff)),
    );
  }

  @Put('account-determinations/:id')
  @RequirePermissions(CONFIGURE)
  @ApiOkResponse({ description: 'Cambia la determinación' })
  async updateDetermination(
    @Param('id') id: string,
    @Body() body: DeterminationDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ id: string }> {
    return unwrapOrThrow(
      await this.commandBus.execute(new SaveDeterminationCommand(id, determinationInput(body), staff)),
    );
  }

  // ─── Generación, pendientes y asientos ───

  @Post('generation')
  @HttpCode(200)
  @RequirePermissions(POST)
  @ApiOkResponse({ description: 'Contabiliza lo pendiente ahora (también corre por Vercel Cron cada día)' })
  generate(): Promise<GenerationRun> {
    return this.commandBus.execute(new GenerateJournalEntriesCommand());
  }

  @Get('pending')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Documentos con error al contabilizar (y por qué) y los que esperan un paso previo',
  })
  pending(@Query() query: PeriodQueryDto): Promise<PendingView> {
    return this.queryBus.execute(
      new ListPendingQuery(query.period === undefined ? null : periodOrThrow(query.period)),
    );
  }

  @Get('entries')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Asientos, los más recientes primero' })
  async entries(@Query() query: EntryQueryDto): Promise<Paged<EntryRow>> {
    const period = query.period === undefined ? null : periodOrThrow(query.period);
    const result: Page<EntryRow> = await this.queryBus.execute(
      new ListEntriesQuery({
        year: period?.year ?? query.year ?? null,
        month: period?.month ?? null,
        journalCode: query.journalCode ?? null,
        sourceType: query.sourceType ?? null,
        sourceId: query.sourceId ?? null,
        accountCode: query.accountCode ?? null,
        q: query.q?.trim() || null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Get('entries/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Asiento con sus líneas, regla, extorno y quién lo contabilizó' })
  async entry(@Param('id', new UuidPipe()) id: string): Promise<EntryDetail> {
    return unwrapOrThrow(await this.queryBus.execute(new GetEntryQuery(id)));
  }

  @Post('entries/:id/reversal')
  @RequirePermissions(POST)
  @ApiCreatedResponse({ description: 'Extorno con fecha de hoy (si era automático, se vuelve a generar)' })
  async reverse(
    @Param('id', new UuidPipe()) id: string,
    @Body() body: ReasonDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ id: string; cuo: string }> {
    const result: Result<{ id: string; cuo: string }, DomainError> = await this.commandBus.execute(
      new ReverseEntryCommand(id, body.reason, staff),
    );
    return unwrapOrThrow(result);
  }

  // ─── Periodos ───

  @Get('periods')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Periodos del ejercicio (0 apertura, 1–12, 13 cierre) con su estado' })
  periods(@Query() query: YearQueryDto): Promise<PeriodRow[]> {
    return this.queryBus.execute(new ListPeriodsQuery(query.year));
  }

  @Post('periods/:period/close')
  @HttpCode(200)
  @RequirePermissions(CLOSE)
  @ApiOkResponse({ description: 'Contabiliza lo pendiente y cierra el mes si nada queda pendiente' })
  async close(
    @Param('period') period: string,
    @Body() body: CloseDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ period: string }> {
    const { year, month } = periodOrThrow(period);
    return unwrapOrThrow(
      await this.commandBus.execute(new ClosePeriodCommand(year, month, body.notes ?? null, staff)),
    );
  }

  @Post('periods/:period/reopen')
  @HttpCode(200)
  @RequirePermissions(REOPEN)
  @ApiOkResponse({ description: 'Reabre un mes cerrado (solo admin, con motivo auditado)' })
  async reopen(
    @Param('period') period: string,
    @Body() body: ReasonDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ period: string }> {
    const { year, month } = periodOrThrow(period);
    return unwrapOrThrow(
      await this.commandBus.execute(new ReopenPeriodCommand(year, month, body.reason, staff)),
    );
  }

  // ─── Para el contador ───

  @Get('trial-balance')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Balance de comprobación del mes: saldo anterior, debe, haber y saldo final',
  })
  trialBalance(@Query() query: RequiredPeriodQueryDto): Promise<TrialBalanceView> {
    const { year, month } = periodOrThrow(query.period);
    return this.queryBus.execute(new TrialBalanceQuery(year, month));
  }

  @Get('exports/journal')
  @RequirePermissions(READ)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="libro-diario.csv"')
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'Libro diario del mes en CSV (UTF-8 con BOM, separador «;»)' })
  async journal(@Query() query: RequiredPeriodQueryDto): Promise<string> {
    const { year, month } = periodOrThrow(query.period);
    const rows: JournalExportRow[] = await this.queryBus.execute(new JournalExportQuery(year, month));
    return journalCsv(rows);
  }
}
