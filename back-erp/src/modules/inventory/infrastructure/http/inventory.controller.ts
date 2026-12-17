import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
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
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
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
  AddLocationCommand,
  CreateInventoryDocumentCommand,
  CreateWarehouseCommand,
  type DocumentRef,
  UpdateWarehouseCommand,
} from '../../application/inventory-commands';
import {
  type DocumentDetail,
  type DocumentSummary,
  INVENTORY_READ_MODEL,
  type InventoryReadModel,
  type MovementRow,
  type Page,
  type ReservationView,
  type StockDetail,
  type StockRow,
  type WarehouseView,
} from '../../application/queries';
import {
  ADJUSTMENT_TYPES,
  DOCUMENT_TYPES,
  MANUAL_DOCUMENT_TYPES,
  type InventoryDocumentType,
  STOCK_STATUSES,
  type StockStatus,
} from '../../domain/inventory-document';
import {
  LOCATION_KINDS,
  type LocationKind,
  WAREHOUSE_KINDS,
  type WarehouseKind,
} from '../../domain/warehouse';

const READ = 'erp:inventory.read';
const MOVE = 'erp:inventory.move';
const ADJUST = 'erp:inventory.adjust';
const MANAGE_WAREHOUSES = 'erp:settings.manage';
const DOCUMENT_STATUSES = ['pending_approval', 'posted', 'cancelled'] as const;
const RESERVATION_STATUSES = ['soft', 'confirmed', 'allocated', 'consumed', 'released', 'expired'] as const;

// ─── DTOs ────────────────────────────────────────────────────────────────────

class WarehouseSettingsDto {
  @ApiProperty({ example: 'Almacén principal' }) @IsString() @MaxLength(120) name!: string;
  @ApiPropertyOptional({ example: '150103', nullable: true })
  @IsOptional()
  @Matches(/^\d{6}$/)
  ubigeoCode?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(250) address?: string | null;
  @ApiProperty({ description: 'Su stock cuenta para la tienda online' }) @IsBoolean() sellsOnline!: boolean;
  @ApiProperty({ minimum: 0, maximum: 1000, description: 'Unidades por SKU que no se ofrecen online' })
  @IsInt()
  @Min(0)
  @Max(1000)
  onlineBufferUnits!: number;
  @ApiProperty({ example: 100 }) @IsInt() priority!: number;
  @ApiProperty() @IsBoolean() isActive!: boolean;
}

class CreateWarehouseDto extends WarehouseSettingsDto {
  @ApiProperty({ example: 'TDA01' }) @IsString() @MaxLength(20) code!: string;
  @ApiProperty({ enum: WAREHOUSE_KINDS }) @IsIn(WAREHOUSE_KINDS) kind!: WarehouseKind;
}

class CreateLocationDto {
  @ApiProperty({ example: 'A-01-2' }) @IsString() @MaxLength(40) code!: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(120) name?: string | null;
  @ApiProperty({ enum: LOCATION_KINDS }) @IsIn(LOCATION_KINDS) kind!: LocationKind;
}

class DocumentLineDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() variantId!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'Por defecto, la ubicación GENERAL' })
  @IsOptional()
  @IsUUID()
  locationId?: string | null;
  @ApiProperty({ minimum: 1, description: 'Unidades base (enteras)' }) @IsInt() @Min(1) quantity!: number;
  @ApiPropertyOptional({ enum: ['in', 'out'], description: 'Solo en `count_adjustment`' })
  @IsOptional()
  @IsIn(['in', 'out'])
  direction?: 'in' | 'out' | null;
  @ApiPropertyOptional({
    enum: STOCK_STATUSES,
    description: 'Salidas y cambios de estado (por defecto `available`)',
  })
  @IsOptional()
  @IsIn(STOCK_STATUSES)
  fromStatus?: StockStatus | null;
  @ApiPropertyOptional({ enum: STOCK_STATUSES, description: 'Entradas y cambios de estado' })
  @IsOptional()
  @IsIn(STOCK_STATUSES)
  toStatus?: StockStatus | null;
  @ApiPropertyOptional({
    minimum: 0,
    description: 'Costo unitario SIN IGV en céntimos: obligatorio en el saldo inicial',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  unitCostCents?: number | null;
}

class CreateDocumentDto {
  @ApiProperty({ enum: MANUAL_DOCUMENT_TYPES })
  @IsIn(MANUAL_DOCUMENT_TYPES)
  type!: (typeof MANUAL_DOCUMENT_TYPES)[number];
  @ApiProperty({ format: 'uuid' }) @IsUUID() warehouseId!: string;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Motivo o sustento: obligatorio en ajustes y cambios de estado',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'Acta 2026-12' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string | null;
  @ApiPropertyOptional({
    format: 'date-time',
    nullable: true,
    description: 'Fecha del hecho (por defecto, ahora)',
  })
  @IsOptional()
  @IsISO8601()
  occurredAt?: string | null;
  @ApiProperty({ type: [DocumentLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => DocumentLineDto)
  lines!: DocumentLineDto[];
}

class StockQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'SKU o nombre' }) @IsOptional() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() warehouseId?: string;
  @ApiPropertyOptional({ description: 'Solo con stock físico' })
  @IsOptional()
  @IsIn(['true', 'false'])
  inStock?: 'true' | 'false';
}

class MovementQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() variantId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() warehouseId?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsISO8601() from?: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Exclusivo' })
  @IsOptional()
  @IsISO8601()
  to?: string;
}

class DocumentQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: DOCUMENT_TYPES })
  @IsOptional()
  @IsIn(DOCUMENT_TYPES)
  type?: InventoryDocumentType;
  @ApiPropertyOptional({ enum: DOCUMENT_STATUSES })
  @IsOptional()
  @IsIn(DOCUMENT_STATUSES)
  status?: (typeof DOCUMENT_STATUSES)[number];
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() warehouseId?: string;
}

class ReservationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: RESERVATION_STATUSES })
  @IsOptional()
  @IsIn(RESERVATION_STATUSES)
  status?: (typeof RESERVATION_STATUSES)[number];
  @ApiPropertyOptional({ description: 'Id del pedido del e-commerce' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  orderId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() variantId?: string;
}

class IdResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
}

class DocumentRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'INV-000012' }) number!: string;
  @ApiProperty({
    enum: DOCUMENT_STATUSES,
    description: '`pending_approval` = espera la aprobación de un supervisor',
  })
  status!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) approvalRequestId!: string | null;
}

/**
 * Inventario del ERP (doc 13): almacenes y ubicaciones, documentos que mueven stock (saldo
 * inicial, ajustes con aprobación, cambios de estado), stock por SKU, kardex y reservas.
 */
@ApiTags('inventory')
@Controller('inventory')
@StaffAuth()
export class InventoryController {
  constructor(
    private readonly commandBus: CommandBus,
    @Inject(INVENTORY_READ_MODEL) private readonly reads: InventoryReadModel,
  ) {}

  // ─── Almacenes ─────────────────────────────────────────────────────────────

  @Get('warehouses')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Almacenes con sus ubicaciones' })
  warehouses(): Promise<WarehouseView[]> {
    return this.reads.warehouses();
  }

  @Post('warehouses')
  @RequirePermissions(MANAGE_WAREHOUSES)
  @ApiCreatedResponse({
    type: IdResponseDto,
    description: 'Crea también las ubicaciones GENERAL y CUARENTENA',
  })
  async createWarehouse(@Body() body: CreateWarehouseDto): Promise<{ id: string }> {
    const result: Result<{ id: string }, DomainError> = await this.commandBus.execute(
      new CreateWarehouseCommand({ ...settings(body), code: body.code, kind: body.kind }),
    );
    return unwrapOrThrow(result);
  }

  @Put('warehouses/:id')
  @HttpCode(204)
  @RequirePermissions(MANAGE_WAREHOUSES)
  async updateWarehouse(@Param('id') id: string, @Body() body: WarehouseSettingsDto): Promise<void> {
    const result: Result<void, DomainError> = await this.commandBus.execute(
      new UpdateWarehouseCommand(id, settings(body)),
    );
    unwrapOrThrow(result);
  }

  @Post('warehouses/:id/locations')
  @RequirePermissions(MANAGE_WAREHOUSES)
  @ApiCreatedResponse({ type: IdResponseDto })
  async addLocation(@Param('id') id: string, @Body() body: CreateLocationDto): Promise<{ id: string }> {
    const result: Result<{ id: string }, DomainError> = await this.commandBus.execute(
      new AddLocationCommand(id, body.code, body.name ?? null, body.kind),
    );
    return unwrapOrThrow(result);
  }

  // ─── Stock y kardex ────────────────────────────────────────────────────────

  @Get('stock')
  @RequirePermissions(READ)
  stock(@Query() query: StockQueryDto): Promise<Page<StockRow>> {
    return this.reads.stock({
      text: query.q ?? null,
      warehouseId: query.warehouseId ?? null,
      onlyInStock: query.inStock === 'true',
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('stock/:variantId')
  @RequirePermissions(READ)
  async stockOf(@Param('variantId') variantId: string): Promise<StockDetail> {
    const detail = await this.reads.stockOf(variantId);
    if (detail === null) throw new NotFoundException('El SKU no existe');
    return detail;
  }

  @Get('movements')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Kardex: movimientos con saldo y costo promedio después de cada uno' })
  movements(@Query() query: MovementQueryDto): Promise<Page<MovementRow>> {
    return this.reads.movements({
      variantId: query.variantId ?? null,
      warehouseId: query.warehouseId ?? null,
      from: query.from === undefined ? null : new Date(query.from),
      to: query.to === undefined ? null : new Date(query.to),
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  // ─── Documentos ────────────────────────────────────────────────────────────

  @Get('documents')
  @RequirePermissions(READ)
  documents(@Query() query: DocumentQueryDto): Promise<Page<DocumentSummary>> {
    return this.reads.documents({
      type: query.type ?? null,
      status: query.status ?? null,
      warehouseId: query.warehouseId ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('documents/:id')
  @RequirePermissions(READ)
  async document(@Param('id') id: string): Promise<DocumentDetail> {
    const detail = await this.reads.document(id);
    if (detail === null) throw new NotFoundException('El documento no existe');
    return detail;
  }

  /**
   * Saldo inicial y ajustes exigen `erp:inventory.adjust`; los cambios de estado, `erp:inventory.move`.
   * Los ajustes quedan `pending_approval` hasta que un supervisor los apruebe en `/approvals`.
   */
  @Post('documents')
  @RequirePermissions(MOVE)
  @ApiCreatedResponse({ type: DocumentRefDto })
  async createDocument(
    @Body() body: CreateDocumentDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<DocumentRef> {
    const needsAdjust = body.type === 'initial_balance' || ADJUSTMENT_TYPES.includes(body.type);
    if (needsAdjust && !staff.permissions.includes(ADJUST)) {
      throw new ForbiddenException(`Requiere ${ADJUST}`);
    }
    const result: Result<DocumentRef, DomainError> = await this.commandBus.execute(
      new CreateInventoryDocumentCommand(
        {
          type: body.type,
          warehouseId: body.warehouseId,
          reason: body.reason ?? null,
          reference: body.reference ?? null,
          occurredAt:
            body.occurredAt === undefined || body.occurredAt === null ? null : new Date(body.occurredAt),
          lines: body.lines.map((line) => ({
            variantId: line.variantId,
            locationId: line.locationId ?? null,
            quantity: line.quantity,
            direction: line.direction ?? null,
            fromStatus: line.fromStatus ?? null,
            toStatus: line.toStatus ?? null,
            unitCostCents: line.unitCostCents ?? null,
          })),
        },
        staff,
      ),
    );
    return unwrapOrThrow(result);
  }

  // ─── Reservas ──────────────────────────────────────────────────────────────

  @Get('reservations')
  @RequirePermissions(READ)
  reservations(@Query() query: ReservationQueryDto): Promise<Page<ReservationView>> {
    return this.reads.reservations({
      status: query.status ?? null,
      orderId: query.orderId ?? null,
      variantId: query.variantId ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }
}

function settings(body: WarehouseSettingsDto) {
  return {
    name: body.name,
    ubigeoCode: body.ubigeoCode ?? null,
    address: body.address ?? null,
    sellsOnline: body.sellsOnline,
    onlineBufferUnits: body.onlineBufferUnits,
    priority: body.priority,
    isActive: body.isActive,
  };
}
