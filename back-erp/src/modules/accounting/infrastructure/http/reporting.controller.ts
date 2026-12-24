import { Body, Controller, Get, Param, Put, Query, Res } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiOkResponse, ApiProduces, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { type Response } from 'express';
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
  type AccountAnalysisView,
  ExportPleQuery,
  type FinancialStatementView,
  GetAccountAnalysisQuery,
  GetFinancialStatementQuery,
  GetLedgerQuery,
  GetStatementDefinitionQuery,
  type LedgerView,
  type PleFile,
  ReplaceStatementDefinitionCommand,
} from '../../application/reporting';
import { parsePeriod } from '../../domain/ledger';
import {
  isStatementKind,
  STATEMENT_LIMITS,
  STATEMENTS,
  type StatementKind,
  type StatementLineInput,
} from '../../domain/financial-statements';
import { isPleBook, PLE_BOOKS } from '../../domain/ple';

const READ = 'erp:accounting.read';
const CONFIGURE = 'erp:accounting.configure';
const PERIOD = /^\d{4}-\d{2}$/;
const ACCOUNT = /^\d{1,10}$/;

const periodOrThrow = (text: string) => unwrapOrThrow(parsePeriod(text));

function statementOrThrow(value: string): StatementKind {
  if (!isStatementKind(value)) {
    unwrapOrThrow(
      err(
        DomainError.notFound(
          'accounting.statement_not_found',
          `Estado financiero desconocido: use ${STATEMENTS.join(', ')}`,
        ),
      ),
    );
  }
  return value as StatementKind;
}

// ─── DTOs ──────────────────────────────────────────────────────────────────

class PeriodQueryDto {
  @ApiProperty({ example: '2026-12' }) @Matches(PERIOD) period!: string;
}

class LedgerQueryDto extends PaginationQueryDto {
  @ApiProperty({ example: '1041', description: 'Cuenta (incluye sus subcuentas)' })
  @Matches(ACCOUNT)
  accountCode!: string;

  @ApiProperty({ example: '2026-12' }) @Matches(PERIOD) period!: string;
}

class AnalysisQueryDto {
  @ApiProperty({ example: '4212', description: 'Cuenta (incluye sus subcuentas)' })
  @Matches(ACCOUNT)
  accountCode!: string;

  @ApiProperty({ example: '2026-12-31', description: 'Saldo a esta fecha (del ejercicio)' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;
}

class StatementAccountDto {
  @ApiProperty({ example: '10' }) @Matches(ACCOUNT) accountCode!: string;
  @ApiProperty({ enum: [1, -1] }) @Type(() => Number) @IsIn([1, -1]) sign!: 1 | -1;
}

class StatementLineDto {
  @ApiProperty({ example: 'ACT_EFE' }) @IsString() @MaxLength(20) code!: string;
  @ApiProperty() @IsString() @MaxLength(160) name!: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(20) parentCode?:
    string | null;
  @ApiProperty() @Type(() => Number) @IsInt() @Min(0) @Max(9_999) sortOrder!: number;
  @ApiProperty({ enum: [1, -1] }) @Type(() => Number) @IsIn([1, -1]) sign!: 1 | -1;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() isHidden?: boolean;

  @ApiProperty({ type: [StatementAccountDto] })
  @IsArray()
  @ArrayMaxSize(STATEMENT_LIMITS.accountsPerLine)
  @ValidateNested({ each: true })
  @Type(() => StatementAccountDto)
  accounts!: StatementAccountDto[];
}

class StatementDefinitionDto {
  @ApiProperty({ type: [StatementLineDto] })
  @IsArray()
  @ArrayMaxSize(STATEMENT_LIMITS.lines)
  @ValidateNested({ each: true })
  @Type(() => StatementLineDto)
  lines!: StatementLineDto[];
}

/**
 * Fase B de la contabilidad (doc 16 §10–11): libro mayor, análisis de cuenta, estados financieros
 * con su mapeo editable y libros electrónicos del PLE.
 */
@ApiTags('accounting')
@Controller('accounting')
@StaffAuth()
export class AccountingReportingController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('ledger')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Libro mayor de la cuenta en el mes: saldo anterior, movimientos y saldo' })
  async ledger(@Query() query: LedgerQueryDto): Promise<LedgerView> {
    const { year, month } = periodOrThrow(query.period);
    return unwrapOrThrow<LedgerView>(
      await this.queryBus.execute(
        new GetLedgerQuery(query.accountCode, year, month, query.page, query.pageSize),
      ),
    );
  }

  @Get('account-analysis')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Saldo de la cuenta por tercero y comprobante a una fecha' })
  async analysis(@Query() query: AnalysisQueryDto): Promise<AccountAnalysisView> {
    return unwrapOrThrow<AccountAnalysisView>(
      await this.queryBus.execute(new GetAccountAnalysisQuery(query.accountCode, query.date)),
    );
  }

  @Get('financial-statements/:statement')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description:
      'Estado financiero acumulado del ejercicio hasta el mes (balance_sheet, income_nature, income_function)',
  })
  statement(
    @Param('statement') statement: string,
    @Query() query: PeriodQueryDto,
  ): Promise<FinancialStatementView> {
    const kind = statementOrThrow(statement);
    const { year, month } = periodOrThrow(query.period);
    return this.queryBus.execute(new GetFinancialStatementQuery(kind, year, month));
  }

  @Get('statement-definitions/:statement')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Rubros del estado con sus cuentas (la definición editable)' })
  definition(@Param('statement') statement: string) {
    return this.queryBus.execute(new GetStatementDefinitionQuery(statementOrThrow(statement)));
  }

  @Put('statement-definitions/:statement')
  @RequirePermissions(CONFIGURE)
  @ApiOkResponse({ description: 'Reemplaza la definición completa del estado (auditada)' })
  async replaceDefinition(
    @Param('statement') statement: string,
    @Body() body: StatementDefinitionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ) {
    const lines: StatementLineInput[] = body.lines.map((line) => ({
      code: line.code,
      name: line.name,
      parentCode: line.parentCode ?? null,
      sortOrder: line.sortOrder,
      sign: line.sign,
      isHidden: line.isHidden ?? false,
      accounts: line.accounts.map((a) => ({ accountCode: a.accountCode, sign: a.sign })),
    }));
    const result: Result<{ statement: StatementKind; lines: number }, DomainError> =
      await this.commandBus.execute(
        new ReplaceStatementDefinitionCommand(statementOrThrow(statement), lines, staff),
      );
    return unwrapOrThrow(result);
  }

  @Get('exports/ple/:book')
  @RequirePermissions(READ)
  @ApiProduces('text/plain')
  @ApiOkResponse({
    description: `Libro electrónico del PLE en TXT (${Object.keys(PLE_BOOKS).join(', ')}): Diario 5.1 o Mayor 6.1`,
  })
  async ple(
    @Param('book') book: string,
    @Query() query: PeriodQueryDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    if (!isPleBook(book)) {
      unwrapOrThrow(err(DomainError.notFound('accounting.ple_book_not_found', 'Use diario o mayor')));
    }
    const { year, month } = periodOrThrow(query.period);
    const file = unwrapOrThrow<PleFile>(
      await this.queryBus.execute(new ExportPleQuery(book as keyof typeof PLE_BOOKS, year, month)),
    );
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    response.setHeader('X-Ple-Lines', String(file.lines));
    return file.content;
  }
}
