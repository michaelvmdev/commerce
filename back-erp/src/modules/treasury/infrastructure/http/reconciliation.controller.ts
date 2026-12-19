import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { type Page } from '../../application/ports';
import {
  AutoMatchStatementCommand,
  DeleteBankStatementCommand,
  GetBankStatementQuery,
  ImportBankStatementCommand,
  type ImportResult,
  LineCandidatesQuery,
  ListBankStatementsQuery,
  ReconcileStatementLineCommand,
  type StatementDetail,
  type StatementRow,
  UndoLineReconciliationCommand,
} from '../../application/reconciliation';
import { MATCH_TYPES, STATEMENT_LIMITS } from '../../domain/bank-statement';

const READ = 'erp:treasury.read';
const RECONCILE = 'erp:treasury.reconcile';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

class StatementLineDto {
  @ApiProperty({ description: 'Fecha de la operación (YYYY-MM-DD), dentro del periodo' })
  @Matches(ISO_DATE)
  date!: string;

  @ApiProperty({ maxLength: STATEMENT_LIMITS.description })
  @IsString()
  @MaxLength(500)
  description!: string;

  @ApiPropertyOptional({ description: 'Número de operación o referencia del banco' })
  @IsOptional()
  @IsString()
  @MaxLength(STATEMENT_LIMITS.reference)
  reference?: string;

  @ApiProperty({ description: 'Céntimos con signo: + abono, − cargo' })
  @IsInt()
  amountCents!: number;

  @ApiPropertyOptional({ description: 'Saldo después de la línea, si el banco lo informa (se valida)' })
  @IsOptional()
  @IsInt()
  balanceCents?: number;

  @ApiPropertyOptional({ description: 'Identificador de la línea en el banco (único en el extracto)' })
  @IsOptional()
  @IsString()
  @MaxLength(STATEMENT_LIMITS.externalId)
  externalId?: string;
}

class StatementDto {
  @ApiProperty({ description: 'Desde (YYYY-MM-DD): después del último extracto de la cuenta' })
  @Matches(ISO_DATE)
  periodFrom!: string;

  @ApiProperty({ description: 'Hasta (YYYY-MM-DD), no futuro' }) @Matches(ISO_DATE) periodTo!: string;

  @ApiProperty({ description: 'Saldo inicial en céntimos (= saldo final del extracto anterior)' })
  @IsInt()
  openingBalanceCents!: number;

  @ApiProperty({ description: 'Saldo final en céntimos (= inicial + movimientos)' })
  @IsInt()
  closingBalanceCents!: number;

  @ApiProperty({ type: [StatementLineDto] })
  @ValidateNested({ each: true })
  @Type(() => StatementLineDto)
  @ArrayMaxSize(STATEMENT_LIMITS.lines)
  lines!: StatementLineDto[];
}

class MatchDto {
  @ApiProperty({ enum: MATCH_TYPES }) @IsIn(MATCH_TYPES) type!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Pago, liquidación o detracción (obligatorio en esos tipos)',
  })
  @IsOptional()
  @IsUUID()
  entityId?: string;

  @ApiProperty({ description: 'Céntimos con el signo de la línea' }) @IsInt() amountCents!: number;

  @ApiPropertyOptional({ description: 'Obligatoria en internal_transfer y other' })
  @IsOptional()
  @IsString()
  @MaxLength(STATEMENT_LIMITS.note)
  note?: string;
}

class ReconcileDto {
  @ApiProperty({ type: [MatchDto], description: 'Partidas que suman exactamente el monto de la línea' })
  @ValidateNested({ each: true })
  @Type(() => MatchDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(STATEMENT_LIMITS.matchesPerLine)
  matches!: MatchDto[];
}

class StatementQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() bankAccountId?: string;
}

type Paged<T> = Page<T> & { page: number; pageSize: number };

@ApiTags('treasury')
@Controller('treasury')
@StaffAuth()
export class ReconciliationController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Post('bank-accounts/:id/statements')
  @RequirePermissions(RECONCILE)
  @ApiCreatedResponse({
    description:
      'Importa el extracto (cuadrado y siguiente al último de la cuenta) y concilia solo lo que no deja dudas',
  })
  async importStatement(
    @Param('id') id: string,
    @Body() body: StatementDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ImportResult> {
    const result: Result<ImportResult, DomainError> = await this.commandBus.execute(
      new ImportBankStatementCommand(
        id,
        {
          periodFrom: body.periodFrom,
          periodTo: body.periodTo,
          openingBalanceCents: body.openingBalanceCents,
          closingBalanceCents: body.closingBalanceCents,
          lines: body.lines.map((line) => ({
            date: line.date,
            description: line.description,
            reference: line.reference ?? null,
            amountCents: line.amountCents,
            balanceCents: line.balanceCents ?? null,
            externalId: line.externalId ?? null,
          })),
        },
        staff,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Get('statements')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Extractos con lo conciliado y lo pendiente, los más recientes primero' })
  async statements(@Query() query: StatementQueryDto): Promise<Paged<StatementRow>> {
    const result: Page<StatementRow> = await this.queryBus.execute(
      new ListBankStatementsQuery(query.bankAccountId ?? null, query.page, query.pageSize),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Get('statements/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description:
      'Líneas con sus partidas y las partidas en tránsito (registradas y aún no vistas en el banco)',
  })
  async statement(@Param('id') id: string): Promise<StatementDetail> {
    return unwrapOrThrow(await this.queryBus.execute(new GetBankStatementQuery(id)));
  }

  @Delete('statements/:id')
  @RequirePermissions(RECONCILE)
  @ApiOkResponse({ description: 'Borra un extracto importado por error (sin líneas conciliadas)' })
  async deleteStatement(@Param('id') id: string): Promise<{ id: string }> {
    return unwrapOrThrow(await this.commandBus.execute(new DeleteBankStatementCommand(id)));
  }

  @Post('statements/:id/auto-match')
  @HttpCode(200)
  @RequirePermissions(RECONCILE)
  @ApiOkResponse({ description: 'Vuelve a intentar el cruce automático de las líneas pendientes' })
  async autoMatch(
    @Param('id') id: string,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ autoReconciled: number }> {
    return unwrapOrThrow(await this.commandBus.execute(new AutoMatchStatementCommand(id, staff)));
  }

  @Get('statement-lines/:id/candidates')
  @RequirePermissions(RECONCILE)
  @ApiOkResponse({
    description: 'Documentos sin conciliar para la línea: monto exacto y mencionados primero',
  })
  async candidates(@Param('id') id: string): Promise<unknown> {
    return unwrapOrThrow(await this.queryBus.execute(new LineCandidatesQuery(id)));
  }

  @Post('statement-lines/:id/reconciliation')
  @HttpCode(200)
  @RequirePermissions(RECONCILE)
  @ApiOkResponse({ description: 'Concilia la línea; confirma los pagos y deposita la liquidación de Culqi' })
  async reconcile(
    @Param('id') id: string,
    @Body() body: ReconcileDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ lineId: string; matches: number }> {
    const matches = body.matches.map((match) => ({
      type: match.type,
      entityId: match.entityId ?? null,
      amountCents: match.amountCents,
      note: match.note ?? null,
    }));
    return unwrapOrThrow(
      await this.commandBus.execute(new ReconcileStatementLineCommand(id, matches, staff)),
    );
  }

  @Delete('statement-lines/:id/reconciliation')
  @RequirePermissions(RECONCILE)
  @ApiOkResponse({
    description: 'Deshace la conciliación (el depósito ya registrado de una liquidación queda)',
  })
  async undo(@Param('id') id: string): Promise<{ lineId: string }> {
    return unwrapOrThrow(await this.commandBus.execute(new UndoLineReconciliationCommand(id)));
  }
}
