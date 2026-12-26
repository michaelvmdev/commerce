import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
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
  AddImportCostCommand,
  CancelImportFileCommand,
  type DeclarationRef,
  DeleteCustomsDeclarationCommand,
  type FileRef,
  GetImportFileQuery,
  GetImportLiquidationQuery,
  LiquidateImportFileCommand,
  ListImportFilesQuery,
  OpenImportFileCommand,
  PayCustomsDeclarationCommand,
  RegisterCustomsDeclarationCommand,
  RemoveImportCostCommand,
  UpdateImportFileCommand,
} from '../../application/customs-commands';
import {
  type FileRow,
  type FileView,
  type LiquidationRef,
  type LiquidationView,
  type Page,
} from '../../application/ports';
import {
  IMPORT_FILE_STATUSES,
  type ImportFileStatus,
  INCOTERMS,
  TRANSPORT_MODES,
} from '../../domain/import-file';
import { ALLOCATION_BASES, COST_CONCEPTS, type ImportCostProps } from '../../domain/landed-cost';

const READ = 'erp:customs.read';
const MANAGE = 'erp:customs.manage';
const PAY = 'erp:customs.pay';
const MAX_CENTS = 10_000_000_000;

class FileDetailsDto {
  @ApiPropertyOptional({ enum: INCOTERMS, description: 'Por defecto, el de las OC si todas tienen el mismo' })
  @IsOptional()
  @IsIn(INCOTERMS)
  incoterm?: string;

  @ApiProperty({ enum: TRANSPORT_MODES })
  @IsIn(TRANSPORT_MODES)
  transportMode!: string;

  @ApiPropertyOptional({ description: 'BL, AWB o guía del courier' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  transportDocument?: string;

  @ApiPropertyOptional({ example: 'CN', description: 'País de origen (ISO de 2 letras)' })
  @IsOptional()
  @IsString()
  @MaxLength(2)
  originCountry?: string;

  @ApiPropertyOptional({ example: '2027-02-15' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  expectedArrival?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

class OpenFileDto extends FileDetailsDto {
  @ApiProperty({ format: 'uuid', description: 'Proveedor del exterior' })
  @IsUUID()
  supplierId!: string;

  @ApiProperty({ type: [String], description: 'OC del proveedor, todas al mismo almacén' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  purchaseOrderIds!: string[];
}

class UpdateFileDto extends FileDetailsDto {
  @ApiProperty()
  @IsInt()
  @Min(0)
  version!: number;

  @ApiPropertyOptional({ type: [String], description: 'Solo antes de liquidar; sin él no cambian' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  purchaseOrderIds?: string[];
}

class VersionReasonDto {
  @ApiProperty()
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @MaxLength(500)
  reason!: string;
}

class VersionDto {
  @ApiProperty()
  @IsInt()
  @Min(0)
  version!: number;
}

class DeclarationDto {
  @ApiProperty({ example: '118-2026-10-012345', description: 'Aduana-año-régimen-correlativo' })
  @IsString()
  @MaxLength(20)
  number!: string;

  @ApiProperty({ example: '2026-12-20', description: 'Fecha de numeración' })
  @IsString()
  @MaxLength(10)
  declaredOn!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Agente de aduanas (proveedor)' })
  @IsOptional()
  @IsUUID()
  customsAgentSupplierId?: string;

  @ApiProperty({ example: '3.745000', description: 'Tipo de cambio de la DAM' })
  @IsString()
  @MaxLength(16)
  exchangeRate!: string;

  @ApiProperty({ description: 'Valor FOB en céntimos de dólar' })
  @IsInt()
  @Min(1)
  @Max(MAX_CENTS)
  fobUsdCents!: number;

  @ApiPropertyOptional({ description: 'Flete en céntimos de dólar' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  freightUsdCents?: number;

  @ApiPropertyOptional({ description: 'Seguro en céntimos de dólar' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  insuranceUsdCents?: number;

  @ApiPropertyOptional({ description: 'Derechos ad valorem (céntimos de sol)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  adValoremCents?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  iscCents?: number;

  @ApiPropertyOptional({ description: 'IGV de la importación (crédito fiscal)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  igvCents?: number;

  @ApiPropertyOptional({ description: 'IPM (crédito fiscal)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  ipmCents?: number;

  @ApiPropertyOptional({ description: 'Percepción del IGV (pago a cuenta)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  perceptionCents?: number;

  @ApiPropertyOptional({ description: 'Tasa de despacho' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  feesCents?: number;

  @ApiPropertyOptional({ description: 'Otros tributos que son costo' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CENTS)
  otherCents?: number;
}

class PayDeclarationDto {
  @ApiProperty()
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({ example: '2026-12-22' })
  @IsString()
  @MaxLength(10)
  paidOn!: string;

  @ApiProperty({ format: 'uuid', description: 'Cuenta de la empresa en soles' })
  @IsUUID()
  companyBankAccountId!: string;

  @ApiProperty({ description: 'Número de operación del banco' })
  @IsString()
  @MaxLength(40)
  operationNumber!: string;
}

class AddCostDto {
  @ApiProperty({ format: 'uuid', description: 'Factura de proveedor registrada en cuentas por pagar' })
  @IsUUID()
  supplierInvoiceId!: string;

  @ApiProperty({ enum: COST_CONCEPTS.filter((concept) => concept !== 'customs_duties') })
  @IsIn(COST_CONCEPTS)
  concept!: string;

  @ApiProperty({ minLength: 3, maxLength: 200 })
  @IsString()
  @MaxLength(200)
  description!: string;

  @ApiProperty({ enum: ALLOCATION_BASES, description: 'Base de reparto' })
  @IsIn(ALLOCATION_BASES)
  basis!: string;

  @ApiPropertyOptional({
    description: 'Sin IGV, en la moneda de la factura; sin él, todo lo que queda de su base',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_CENTS)
  amountCents?: number;
}

class FileQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Número, documento de transporte, proveedor, DAM u OC' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: IMPORT_FILE_STATUSES })
  @IsOptional()
  @IsIn(IMPORT_FILE_STATUSES)
  status?: ImportFileStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  supplierId?: string;
}

const detailsOf = (body: FileDetailsDto) => ({
  incoterm: body.incoterm ?? null,
  transportMode: body.transportMode,
  transportDocument: body.transportDocument ?? null,
  originCountry: body.originCountry ?? null,
  expectedArrival: body.expectedArrival ?? null,
  notes: body.notes ?? null,
});

@ApiTags('customs')
@Controller('customs')
@StaffAuth()
export class CustomsController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('files')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Expedientes de importación, los más recientes primero' })
  async files(@Query() query: FileQueryDto): Promise<Page<FileRow> & { page: number; pageSize: number }> {
    const result: Page<FileRow> = await this.queryBus.execute(
      new ListImportFilesQuery({
        q: query.q ?? null,
        status: query.status ?? null,
        supplierId: query.supplierId ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Get('files/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Expediente con sus OC, DAM, gastos y liquidaciones' })
  async file(@Param('id') id: string): Promise<FileView> {
    return unwrapOrThrow(
      await this.queryBus.execute<GetImportFileQuery, Result<FileView, DomainError>>(
        new GetImportFileQuery(id),
      ),
    );
  }

  @Post('files')
  @RequirePermissions(MANAGE)
  @ApiCreatedResponse({ description: 'Expediente abierto (`IMP-…`)' })
  async open(@Body() body: OpenFileDto, @CurrentStaff() staff: AuthenticatedStaff): Promise<FileRef> {
    return unwrapOrThrow(
      await this.commandBus.execute<OpenImportFileCommand, Result<FileRef, DomainError>>(
        new OpenImportFileCommand(body.supplierId, body.purchaseOrderIds, detailsOf(body), staff),
      ),
    );
  }

  @Put('files/:id')
  @RequirePermissions(MANAGE)
  @ApiOkResponse({ description: 'Datos del transporte y, antes de liquidar, las OC' })
  async update(@Param('id') id: string, @Body() body: UpdateFileDto): Promise<FileRef> {
    return unwrapOrThrow(
      await this.commandBus.execute<UpdateImportFileCommand, Result<FileRef, DomainError>>(
        new UpdateImportFileCommand(id, body.version, detailsOf(body), body.purchaseOrderIds ?? null),
      ),
    );
  }

  @Post('files/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOkResponse({ description: 'Expediente anulado (sin liquidaciones ni DAM pagada); libera sus OC' })
  async cancel(@Param('id') id: string, @Body() body: VersionReasonDto): Promise<FileRef> {
    return unwrapOrThrow(
      await this.commandBus.execute<CancelImportFileCommand, Result<FileRef, DomainError>>(
        new CancelImportFileCommand(id, body.version, body.reason),
      ),
    );
  }

  @Post('files/:id/declarations')
  @RequirePermissions(MANAGE)
  @ApiCreatedResponse({
    description: 'DAM registrada; sus derechos y tasas quedan como gasto del expediente',
  })
  async declare(
    @Param('id') id: string,
    @Body() body: DeclarationDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<DeclarationRef> {
    return unwrapOrThrow(
      await this.commandBus.execute<RegisterCustomsDeclarationCommand, Result<DeclarationRef, DomainError>>(
        new RegisterCustomsDeclarationCommand(
          id,
          {
            number: body.number,
            declaredOn: body.declaredOn,
            customsAgentSupplierId: body.customsAgentSupplierId ?? null,
            exchangeRate: body.exchangeRate,
            fobUsdCents: body.fobUsdCents,
            freightUsdCents: body.freightUsdCents ?? 0,
            insuranceUsdCents: body.insuranceUsdCents ?? 0,
            adValoremCents: body.adValoremCents ?? 0,
            iscCents: body.iscCents ?? 0,
            igvCents: body.igvCents ?? 0,
            ipmCents: body.ipmCents ?? 0,
            perceptionCents: body.perceptionCents ?? 0,
            feesCents: body.feesCents ?? 0,
            otherCents: body.otherCents ?? 0,
          },
          staff,
        ),
      ),
    );
  }

  @Delete('declarations/:id')
  @HttpCode(204)
  @RequirePermissions(MANAGE)
  async deleteDeclaration(@Param('id') id: string): Promise<void> {
    unwrapOrThrow(
      await this.commandBus.execute<DeleteCustomsDeclarationCommand, Result<void, DomainError>>(
        new DeleteCustomsDeclarationCommand(id),
      ),
    );
  }

  @Post('declarations/:id/payment')
  @HttpCode(200)
  @RequirePermissions(PAY)
  @ApiOkResponse({ description: 'DAM pagada; se concilia con la línea del extracto' })
  async pay(
    @Param('id') id: string,
    @Body() body: PayDeclarationDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<DeclarationRef> {
    return unwrapOrThrow(
      await this.commandBus.execute<PayCustomsDeclarationCommand, Result<DeclarationRef, DomainError>>(
        new PayCustomsDeclarationCommand(
          id,
          body.version,
          body.paidOn,
          body.companyBankAccountId,
          body.operationNumber,
          staff,
        ),
      ),
    );
  }

  @Post('files/:id/costs')
  @RequirePermissions(MANAGE)
  @ApiCreatedResponse({ description: 'Gasto tomado de una factura de proveedor' })
  async addCost(
    @Param('id') id: string,
    @Body() body: AddCostDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ImportCostProps> {
    return unwrapOrThrow(
      await this.commandBus.execute<AddImportCostCommand, Result<ImportCostProps, DomainError>>(
        new AddImportCostCommand(
          id,
          body.supplierInvoiceId,
          body.concept,
          body.description,
          body.basis,
          body.amountCents ?? null,
          staff,
        ),
      ),
    );
  }

  @Delete('files/:id/costs/:costId')
  @HttpCode(204)
  @RequirePermissions(MANAGE)
  async removeCost(@Param('id') id: string, @Param('costId') costId: string): Promise<void> {
    unwrapOrThrow(
      await this.commandBus.execute<RemoveImportCostCommand, Result<void, DomainError>>(
        new RemoveImportCostCommand(id, costId),
      ),
    );
  }

  @Post('files/:id/liquidations')
  @RequirePermissions(MANAGE)
  @ApiCreatedResponse({
    description: 'Liquidación (`LIQ-…`): reparte los gastos sin liquidar y revaloriza el inventario',
  })
  async liquidate(
    @Param('id') id: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<LiquidationRef> {
    return unwrapOrThrow(
      await this.commandBus.execute<LiquidateImportFileCommand, Result<LiquidationRef, DomainError>>(
        new LiquidateImportFileCommand(id, body.version, staff),
      ),
    );
  }

  @Get('liquidations/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Liquidación con el reparto por SKU y por gasto' })
  async liquidation(@Param('id') id: string): Promise<LiquidationView> {
    return unwrapOrThrow(
      await this.queryBus.execute<GetImportLiquidationQuery, Result<LiquidationView, DomainError>>(
        new GetImportLiquidationQuery(id),
      ),
    );
  }
}
