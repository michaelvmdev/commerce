import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiExcludeController,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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
  MinLength,
  ValidateNested,
} from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';
import { type IdentityDocumentType } from '@commerce/peru';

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
  type CatalogEntryView,
  type Page,
  POS_READ_MODEL,
  type PosReadModel,
  type RegisterView,
  type ReturnView,
  type SaleSummaryView,
  type SaleView,
  type SessionSummaryView,
  type SessionView,
  type StaffRef,
} from '../../application/ports';
import {
  CreatePosReturnCommand,
  CreatePosSaleCommand,
  type PendingStepsReport,
  type ReturnRef,
  RetryPosReturnCommand,
  RetryPosSaleCommand,
  RunPosPendingStepsCommand,
  type SaleRef,
  type StepStatus,
} from '../../application/sale-commands';
import {
  ClosePosSessionCommand,
  CreatePosRegisterCommand,
  OpenPosSessionCommand,
  RegisterCashMovementCommand,
  UpdatePosRegisterCommand,
  type VersionRef,
} from '../../application/session-commands';
import { RETURN_STOCK_STATUSES, type ReturnStockStatus } from '../../domain/pos-return';
import { PAYMENT_MEDIUMS, type PaymentMedium, SALE_LIMITS } from '../../domain/pos-sale';
import { CASH_MOVEMENT_KINDS, type CashMovementKind, MAX_CASH_CENTS } from '../../domain/pos-session';

const READ = 'erp:pos.read';
const SELL = 'erp:pos.sell';
const MANAGE = 'erp:pos.manage';
const DOCUMENT_TYPES: readonly IdentityDocumentType[] = ['dni', 'ce', 'ruc', 'passport'];
const STEP_STATUSES: readonly StepStatus[] = ['pending', 'completed'];

const staffOf = (staff: AuthenticatedStaff): StaffRef => ({ userId: staff.userId, name: staff.name });

// ─── DTOs ───────────────────────────────────────────────────────────────────

class RegisterSettingsDto {
  @ApiProperty({ minLength: 2, maxLength: 120 }) @IsString() @MaxLength(120) name!: string;
  @ApiProperty({ format: 'uuid', description: 'Almacén de la tienda' }) @IsUUID() warehouseId!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'Sin lista: la `DEFAULT`' })
  @IsOptional()
  @IsUUID()
  priceListId?: string | null;

  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
}

class CreateRegisterDto extends RegisterSettingsDto {
  @ApiProperty({ description: 'Código en mayúsculas, inmutable', example: 'MIR01' })
  @IsString()
  @MaxLength(10)
  code!: string;
}

class UpdateRegisterDto extends RegisterSettingsDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
}

class CatalogQueryDto {
  @ApiProperty({ description: 'SKU, código de barras o parte del nombre' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  q!: string;

  @ApiPropertyOptional({ default: 20, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

class OpenSessionDto {
  @ApiPropertyOptional({
    default: 0,
    description:
      'Efectivo que el cajero cuenta al abrir (informativo: el arqueo parte de lo que dejó el turno anterior)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CASH_CENTS)
  openingFloatCents?: number;
}

class CashMovementDto {
  @ApiProperty({ enum: CASH_MOVEMENT_KINDS }) @IsIn(CASH_MOVEMENT_KINDS) kind!: CashMovementKind;
  @ApiProperty() @IsInt() @Min(1) @Max(MAX_CASH_CENTS) amountCents!: number;
  @ApiProperty({ minLength: 3, maxLength: 200 }) @IsString() @MaxLength(200) reason!: string;
}

class CloseSessionDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty({ description: 'Efectivo contado (arqueo ciego)' })
  @IsInt()
  @Min(0)
  @Max(MAX_CASH_CENTS)
  countedCashCents!: number;

  @ApiPropertyOptional({ default: 0, description: 'Efectivo que sale al banco' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_CASH_CENTS)
  depositCents?: number;

  @ApiPropertyOptional({ maxLength: 500, description: 'Obligatorio si la diferencia supera la tolerancia' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

class SessionQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() registerId?: string;
  @ApiPropertyOptional({ enum: ['open', 'closed'] }) @IsOptional() @IsIn(['open', 'closed']) status?: string;
}

class BuyerDto {
  @ApiProperty({ enum: DOCUMENT_TYPES }) @IsIn(DOCUMENT_TYPES) documentType!: IdentityDocumentType;
  @ApiProperty() @IsString() @MaxLength(20) documentNumber!: string;
  @ApiProperty() @IsString() @MaxLength(200) name!: string;
  @ApiPropertyOptional({ description: 'Obligatorio en factura' })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  fiscalAddress?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(254) email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) phone?: string;
}

class SaleLineDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() variantId!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(SALE_LIMITS.quantity) quantity!: number;
  @ApiPropertyOptional({ description: 'Descuento en % con hasta 2 decimales', example: '5' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,3}(\.\d{1,2})?$/)
  discountPercent?: string;
}

class PaymentDto {
  @ApiProperty({ enum: PAYMENT_MEDIUMS }) @IsIn(PAYMENT_MEDIUMS) medium!: PaymentMedium;
  @ApiPropertyOptional({ description: 'Tarjeta: `niubiz` o `izipay`; billetera: `yape` o `plin`' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  provider?: string;

  @ApiProperty() @IsInt() @Min(1) @Max(MAX_CASH_CENTS) amountCents!: number;
  @ApiPropertyOptional({ description: 'Efectivo recibido (para el vuelto)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_CASH_CENTS)
  tenderedCents?: number;

  @ApiPropertyOptional({ description: 'Número de operación del voucher o de la billetera' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  operationNumber?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) cardBrand?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4) cardLast4?: string;
}

class CreateSaleDto {
  @ApiProperty({ format: 'uuid', description: 'Lo genera la caja: reenviar la venta devuelve la misma' })
  @IsUUID()
  saleId!: string;

  @ApiProperty({ enum: ['boleta', 'factura'] }) @IsIn(['boleta', 'factura']) invoiceKind!:
    'boleta' | 'factura';
  @ApiPropertyOptional({
    type: BuyerDto,
    description: 'Sin comprador: boleta a «CLIENTES VARIOS» (solo bajo el umbral de identificación)',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => BuyerDto)
  buyer?: BuyerDto;

  @ApiProperty({ type: [SaleLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SALE_LIMITS.lines)
  @ValidateNested({ each: true })
  @Type(() => SaleLineDto)
  lines!: SaleLineDto[];

  @ApiProperty({ type: [PaymentDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SALE_LIMITS.payments)
  @ValidateNested({ each: true })
  @Type(() => PaymentDto)
  payments!: PaymentDto[];
}

class SaleQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() sessionId?: string;
  @ApiPropertyOptional({ enum: STEP_STATUSES }) @IsOptional() @IsIn(STEP_STATUSES) status?: StepStatus;
  @ApiPropertyOptional({ description: 'Número `POS-`, operación, documento o nombre del cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;
}

class ReturnLineDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() salesOrderLineId!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(SALE_LIMITS.quantity) quantity!: number;
  @ApiPropertyOptional({ enum: RETURN_STOCK_STATUSES, default: 'available' })
  @IsOptional()
  @IsIn(RETURN_STOCK_STATUSES)
  toStatus?: ReturnStockStatus;
}

class RefundDto {
  @ApiProperty({ enum: PAYMENT_MEDIUMS }) @IsIn(PAYMENT_MEDIUMS) medium!: PaymentMedium;
  @ApiPropertyOptional({ format: 'uuid', description: 'Pago con tarjeta o billetera que se revierte' })
  @IsOptional()
  @IsUUID()
  paymentId?: string;

  @ApiProperty() @IsInt() @Min(1) @Max(MAX_CASH_CENTS) amountCents!: number;
}

class CreateReturnDto {
  @ApiProperty({ enum: ['void', 'return'], description: '`void` anula toda la venta en su mismo turno' })
  @IsIn(['void', 'return'])
  kind!: 'void' | 'return';

  @ApiProperty({ format: 'uuid', description: 'Turno abierto de quien devuelve' })
  @IsUUID()
  sessionId!: string;

  @ApiProperty({ minLength: 3, maxLength: 250 }) @IsString() @MaxLength(250) reason!: string;
  @ApiPropertyOptional({ type: [ReturnLineDto], description: 'Obligatorio en una devolución' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SALE_LIMITS.lines)
  @ValidateNested({ each: true })
  @Type(() => ReturnLineDto)
  lines?: ReturnLineDto[];

  @ApiPropertyOptional({ type: [RefundDto], description: 'Sin indicar: por los mismos medios de la venta' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SALE_LIMITS.payments * 2)
  @ValidateNested({ each: true })
  @Type(() => RefundDto)
  refunds?: RefundDto[];
}

class ReturnQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() saleId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() sessionId?: string;
  @ApiPropertyOptional({ enum: STEP_STATUSES }) @IsOptional() @IsIn(STEP_STATUSES) status?: StepStatus;
}

// ─── Controlador ────────────────────────────────────────────────────────────

@ApiTags('pos')
@Controller('pos')
@StaffAuth()
export class PosController {
  constructor(
    private readonly commandBus: CommandBus,
    @Inject(POS_READ_MODEL) private readonly reads: PosReadModel,
  ) {}

  private async run<T>(command: object): Promise<T> {
    return unwrapOrThrow(await this.commandBus.execute<object, Result<T, DomainError>>(command));
  }

  @Get('registers')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cajas con su efectivo y el turno abierto' })
  registers(): Promise<RegisterView[]> {
    return this.reads.registers();
  }

  @Get('registers/:id')
  @RequirePermissions(READ)
  async register(@Param('id', ParseUUIDPipe) id: string): Promise<RegisterView> {
    const register = await this.reads.register(id);
    if (register === null) throw new NotFoundException('La caja no existe');
    return register;
  }

  @Post('registers')
  @RequirePermissions(MANAGE)
  @ApiCreatedResponse({
    description:
      'Crea la caja (409 `pos.register_code_taken`, 422 `pos.invalid_register`, `pos.warehouse_not_found`)',
  })
  createRegister(@Body() dto: CreateRegisterDto): Promise<VersionRef> {
    return this.run(
      new CreatePosRegisterCommand({
        code: dto.code,
        name: dto.name,
        warehouseId: dto.warehouseId,
        priceListId: dto.priceListId ?? null,
        isActive: dto.isActive ?? true,
      }),
    );
  }

  @Put('registers/:id')
  @RequirePermissions(MANAGE)
  @ApiOkResponse({ description: 'Cambia nombre, almacén, lista y estado (409 `pos.version_mismatch`)' })
  updateRegister(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRegisterDto,
  ): Promise<VersionRef> {
    return this.run(
      new UpdatePosRegisterCommand(id, dto.version, {
        name: dto.name,
        warehouseId: dto.warehouseId,
        priceListId: dto.priceListId ?? null,
        isActive: dto.isActive ?? true,
      }),
    );
  }

  @Get('registers/:id/catalog')
  @RequirePermissions(SELL)
  @ApiOkResponse({ description: 'Busca por SKU, código de barras o nombre, con precio y stock de la tienda' })
  async catalog(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CatalogQueryDto,
  ): Promise<CatalogEntryView[]> {
    const entries = await this.reads.catalog(id, query.q, query.limit ?? 20, new Date());
    if (entries === null) throw new NotFoundException('La caja no existe');
    return entries;
  }

  @Post('registers/:id/sessions')
  @RequirePermissions(SELL)
  @ApiCreatedResponse({
    description:
      'Abre un turno con el efectivo que dejó el anterior más el fondo (409 `pos.session_already_open`, 422 `pos.register_inactive`)',
  })
  openSession(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OpenSessionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<VersionRef & { number: string; previousCashCents: number }> {
    return this.run(new OpenPosSessionCommand(id, dto.openingFloatCents ?? 0, staffOf(staff)));
  }

  @Get('sessions')
  @RequirePermissions(READ)
  sessions(@Query() query: SessionQueryDto): Promise<Page<SessionSummaryView>> {
    return this.reads.sessions({
      registerId: query.registerId ?? null,
      status: query.status ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('sessions/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Resumen del turno (informe Z); lo esperado solo se ve al cerrar' })
  async session(@Param('id', ParseUUIDPipe) id: string): Promise<SessionView> {
    const session = await this.reads.session(id);
    if (session === null) throw new NotFoundException('El turno de caja no existe');
    return session;
  }

  @Post('sessions/:id/movements')
  @RequirePermissions(SELL)
  @ApiCreatedResponse({
    description:
      'Ingreso o retiro de efectivo con motivo (422 `pos.insufficient_cash`, 409 `pos.session_closed`)',
  })
  cashMovement(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CashMovementDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ id: string }> {
    return this.run(new RegisterCashMovementCommand(id, dto, staffOf(staff)));
  }

  @Post('sessions/:id/close')
  @RequirePermissions(SELL)
  @HttpCode(200)
  @ApiOkResponse({
    description:
      'Cierra con el arqueo ciego: lo esperado, la diferencia y el depósito (422 `pos.closing_notes_required`; otro cajero necesita `erp:pos.manage`)',
  })
  closeSession(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseSessionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<VersionRef> {
    return this.run(
      new ClosePosSessionCommand(
        id,
        dto.version,
        {
          countedCashCents: dto.countedCashCents,
          depositCents: dto.depositCents ?? 0,
          notes: dto.notes ?? null,
        },
        { ...staffOf(staff), permissions: staff.permissions },
      ),
    );
  }

  @Post('sessions/:id/sales')
  @RequirePermissions(SELL)
  @ApiCreatedResponse({
    description:
      'Registra la venta: pedido `POS-`, salida del almacén, pagos y comprobante (`status: pending` si un paso queda para el reintento; 422 `pos.discount_exceeds_policy`, `pos.payments_mismatch`, `pos.buyer_required`, `inventory.insufficient_stock`)',
  })
  createSale(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateSaleDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<SaleRef> {
    return this.run(
      new CreatePosSaleCommand(
        id,
        {
          saleId: dto.saleId,
          invoiceKind: dto.invoiceKind,
          buyer:
            dto.buyer === undefined
              ? null
              : {
                  documentType: dto.buyer.documentType,
                  documentNumber: dto.buyer.documentNumber,
                  name: dto.buyer.name,
                  fiscalAddress: dto.buyer.fiscalAddress ?? null,
                  email: dto.buyer.email ?? null,
                  phone: dto.buyer.phone ?? null,
                },
          lines: dto.lines.map((line) => ({
            variantId: line.variantId,
            quantity: line.quantity,
            discountPercent: line.discountPercent ?? null,
          })),
          payments: dto.payments.map((payment) => ({
            medium: payment.medium,
            provider: payment.provider ?? null,
            amountCents: payment.amountCents,
            tenderedCents: payment.tenderedCents ?? null,
            operationNumber: payment.operationNumber ?? null,
            cardBrand: payment.cardBrand ?? null,
            cardLast4: payment.cardLast4 ?? null,
          })),
        },
        staffOf(staff),
      ),
    );
  }

  @Get('sales')
  @RequirePermissions(READ)
  sales(@Query() query: SaleQueryDto): Promise<Page<SaleSummaryView>> {
    return this.reads.sales({
      sessionId: query.sessionId ?? null,
      status: query.status ?? null,
      q: query.q ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('sales/:id')
  @RequirePermissions(READ)
  async sale(@Param('id', ParseUUIDPipe) id: string): Promise<SaleView> {
    const sale = await this.reads.sale(id);
    if (sale === null) throw new NotFoundException('La venta no existe');
    return sale;
  }

  @Post('sales/:id/retry')
  @RequirePermissions(SELL)
  @HttpCode(200)
  @ApiOkResponse({ description: 'Reintenta el comprobante y las cuentas por cobrar de la venta' })
  retrySale(@Param('id', ParseUUIDPipe) id: string): Promise<{ id: string; status: StepStatus }> {
    return this.run(new RetryPosSaleCommand(id));
  }

  @Post('sales/:id/returns')
  @RequirePermissions(SELL)
  @ApiCreatedResponse({
    description:
      'Anula la venta (en su turno) o devuelve líneas: reingreso al stock, dinero devuelto y nota de crédito (409 `pos.sale_pending`; 422 `pos.void_other_session`, `pos.return_window_passed`, `pos.quantity_exceeds_sold`, `pos.insufficient_cash`)',
  })
  createReturn(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateReturnDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ReturnRef> {
    return this.run(
      new CreatePosReturnCommand(
        id,
        {
          kind: dto.kind,
          sessionId: dto.sessionId,
          reason: dto.reason,
          lines: (dto.lines ?? []).map((line) => ({
            salesOrderLineId: line.salesOrderLineId,
            quantity: line.quantity,
            toStatus: line.toStatus ?? 'available',
          })),
          refunds:
            dto.refunds === undefined
              ? null
              : dto.refunds.map((refund) => ({
                  medium: refund.medium,
                  paymentId: refund.paymentId ?? null,
                  amountCents: refund.amountCents,
                })),
        },
        staffOf(staff),
      ),
    );
  }

  @Get('returns')
  @RequirePermissions(READ)
  returns(@Query() query: ReturnQueryDto): Promise<Page<ReturnView>> {
    return this.reads.returns({
      saleId: query.saleId ?? null,
      sessionId: query.sessionId ?? null,
      status: query.status ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('returns/:id')
  @RequirePermissions(READ)
  async return(@Param('id', ParseUUIDPipe) id: string): Promise<ReturnView> {
    const item = await this.reads.return(id);
    if (item === null) throw new NotFoundException('La devolución no existe');
    return item;
  }

  @Post('returns/:id/retry')
  @RequirePermissions(SELL)
  @HttpCode(200)
  @ApiOkResponse({ description: 'Reintenta la nota de crédito y el abono a los adquirentes' })
  retryReturn(@Param('id', ParseUUIDPipe) id: string): Promise<{ id: string; status: StepStatus }> {
    return this.run(new RetryPosReturnCommand(id));
  }
}

/** Reintento de los pasos pendientes de la caja para **Vercel Cron** (`Bearer $CRON_SECRET`). */
@ApiExcludeController()
@Controller('internal/pos')
export class PosCronController {
  constructor(
    private readonly config: AppConfig,
    private readonly commandBus: CommandBus,
  ) {}

  @Public()
  @Get('retry')
  async retry(@Headers('authorization') authorization?: string): Promise<PendingStepsReport> {
    const secret = this.config.integration.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commandBus.execute(new RunPosPendingStepsCommand());
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
