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
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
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
import {
  ChangePurchaseOrderStatusCommand,
  CreatePurchaseOrderCommand,
  GetGoodsReceiptQuery,
  GetPurchaseOrderQuery,
  ListGoodsReceiptsQuery,
  ListPurchaseOrdersQuery,
  type OrderRef,
  type OrderRequest,
  ReceiveGoodsCommand,
  SubmitPurchaseOrderCommand,
  UpdatePurchaseOrderCommand,
} from '../../application/order-commands';
import {
  type GoodsReceiptRow,
  type GoodsReceiptView,
  type Page,
  type PurchaseOrderRow,
  type PurchaseOrderView,
} from '../../application/ports';
import {
  type GoodsReceiptProps,
  RECEIPT_LIMITS,
  RECEIPT_STOCK_STATUSES,
  type ReceiptStockStatus,
} from '../../domain/goods-receipt';
import {
  INCOTERMS,
  ORDER_LIMITS,
  PURCHASE_ORDER_STATUSES,
  type PurchaseOrderStatus,
  TAX_CATEGORIES,
  type TaxCategory,
} from '../../domain/purchase-order';
import { PURCHASE_CURRENCIES, type PurchaseCurrency } from '../../domain/supplier';

const READ = 'erp:purchasing.read';
const WRITE = 'erp:purchasing.write';
/** Recibe el almacén (doc 14 §1.1: almacén registra recepciones, no toca precios). */
const RECEIVE = 'erp:inventory.move';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const nullable = (_o: object, value: unknown) => value !== null;

class OrderQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Número (OC-000012), razón social o documento del proveedor' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: PURCHASE_ORDER_STATUSES })
  @IsOptional()
  @IsIn(PURCHASE_ORDER_STATUSES)
  status?: PurchaseOrderStatus;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() supplierId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() warehouseId?: string;
}

class OrderLineDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() variantId!: string;

  @ApiPropertyOptional({ nullable: true, description: 'Por defecto, «Producto (SKU)»' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(ORDER_LIMITS.description)
  description?: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'CJA', description: 'Unidad de compra' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(ORDER_LIMITS.uomCode)
  purchaseUomCode?: string | null;

  @ApiPropertyOptional({ default: 1, description: 'Unidades base por unidad de compra (caja de 12 = 12)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ORDER_LIMITS.uomFactor)
  uomFactor?: number;

  @ApiProperty({ description: 'Unidades de compra' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ORDER_LIMITS.quantity)
  quantity!: number;

  @ApiProperty({ example: '12.50', description: 'Precio por unidad de compra SIN IGV, hasta 6 decimales' })
  @IsString()
  @MaxLength(20)
  unitPrice!: string;

  @ApiPropertyOptional({ nullable: true, example: '5', description: 'Descuento en %, hasta 2 decimales' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(10)
  discountPercent?: string | null;

  @ApiPropertyOptional({ enum: TAX_CATEGORIES, default: 'gravado' })
  @IsOptional()
  @IsIn(TAX_CATEGORIES)
  taxCategory?: TaxCategory;

  @ApiPropertyOptional({ nullable: true, example: '2027-01-15' })
  @IsOptional()
  @ValidateIf(nullable)
  @Matches(ISO_DATE)
  expectedAt?: string | null;
}

class OrderDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() supplierId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() warehouseId!: string;

  @ApiPropertyOptional({ enum: PURCHASE_CURRENCIES, description: 'Por defecto, la del proveedor' })
  @IsOptional()
  @IsIn(PURCHASE_CURRENCIES)
  currency?: PurchaseCurrency;

  @ApiPropertyOptional({
    nullable: true,
    example: '3.745',
    description: 'Soles por dólar; por defecto, el último tipo de cambio venta SUNAT registrado',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(12)
  exchangeRate?: string | null;

  @ApiPropertyOptional({ description: 'Por defecto, el plazo del proveedor' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  paymentTermsDays?: number;

  @ApiPropertyOptional({ nullable: true, example: '2027-01-15' })
  @IsOptional()
  @ValidateIf(nullable)
  @Matches(ISO_DATE)
  expectedAt?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(ORDER_LIMITS.deliveryAddress)
  deliveryAddress?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(ORDER_LIMITS.notes)
  notes?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    enum: INCOTERMS,
    description: 'Incoterms 2020 de una compra al exterior',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsIn(INCOTERMS)
  incoterm?: string | null;

  @ApiProperty({ type: [OrderLineDto] })
  @ValidateNested({ each: true })
  @Type(() => OrderLineDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(ORDER_LIMITS.lines)
  lines!: OrderLineDto[];
}

class UpdateOrderDto extends OrderDto {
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

class ReasonDto extends VersionDto {
  @ApiProperty({ description: 'Motivo (3 a 500 caracteres)' })
  @IsString()
  @MaxLength(ORDER_LIMITS.reason)
  reason!: string;
}

class ReceiptLineDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() orderLineId!: string;

  @ApiProperty({ description: 'Unidades de compra que llegaron' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ORDER_LIMITS.quantity)
  quantityReceived!: number;

  @ApiPropertyOptional({ default: 0, description: 'De lo que llegó, cuánto se rechaza y se devuelve' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(ORDER_LIMITS.quantity)
  quantityRejected?: number;

  @ApiPropertyOptional({ nullable: true, description: 'Obligatorio si se rechaza algo' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(RECEIPT_LIMITS.rejectionReason)
  rejectionReason?: string | null;

  @ApiPropertyOptional({ enum: RECEIPT_STOCK_STATUSES, default: 'available' })
  @IsOptional()
  @IsIn(RECEIPT_STOCK_STATUSES)
  toStatus?: ReceiptStockStatus;
}

class ReceiptDto extends VersionDto {
  @ApiPropertyOptional({
    nullable: true,
    example: 'T001',
    description: 'Serie de la guía de remisión del proveedor',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(4)
  supplierGuideSeries?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '1234' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(8)
  supplierGuideNumber?: string | null;

  @ApiPropertyOptional({ format: 'date-time', description: 'Cuándo llegó (por defecto, ahora)' })
  @IsOptional()
  @IsDateString()
  receivedAt?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(RECEIPT_LIMITS.notes)
  notes?: string | null;

  @ApiProperty({ type: [ReceiptLineDto] })
  @ValidateNested({ each: true })
  @Type(() => ReceiptLineDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(RECEIPT_LIMITS.lines)
  lines!: ReceiptLineDto[];
}

class ReceiptQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Número de recepción u orden, número de guía o proveedor' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() purchaseOrderId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() warehouseId?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString() from?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString() to?: string;
}

function requestOf(body: OrderDto): OrderRequest {
  return {
    supplierId: body.supplierId,
    warehouseId: body.warehouseId,
    currency: body.currency ?? null,
    exchangeRate: body.exchangeRate ?? null,
    paymentTermsDays: body.paymentTermsDays ?? null,
    expectedAt: body.expectedAt ?? null,
    deliveryAddress: body.deliveryAddress ?? null,
    notes: body.notes ?? null,
    incoterm: body.incoterm ?? null,
    lines: body.lines.map((line) => ({
      variantId: line.variantId,
      description: line.description ?? null,
      purchaseUomCode: line.purchaseUomCode ?? null,
      uomFactor: line.uomFactor ?? 1,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discountPercent: line.discountPercent ?? null,
      taxCategory: line.taxCategory ?? 'gravado',
      expectedAt: line.expectedAt ?? null,
    })),
  };
}

/**
 * Órdenes de compra de bienes (doc 14 §4) con aprobación por monto y recepciones contra la orden
 * que entran al stock (§5, doc 13 §15).
 */
@ApiTags('purchasing')
@Controller('purchasing')
@StaffAuth()
export class PurchaseOrdersController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('orders')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Órdenes de compra, las más recientes primero' })
  async list(
    @Query() query: OrderQueryDto,
  ): Promise<Page<PurchaseOrderRow> & { page: number; pageSize: number }> {
    const result: Page<PurchaseOrderRow> = await this.queryBus.execute(
      new ListPurchaseOrdersQuery({
        q: query.q ?? null,
        status: query.status ?? null,
        supplierId: query.supplierId ?? null,
        warehouseId: query.warehouseId ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Post('orders')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ description: 'Borrador con totales calculados (precios sin IGV, IGV vigente)' })
  async create(@Body() body: OrderDto, @CurrentStaff() staff: AuthenticatedStaff): Promise<OrderRef> {
    const result: Result<OrderRef, DomainError> = await this.commandBus.execute(
      new CreatePurchaseOrderCommand(requestOf(body), staff),
    );
    return unwrapOrThrow(result);
  }

  @Get('orders/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Orden con líneas, pendiente por línea, aprobación y recepciones' })
  async get(@Param('id') id: string): Promise<PurchaseOrderView> {
    const result: Result<PurchaseOrderView, DomainError> = await this.queryBus.execute(
      new GetPurchaseOrderQuery(id),
    );
    return unwrapOrThrow(result);
  }

  @Put('orders/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Reemplaza cabecera y líneas (solo en borrador)' })
  async update(@Param('id') id: string, @Body() body: UpdateOrderDto): Promise<OrderRef> {
    const result: Result<OrderRef, DomainError> = await this.commandBus.execute(
      new UpdatePurchaseOrderCommand(id, body.version, requestOf(body)),
    );
    return unwrapOrThrow(result);
  }

  @Post('orders/:id/submit')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({
    description:
      'Pide la aprobación `purchase_order` por el total con IGV en soles; sin política aplicable queda aprobada. Retirar = cancelar la solicitud en /approvals',
  })
  async submit(
    @Param('id') id: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<OrderRef> {
    const result: Result<OrderRef, DomainError> = await this.commandBus.execute(
      new SubmitPurchaseOrderCommand(id, body.version, staff),
    );
    return unwrapOrThrow(result);
  }

  @Post('orders/:id/send')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Registra el envío al proveedor (aprobada → enviada)' })
  async send(@Param('id') id: string, @Body() body: VersionDto): Promise<OrderRef> {
    const result: Result<OrderRef, DomainError> = await this.commandBus.execute(
      new ChangePurchaseOrderStatusCommand(id, body.version, 'send', null),
    );
    return unwrapOrThrow(result);
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Anula una orden sin recepciones' })
  async cancel(@Param('id') id: string, @Body() body: ReasonDto): Promise<OrderRef> {
    const result: Result<OrderRef, DomainError> = await this.commandBus.execute(
      new ChangePurchaseOrderStatusCommand(id, body.version, 'cancel', body.reason),
    );
    return unwrapOrThrow(result);
  }

  @Post('orders/:id/close')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Cierra con faltante aceptado una orden recibida en parte' })
  async closeShort(@Param('id') id: string, @Body() body: ReasonDto): Promise<OrderRef> {
    const result: Result<OrderRef, DomainError> = await this.commandBus.execute(
      new ChangePurchaseOrderStatusCommand(id, body.version, 'close_short', body.reason),
    );
    return unwrapOrThrow(result);
  }

  @Post('orders/:id/receipts')
  @RequirePermissions(READ, RECEIVE)
  @ApiCreatedResponse({
    description:
      'Recepción contra la orden: lo aceptado entra al stock (documento `purchase_receipt`, SUNAT 02) al costo de la orden en soles; lo rechazado sigue pendiente',
  })
  async receive(
    @Param('id') id: string,
    @Body() body: ReceiptDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<{ receipt: GoodsReceiptProps; orderVersion: number }> {
    const result: Result<{ receipt: GoodsReceiptProps; orderVersion: number }, DomainError> =
      await this.commandBus.execute(
        new ReceiveGoodsCommand(
          id,
          body.version,
          {
            supplierGuideSeries: body.supplierGuideSeries ?? null,
            supplierGuideNumber: body.supplierGuideNumber ?? null,
            receivedAt: body.receivedAt === undefined ? null : new Date(body.receivedAt),
            notes: body.notes ?? null,
            lines: body.lines.map((line) => ({
              orderLineId: line.orderLineId,
              quantityReceived: line.quantityReceived,
              quantityRejected: line.quantityRejected ?? 0,
              rejectionReason: line.rejectionReason ?? null,
              toStatus: line.toStatus ?? 'available',
            })),
          },
          staff,
        ),
      );
    return unwrapOrThrow(result);
  }

  @Get('receipts')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Recepciones, las más recientes primero' })
  async listReceipts(
    @Query() query: ReceiptQueryDto,
  ): Promise<Page<GoodsReceiptRow> & { page: number; pageSize: number }> {
    const result: Page<GoodsReceiptRow> = await this.queryBus.execute(
      new ListGoodsReceiptsQuery({
        q: query.q ?? null,
        purchaseOrderId: query.purchaseOrderId ?? null,
        warehouseId: query.warehouseId ?? null,
        from: query.from === undefined ? null : new Date(query.from),
        to: query.to === undefined ? null : new Date(query.to),
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Get('receipts/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Recepción con líneas, costo por unidad de compra y documento de inventario',
  })
  async getReceipt(@Param('id') id: string): Promise<GoodsReceiptView> {
    const result: Result<GoodsReceiptView, DomainError> = await this.queryBus.execute(
      new GetGoodsReceiptQuery(id),
    );
    return unwrapOrThrow(result);
  }
}
