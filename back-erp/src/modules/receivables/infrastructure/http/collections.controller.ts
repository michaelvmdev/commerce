import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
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
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';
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
  type AppliedReceiptResult,
  ApplyCustomerReceiptCommand,
  type DunningReport,
  GetCustomerAgingQuery,
  GetCustomerReceiptQuery,
  GetCustomerReceivableQuery,
  ListCustomerReceiptsQuery,
  ListCustomerReceivablesQuery,
  RecordCollectionActionCommand,
  type ReceiptRef,
  RegisterCustomerReceiptCommand,
  RunDunningCommand,
} from '../../application/collections-commands';
import {
  type AgingReport,
  type CustomerReceivableDetail,
  type CustomerReceivableRow,
  type ReceiptDetail,
  type ReceiptRow,
} from '../../application/collections-ports';
import { type Page } from '../../application/ports';
import { COLLECTION_ACTIONS, RECEIPT_MEDIUMS } from '../../domain/customer-collections';

const READ = 'erp:receivables.read';
const COLLECT = 'erp:receivables.collect';
const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const emptyToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' && value.trim() === '' ? null : value;

class CustomerReceivableQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Factura (`F002-1`), pedido, razón social o RUC' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: ['open', 'partially_paid', 'paid', 'overdue'] })
  @IsOptional()
  @IsIn(['open', 'partially_paid', 'paid', 'overdue'])
  status?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({ description: 'Solo con cuotas vencidas' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  overdue?: boolean;
}

class ReceiptQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Número `COB-`, número de operación o cliente' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: ['unidentified', 'identified', 'partially_applied', 'applied'] })
  @IsOptional()
  @IsIn(['unidentified', 'identified', 'partially_applied', 'applied'])
  status?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  customerId?: string;
}

class RegisterReceiptDto {
  @ApiPropertyOptional({ description: 'Vacío = partida por identificar', nullable: true })
  @IsOptional()
  @Transform(emptyToNull)
  @IsUUID()
  customerId?: string | null;

  @ApiPropertyOptional({ description: 'Cuenta de la empresa donde llegó (en soles)', nullable: true })
  @IsOptional()
  @Transform(emptyToNull)
  @IsUUID()
  companyBankAccountId?: string | null;

  @ApiProperty({ enum: RECEIPT_MEDIUMS })
  @IsString()
  medium!: string;

  @ApiPropertyOptional({ description: 'Obligatorio salvo efectivo' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  operationNumber?: string;

  @ApiProperty({ example: '2027-01-10' })
  @IsISO8601({ strict: true })
  receiptDate!: string;

  @ApiProperty({ example: 114_460 })
  @Type(() => Number)
  @IsInt()
  amountCents!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(600)
  notes?: string;
}

class AllocationDto {
  @ApiProperty()
  @IsUUID()
  installmentId!: string;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  amountCents!: number;
}

class ApplyReceiptDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;

  @ApiPropertyOptional({ description: 'Identifica una partida por identificar' })
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({ type: [AllocationDto], description: 'Sin cuotas: a la más antigua primero' })
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => AllocationDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  allocations?: AllocationDto[];
}

class CollectionActionDto {
  @ApiProperty({ enum: COLLECTION_ACTIONS })
  @IsString()
  action!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  contactName?: string;

  @ApiProperty({ description: 'Resultado de la gestión (3 a 1 000 caracteres)' })
  @IsString()
  @MaxLength(1_200)
  result!: string;

  @ApiPropertyOptional({ description: 'Promesa de pago: fecha y monto juntos' })
  @IsOptional()
  @IsISO8601({ strict: true })
  promiseDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  promiseAmountCents?: number;
}

/**
 * Cuentas por cobrar de clientes B2B, cobros y cobranza (doc 15 §6.2, §8.2 y §8.4). Se registra
 * antes que `ReceivablesController` para que `receivables/:id` no tome estas rutas.
 */
@ApiTags('receivables')
@Controller('receivables')
@StaffAuth()
export class CollectionsController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('b2b')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cuentas por cobrar de clientes B2B, con saldo y vencidas primero' })
  listReceivables(@Query() query: CustomerReceivableQueryDto): Promise<Page<CustomerReceivableRow>> {
    return this.queryBus.execute(
      new ListCustomerReceivablesQuery({
        q: query.q ?? null,
        status: query.status ?? null,
        customerId: query.customerId ?? null,
        overdue: query.overdue === true,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
  }

  @Get('b2b-aging')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Antigüedad de saldos por cliente: por vencer, 1–30, 31–60, 61–90 y > 90 días',
  })
  aging(): Promise<AgingReport> {
    return this.queryBus.execute(new GetCustomerAgingQuery());
  }

  @Get('b2b/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cuenta con sus cuotas, cobros aplicados y gestiones de cobranza' })
  async getReceivable(@Param('id', ParseUUIDPipe) id: string): Promise<CustomerReceivableDetail> {
    const result: Result<CustomerReceivableDetail, DomainError> = await this.queryBus.execute(
      new GetCustomerReceivableQuery(id),
    );
    return unwrapOrThrow(result);
  }

  @Post('b2b/:id/collection-actions')
  @RequirePermissions(COLLECT)
  @ApiCreatedResponse({ description: 'Gestión registrada (no se edita ni se borra)' })
  async recordAction(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CollectionActionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ id: string }> {
    const result: Result<{ id: string }, DomainError> = await this.commandBus.execute(
      new RecordCollectionActionCommand(
        id,
        {
          action: body.action,
          contactName: body.contactName ?? null,
          result: body.result,
          promiseDate: body.promiseDate ?? null,
          promiseAmountCents: body.promiseAmountCents ?? null,
        },
        staff,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Get('receipts')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cobros de clientes, los más recientes primero' })
  listReceipts(@Query() query: ReceiptQueryDto): Promise<Page<ReceiptRow>> {
    return this.queryBus.execute(
      new ListCustomerReceiptsQuery({
        q: query.q ?? null,
        status: query.status ?? null,
        customerId: query.customerId ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
  }

  @Post('receipts')
  @RequirePermissions(COLLECT)
  @ApiCreatedResponse({ description: 'Cobro registrado (`COB-`), sin aplicar' })
  async registerReceipt(
    @Body() body: RegisterReceiptDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ReceiptRef> {
    const result: Result<ReceiptRef, DomainError> = await this.commandBus.execute(
      new RegisterCustomerReceiptCommand(
        {
          customerId: body.customerId ?? null,
          companyBankAccountId: body.companyBankAccountId ?? null,
          medium: body.medium,
          operationNumber: body.operationNumber ?? null,
          receiptDate: body.receiptDate,
          amountCents: body.amountCents,
          notes: body.notes ?? null,
        },
        staff,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Get('receipts/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cobro con sus aplicaciones a cuotas' })
  async getReceipt(@Param('id', ParseUUIDPipe) id: string): Promise<ReceiptDetail> {
    const result: Result<ReceiptDetail, DomainError> = await this.queryBus.execute(
      new GetCustomerReceiptQuery(id),
    );
    return unwrapOrThrow(result);
  }

  @Post('receipts/:id/apply')
  @HttpCode(200)
  @RequirePermissions(COLLECT)
  @ApiOkResponse({
    description: 'Cobro identificado y aplicado; libera el crédito si ya no debe en el tramo que bloquea',
  })
  async applyReceipt(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ApplyReceiptDto,
  ): Promise<AppliedReceiptResult> {
    const result: Result<AppliedReceiptResult, DomainError> = await this.commandBus.execute(
      new ApplyCustomerReceiptCommand(
        id,
        body.version,
        body.customerId ?? null,
        body.allocations?.map((allocation) => ({
          installmentId: allocation.installmentId,
          amountCents: allocation.amountCents,
        })) ?? null,
      ),
    );
    return unwrapOrThrow(result);
  }
}

/** Secuencia de cobranza para **Vercel Cron** (diario 08:00 de Lima). `Authorization: Bearer $CRON_SECRET`. */
@ApiExcludeController()
@Controller('internal/receivables')
export class CollectionsCronController {
  constructor(
    private readonly config: AppConfig,
    private readonly commandBus: CommandBus,
  ) {}

  @Public()
  @Get('dunning')
  dunning(@Headers('authorization') authorization?: string): Promise<DunningReport> {
    const secret = this.config.integration.cronSecret;
    const left = Buffer.from(authorization ?? '');
    const right = Buffer.from(`Bearer ${secret ?? ''}`);
    if (secret === null || left.length !== right.length || !timingSafeEqual(left, right)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commandBus.execute(new RunDunningCommand());
  }
}
