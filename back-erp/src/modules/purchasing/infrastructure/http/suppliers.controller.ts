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
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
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
import { type Page, type SupplierRow } from '../../application/ports';
import {
  AddSupplierBankAccountCommand,
  type BankAccountRef,
  ChangeSupplierStatusCommand,
  CreateSupplierCommand,
  DeactivateSupplierBankAccountCommand,
  GetSupplierQuery,
  ListSuppliersQuery,
  type SupplierRef,
  UpdateSupplierCommand,
} from '../../application/supplier-commands';
import {
  BANK_ACCOUNT_KINDS,
  type BankAccountKind,
  PARTY_DOCUMENT_TYPES,
  type PartyDocumentType,
  PURCHASE_CURRENCIES,
  type PurchaseCurrency,
  SUPPLIER_KINDS,
  SUPPLIER_LIMITS,
  SUPPLIER_STATUSES,
  type SupplierData,
  type SupplierKind,
  type SupplierProps,
  type SupplierStatus,
} from '../../domain/supplier';

const READ = 'erp:purchasing.read';
const WRITE = 'erp:suppliers.write';
const nullable = (_o: object, value: unknown) => value !== null;

class SupplierQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Razón social, nombre comercial o inicio del documento' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: SUPPLIER_STATUSES })
  @IsOptional()
  @IsIn(SUPPLIER_STATUSES)
  status?: SupplierStatus;

  @ApiPropertyOptional({ enum: SUPPLIER_KINDS })
  @IsOptional()
  @IsIn(SUPPLIER_KINDS)
  kind?: SupplierKind;
}

class ContactDto {
  @ApiProperty() @IsString() @MaxLength(SUPPLIER_LIMITS.contactName) name!: string;

  @ApiPropertyOptional({ nullable: true, example: 'Ventas' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.contactRole)
  role?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.email)
  email?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.phone)
  phone?: string | null;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() isPrimary?: boolean;
}

class SupplierDataDto {
  @ApiProperty({ example: 'Distribuidora Andina S.A.C.' })
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.legalName)
  legalName!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.tradeName)
  tradeName?: string | null;

  @ApiPropertyOptional({ enum: SUPPLIER_KINDS, default: 'goods' })
  @IsOptional()
  @IsIn(SUPPLIER_KINDS)
  kind?: SupplierKind;

  @ApiPropertyOptional({ default: 'PE', description: 'ISO 3166-1 alfa-2' })
  @IsOptional()
  @IsString()
  @MaxLength(2)
  country?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.fiscalAddress)
  fiscalAddress?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '150101' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(6)
  ubigeoCode?: string | null;

  @ApiPropertyOptional({ default: 0, description: 'Días de crédito (0 = contado)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(SUPPLIER_LIMITS.paymentTermsDays)
  paymentTermsDays?: number;

  @ApiPropertyOptional({ enum: PURCHASE_CURRENCIES, default: 'PEN' })
  @IsOptional()
  @IsIn(PURCHASE_CURRENCIES)
  currency?: PurchaseCurrency;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() isPerceptionAgent?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isWithholdingAgent?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isGoodTaxpayer?: boolean;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.email)
  email?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.phone)
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.website)
  website?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.notes)
  notes?: string | null;

  @ApiPropertyOptional({ type: [ContactDto] })
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => ContactDto)
  @ArrayMaxSize(SUPPLIER_LIMITS.contacts)
  contacts?: ContactDto[];
}

class CreateSupplierDto extends SupplierDataDto {
  @ApiProperty({
    enum: PARTY_DOCUMENT_TYPES,
    description: '`foreign_tax_id` solo para proveedores extranjeros',
  })
  @IsIn(PARTY_DOCUMENT_TYPES)
  documentType!: PartyDocumentType;

  @ApiProperty({ example: '20100070970' })
  @IsString()
  @MaxLength(20)
  documentNumber!: string;
}

class UpdateSupplierDto extends SupplierDataDto {
  @ApiProperty({ description: 'Versión que se ve (concurrencia optimista)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

class VersionDto {
  @ApiProperty({ description: 'Versión que se ve (concurrencia optimista)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

class SupplierStatusDto extends VersionDto {
  @ApiProperty({ enum: SUPPLIER_STATUSES, description: 'prospect → active; active ⇄ blocked; → inactive' })
  @IsIn(SUPPLIER_STATUSES)
  status!: SupplierStatus;
}

class BankAccountDto extends VersionDto {
  @ApiPropertyOptional({ enum: BANK_ACCOUNT_KINDS, default: 'regular' })
  @IsOptional()
  @IsIn(BANK_ACCOUNT_KINDS)
  kind?: BankAccountKind;

  @ApiProperty({ example: 'BCP' }) @IsString() @MaxLength(SUPPLIER_LIMITS.bankName) bankName!: string;
  @ApiProperty({ enum: PURCHASE_CURRENCIES }) @IsIn(PURCHASE_CURRENCIES) currency!: PurchaseCurrency;
  @ApiProperty({ example: '193-1234567-0-12' }) @IsString() @MaxLength(30) accountNumber!: string;

  @ApiPropertyOptional({ nullable: true, description: 'Código de cuenta interbancario (20 dígitos)' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(24)
  cci?: string | null;

  @ApiProperty() @IsString() @MaxLength(SUPPLIER_LIMITS.holderName) holderName!: string;
}

function dataOf(body: SupplierDataDto): SupplierData {
  return {
    legalName: body.legalName,
    tradeName: body.tradeName ?? null,
    kind: body.kind ?? 'goods',
    country: body.country ?? 'PE',
    fiscalAddress: body.fiscalAddress ?? null,
    ubigeoCode: body.ubigeoCode ?? null,
    paymentTermsDays: body.paymentTermsDays ?? 0,
    currency: body.currency ?? 'PEN',
    isPerceptionAgent: body.isPerceptionAgent ?? false,
    isWithholdingAgent: body.isWithholdingAgent ?? false,
    isGoodTaxpayer: body.isGoodTaxpayer ?? false,
    email: body.email ?? null,
    phone: body.phone ?? null,
    website: body.website ?? null,
    notes: body.notes ?? null,
  };
}

/** Maestro de proveedores (doc 14 §2) con cuentas bancarias verificadas por otra persona (§2.1). */
@ApiTags('purchasing')
@Controller('purchasing/suppliers')
@StaffAuth()
export class SuppliersController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get()
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Proveedores por razón social, con cuentas por verificar y órdenes abiertas',
  })
  async list(
    @Query() query: SupplierQueryDto,
  ): Promise<Page<SupplierRow> & { page: number; pageSize: number }> {
    const result: Page<SupplierRow> = await this.queryBus.execute(
      new ListSuppliersQuery({
        q: query.q ?? null,
        status: query.status ?? null,
        kind: query.kind ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Post()
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ description: 'Proveedor creado como `prospect`; 409 `purchasing.supplier_exists`' })
  async create(@Body() body: CreateSupplierDto): Promise<SupplierRef> {
    const result: Result<SupplierRef, DomainError> = await this.commandBus.execute(
      new CreateSupplierCommand(body.documentType, body.documentNumber, dataOf(body), body.contacts ?? []),
    );
    return unwrapOrThrow(result);
  }

  @Get(':id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Proveedor con contactos y cuentas bancarias' })
  async get(@Param('id') id: string): Promise<SupplierProps> {
    const result: Result<SupplierProps, DomainError> = await this.queryBus.execute(new GetSupplierQuery(id));
    return unwrapOrThrow(result);
  }

  @Put(':id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Reemplaza datos y contactos (el documento no cambia)' })
  async update(@Param('id') id: string, @Body() body: UpdateSupplierDto): Promise<SupplierRef> {
    const result: Result<SupplierRef, DomainError> = await this.commandBus.execute(
      new UpdateSupplierCommand(id, body.version, dataOf(body), body.contacts ?? []),
    );
    return unwrapOrThrow(result);
  }

  @Put(':id/status')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Activa, bloquea (no se le compra) o da de baja' })
  async changeStatus(@Param('id') id: string, @Body() body: SupplierStatusDto): Promise<SupplierRef> {
    const result: Result<SupplierRef, DomainError> = await this.commandBus.execute(
      new ChangeSupplierStatusCommand(id, body.version, body.status),
    );
    return unwrapOrThrow(result);
  }

  @Post(':id/bank-accounts')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({
    description:
      'Registra la cuenta como `pending` y pide la aprobación `supplier_bank_account`: otra persona la verifica por un canal independiente',
  })
  async addBankAccount(
    @Param('id') id: string,
    @Body() body: BankAccountDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<BankAccountRef> {
    const result: Result<BankAccountRef, DomainError> = await this.commandBus.execute(
      new AddSupplierBankAccountCommand(
        id,
        body.version,
        {
          kind: body.kind ?? 'regular',
          bankName: body.bankName,
          currency: body.currency,
          accountNumber: body.accountNumber,
          cci: body.cci ?? null,
          holderName: body.holderName,
        },
        staff,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Post(':id/bank-accounts/:accountId/deactivate')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Desactiva la cuenta (no se borra); 409 si espera verificación' })
  async deactivateBankAccount(
    @Param('id') id: string,
    @Param('accountId') accountId: string,
    @Body() body: VersionDto,
  ): Promise<SupplierRef> {
    const result: Result<SupplierRef, DomainError> = await this.commandBus.execute(
      new DeactivateSupplierBankAccountCommand(id, accountId, body.version),
    );
    return unwrapOrThrow(result);
  }
}
