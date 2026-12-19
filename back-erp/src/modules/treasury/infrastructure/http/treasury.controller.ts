import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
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
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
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
import {
  type BankAccountView,
  type BatchRow,
  type BatchView,
  type InstallmentToPay,
  type Page,
  type PaymentRow,
} from '../../application/ports';
import {
  type BatchRef,
  CancelPaymentBatchCommand,
  CreateCompanyBankAccountCommand,
  GetPaymentBatchQuery,
  ListCompanyBankAccountsQuery,
  ListInstallmentsToPayQuery,
  ListPaymentBatchesQuery,
  ListSupplierPaymentsQuery,
  type PaymentResult,
  PreparePaymentBatchCommand,
  RegisterPaymentResultCommand,
  SubmitPaymentBatchCommand,
  UpdateCompanyBankAccountCommand,
} from '../../application/treasury-commands';
import { BANK_ACCOUNT_KINDS, type CompanyBankAccountProps } from '../../domain/company-bank-account';
import {
  BATCH_LIMITS,
  type BatchStatus,
  MAX_BATCH_INSTALLMENTS,
  PAYMENT_MEDIA,
  type PaymentStatus,
} from '../../domain/payment-batch';

const READ = 'erp:treasury.read';
const PREPARE = 'erp:treasury.prepare_payments';
const MANAGE = 'erp:settings.manage';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const BATCH_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'executing',
  'completed',
  'cancelled',
] as const;
const PAYMENT_STATUSES = ['draft', 'approved', 'sent', 'confirmed', 'failed', 'voided'] as const;

class BankAccountChangeDto {
  @ApiProperty({ example: 'BCP' }) @IsString() @MaxLength(80) bankName!: string;
  @ApiPropertyOptional({ description: 'CCI de 20 dígitos' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  cci?: string;
  @ApiPropertyOptional({ description: 'Cuenta contable PCGE 10xx', example: '1041' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  accountingAccount?: string;
}

class BankAccountDto extends BankAccountChangeDto {
  @ApiProperty({ enum: BANK_ACCOUNT_KINDS }) @IsIn(BANK_ACCOUNT_KINDS) kind!: string;
  @ApiProperty({ enum: ['PEN', 'USD'] }) @IsIn(['PEN', 'USD']) currency!: string;
  @ApiProperty({ example: '193-1234567-0-12' }) @IsString() @MaxLength(30) accountNumber!: string;
}

class UpdateBankAccountDto extends BankAccountChangeDto {
  @ApiProperty() @IsBoolean() isActive!: boolean;
}

class BatchLineDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() installmentId!: string;

  @ApiPropertyOptional({ description: 'Céntimos; sin monto = todo lo disponible de la cuota' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  amountCents?: number;
}

class BatchDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Cuenta de la empresa de la que salen los pagos (define la moneda)',
  })
  @IsUUID()
  companyBankAccountId!: string;

  @ApiProperty({ description: 'Fecha programada (YYYY-MM-DD)' }) @Matches(ISO_DATE) scheduledDate!: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(BATCH_LIMITS.notes) notes?: string;

  @ApiProperty({ type: [BatchLineDto] })
  @ValidateNested({ each: true })
  @Type(() => BatchLineDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_INSTALLMENTS)
  lines!: BatchLineDto[];
}

class VersionDto {
  @ApiProperty({ description: 'Versión que se ve (concurrencia optimista)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

class ReasonDto extends VersionDto {
  @ApiProperty({ description: 'Motivo' }) @IsString() @MaxLength(BATCH_LIMITS.reason) reason!: string;
}

class ExecutionDto extends VersionDto {
  @ApiProperty({ description: 'Fecha del pago en el banco (YYYY-MM-DD)' })
  @Matches(ISO_DATE)
  paymentDate!: string;
  @ApiProperty({ enum: PAYMENT_MEDIA }) @IsIn(PAYMENT_MEDIA) medium!: string;

  @ApiPropertyOptional({ description: 'Número de operación (o de cheque); obligatorio salvo en efectivo' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  operationNumber?: string;

  @ApiPropertyOptional({ description: 'Comisión del banco en céntimos' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  bankFeeCents?: number;
}

class InstallmentQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['PEN', 'USD'] }) @IsOptional() @IsIn(['PEN', 'USD']) currency?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() supplierId?: string;
  @ApiPropertyOptional({ description: 'Que vencen hasta (YYYY-MM-DD)' })
  @IsOptional()
  @Matches(ISO_DATE)
  dueTo?: string;
}

class BatchQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: BATCH_STATUSES }) @IsOptional() @IsIn(BATCH_STATUSES) status?: BatchStatus;
}

class PaymentQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() supplierId?: string;
  @ApiPropertyOptional({ enum: PAYMENT_STATUSES })
  @IsOptional()
  @IsIn(PAYMENT_STATUSES)
  status?: PaymentStatus;
  @ApiPropertyOptional({ description: 'Desde (YYYY-MM-DD)' }) @IsOptional() @Matches(ISO_DATE) from?: string;
  @ApiPropertyOptional({ description: 'Hasta (YYYY-MM-DD)' }) @IsOptional() @Matches(ISO_DATE) to?: string;
}

type Paged<T> = Page<T> & { page: number; pageSize: number };

@ApiTags('treasury')
@Controller('treasury')
@StaffAuth()
export class TreasuryController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('bank-accounts')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cuentas bancarias de la empresa (activas primero)' })
  bankAccounts(): Promise<BankAccountView[]> {
    return this.queryBus.execute(new ListCompanyBankAccountsQuery());
  }

  @Post('bank-accounts')
  @RequirePermissions(MANAGE)
  @ApiCreatedResponse({ description: 'Cuenta creada (número único; detracciones solo en soles)' })
  async createBankAccount(@Body() body: BankAccountDto): Promise<CompanyBankAccountProps> {
    const result: Result<CompanyBankAccountProps, DomainError> = await this.commandBus.execute(
      new CreateCompanyBankAccountCommand({
        bankName: body.bankName,
        kind: body.kind,
        currency: body.currency,
        accountNumber: body.accountNumber,
        cci: body.cci ?? null,
        accountingAccount: body.accountingAccount ?? null,
      }),
    );
    return unwrapOrThrow(result);
  }

  @Put('bank-accounts/:id')
  @RequirePermissions(MANAGE)
  @ApiOkResponse({
    description: 'Cambia banco, CCI, cuenta contable o estado (número, tipo y moneda no cambian)',
  })
  async updateBankAccount(
    @Param('id') id: string,
    @Body() body: UpdateBankAccountDto,
  ): Promise<CompanyBankAccountProps> {
    const result: Result<CompanyBankAccountProps, DomainError> = await this.commandBus.execute(
      new UpdateCompanyBankAccountCommand(id, {
        bankName: body.bankName,
        cci: body.cci ?? null,
        accountingAccount: body.accountingAccount ?? null,
        isActive: body.isActive,
      }),
    );
    return unwrapOrThrow(result);
  }

  @Get('installments')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cuotas que se pueden pagar, las que vencen antes primero' })
  async installments(@Query() query: InstallmentQueryDto): Promise<Paged<InstallmentToPay>> {
    const result: Page<InstallmentToPay> = await this.queryBus.execute(
      new ListInstallmentsToPayQuery({
        currency: query.currency ?? null,
        supplierId: query.supplierId ?? null,
        dueTo: query.dueTo ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Get('batches')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Lotes de pago, los más recientes primero' })
  async batches(@Query() query: BatchQueryDto): Promise<Paged<BatchRow>> {
    const result: Page<BatchRow> = await this.queryBus.execute(
      new ListPaymentBatchesQuery({
        status: query.status ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Post('batches')
  @RequirePermissions(PREPARE)
  @ApiCreatedResponse({ description: 'Lote en borrador: un pago por proveedor a su cuenta verificada' })
  async prepare(@Body() body: BatchDto, @CurrentStaff() staff: AuthenticatedStaff): Promise<BatchRef> {
    const result: Result<BatchRef, DomainError> = await this.commandBus.execute(
      new PreparePaymentBatchCommand(
        {
          companyBankAccountId: body.companyBankAccountId,
          scheduledDate: body.scheduledDate,
          notes: body.notes ?? null,
          lines: body.lines.map((line) => ({
            installmentId: line.installmentId,
            amountCents: line.amountCents ?? null,
          })),
        },
        staff,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Get('batches/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Lote con sus pagos, cuentas de destino y cuotas que cubre' })
  async batch(@Param('id') id: string): Promise<BatchView> {
    const result: Result<BatchView, DomainError> = await this.queryBus.execute(new GetPaymentBatchQuery(id));
    return unwrapOrThrow(result);
  }

  @Post('batches/:id/submit')
  @HttpCode(200)
  @RequirePermissions(PREPARE)
  @ApiOkResponse({ description: 'Pide la aprobación de otra persona (control dual, con 2FA en la semilla)' })
  submit(
    @Param('id') id: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<BatchRef> {
    return this.run(new SubmitPaymentBatchCommand(id, body.version, staff));
  }

  @Post('batches/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(PREPARE)
  @ApiOkResponse({ description: 'Anula un lote en borrador o aprobado sin pagos hechos' })
  cancel(@Param('id') id: string, @Body() body: ReasonDto): Promise<BatchRef> {
    return this.run(new CancelPaymentBatchCommand(id, body.version, body.reason));
  }

  @Post('batches/:id/payments/:paymentId/execution')
  @HttpCode(200)
  @RequirePermissions(PREPARE)
  @ApiOkResponse({
    description: 'Pago hecho en la banca por internet: baja las cuotas y la cuenta por pagar',
  })
  execute(
    @Param('id') id: string,
    @Param('paymentId') paymentId: string,
    @Body() body: ExecutionDto,
  ): Promise<BatchRef> {
    return this.result(id, paymentId, body.version, {
      kind: 'sent',
      paymentDate: body.paymentDate,
      medium: body.medium,
      operationNumber: body.operationNumber ?? null,
      bankFeeCents: body.bankFeeCents ?? 0,
    });
  }

  @Post('batches/:id/payments/:paymentId/failure')
  @HttpCode(200)
  @RequirePermissions(PREPARE)
  @ApiOkResponse({ description: 'El pago no se hizo o el banco lo rechazó: sus cuotas quedan libres' })
  fail(
    @Param('id') id: string,
    @Param('paymentId') paymentId: string,
    @Body() body: ReasonDto,
  ): Promise<BatchRef> {
    return this.result(id, paymentId, body.version, { kind: 'failed', reason: body.reason });
  }

  @Get('payments')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Pagos a proveedores, los más recientes primero' })
  async payments(@Query() query: PaymentQueryDto): Promise<Paged<PaymentRow>> {
    const result: Page<PaymentRow> = await this.queryBus.execute(
      new ListSupplierPaymentsQuery({
        supplierId: query.supplierId ?? null,
        status: query.status ?? null,
        from: query.from ?? null,
        to: query.to ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  private result(id: string, paymentId: string, version: number, result: PaymentResult): Promise<BatchRef> {
    return this.run(new RegisterPaymentResultCommand(id, paymentId, version, result));
  }

  private async run(command: object): Promise<BatchRef> {
    const result: Result<BatchRef, DomainError> = await this.commandBus.execute(command);
    return unwrapOrThrow(result);
  }
}
