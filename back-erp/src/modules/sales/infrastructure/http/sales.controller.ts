import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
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
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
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
import { type DeliveredShipment, type DispatchedShipment } from '../../application/ports';
import {
  type Page,
  SALES_READ_MODEL,
  type SalesOrderDetail,
  type SalesOrderRow,
  type SalesReadModel,
  type ShipmentRow,
} from '../../application/queries';
import {
  CreateCarrierCommand,
  ListCarriersQuery,
  MarkShipmentDeliveredCommand,
  UpdateCarrierCommand,
} from '../../application/shipment-commands';
import { type CarrierProps } from '../../domain/carrier';
import { type ShipmentStatus } from '../../domain/shipment';
import {
  type AllocationSummary,
  AllocateSalesOrderCommand,
  DispatchSalesOrderCommand,
} from '../../application/sales-commands';
import { type SalesOrderStatus } from '../../domain/sales-order';

const READ = 'erp:sales.read';
const WRITE = 'erp:sales.write';
const SHIP = 'erp:shipping.write';
const MANAGE = 'erp:settings.manage';
const SHIPMENT_STATUSES: readonly ShipmentStatus[] = [
  'pending',
  'picking',
  'packed',
  'dispatched',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'delivery_failed',
  'returned_to_sender',
  'cancelled',
];
const HTTPS = { protocols: ['https'], require_protocol: true };
const STATUSES: readonly SalesOrderStatus[] = [
  'credit_hold',
  'approved',
  'in_fulfillment',
  'partially_shipped',
  'shipped',
  'cancelled',
  'rejected',
];

class SalesOrderQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Número del pedido, nombre o documento del cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: SalesOrderStatus;
}

class DispatchDto {
  @ApiProperty({ description: 'Versión del pedido que se ve (concurrencia optimista)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Obligatorio si el pedido se abasteció desde varios almacenes',
  })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @ApiPropertyOptional({ maxLength: 80, description: 'Número de guía del courier' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  trackingNumber?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Courier activo (`GET /sales/carriers`)' })
  @IsOptional()
  @IsUUID()
  carrierId?: string;

  @ApiPropertyOptional({
    description: 'Enlace de seguimiento (https). Si falta, se arma con la plantilla del courier y la guía',
  })
  @IsOptional()
  @IsUrl(HTTPS)
  @MaxLength(500)
  trackingUrl?: string;
}

class ShipmentQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Número del despacho o pedido, guía o nombre del cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: SHIPMENT_STATUSES })
  @IsOptional()
  @IsIn(SHIPMENT_STATUSES)
  status?: ShipmentStatus;
}

class DeliveryDto {
  @ApiProperty({ description: 'Versión del despacho que se ve (concurrencia optimista)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;

  @ApiPropertyOptional({ format: 'date-time', description: 'Cuándo se entregó (por defecto, ahora)' })
  @IsOptional()
  @IsDateString({ strict: true })
  deliveredAt?: string;

  @ApiPropertyOptional({ maxLength: 120, description: 'Quién recibió (prueba de entrega)' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  receivedBy?: string;
}

class CarrierFieldsDto {
  @ApiProperty({ maxLength: 120, example: 'Olva Courier' })
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    example: 'https://tracking.olva.example/{tracking}',
    description: 'Enlace https con {tracking}, que se reemplaza por la guía',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  trackingUrlTemplate?: string | null;
}

class CreateCarrierDto extends CarrierFieldsDto {
  @ApiProperty({ maxLength: 40, example: 'OLVA', description: 'Mayúsculas; no se cambia después' })
  @IsString()
  @MaxLength(40)
  code!: string;
}

class UpdateCarrierDto extends CarrierFieldsDto {
  @ApiProperty()
  @IsBoolean()
  isActive!: boolean;
}

class CarrierDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'OLVA' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) trackingUrlTemplate!: string | null;
  @ApiProperty() isActive!: boolean;
}

class DeliveredShipmentDto {
  @ApiProperty({ format: 'uuid' }) shipmentId!: string;
  @ApiProperty({ example: 'WEB-10004-1' }) number!: string;
  @ApiProperty({ enum: SHIPMENT_STATUSES }) status!: string;
  @ApiProperty() deliveredAt!: Date;
  @ApiProperty({ nullable: true, type: String }) receivedBy!: string | null;
  @ApiProperty() version!: number;
}

class AllocationSummaryDto {
  @ApiProperty({ description: 'Líneas que siguen sin almacén con stock' }) pendingLines!: number;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty() version!: number;
}

class DispatchedShipmentDto {
  @ApiProperty({ format: 'uuid' }) shipmentId!: string;
  @ApiProperty({ example: 'WEB-10004-1' }) number!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ format: 'uuid' }) inventoryDocumentId!: string;
  @ApiProperty({ example: 'INV-000012' }) inventoryDocumentNumber!: string;
  @ApiProperty({ nullable: true, type: String }) carrierCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) trackingNumber!: string | null;
  @ApiProperty({ nullable: true, type: String }) trackingUrl!: string | null;
  @ApiProperty({ description: 'Versión del despacho (para registrar la entrega)' }) shipmentVersion!: number;
  @ApiProperty({ enum: STATUSES }) orderStatus!: string;
  @ApiProperty() orderVersion!: number;
}

/**
 * Pedidos de venta (doc 15): hoy los del e-commerce, creados con `OrderPaid` y abastecidos
 * desde un almacén; el despacho registra la salida por venta en el inventario.
 */
@ApiTags('sales')
@Controller('sales')
@StaffAuth()
export class SalesController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
    @Inject(SALES_READ_MODEL) private readonly reads: SalesReadModel,
  ) {}

  @Get('orders')
  @RequirePermissions(READ)
  orders(@Query() query: SalesOrderQueryDto): Promise<Page<SalesOrderRow>> {
    return this.reads.orders({
      text: query.q ?? null,
      status: query.status ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('orders/:id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Pedido con cliente, líneas, reservas y despachos' })
  async order(@Param('id') id: string): Promise<SalesOrderDetail> {
    const detail = await this.reads.order(id);
    if (detail === null) throw new NotFoundException('El pedido de venta no existe');
    return detail;
  }

  @Post('orders/:id/allocate')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: AllocationSummaryDto, description: 'Reintenta abastecer las líneas sin almacén' })
  async allocate(@Param('id') id: string): Promise<AllocationSummary> {
    const result: Result<AllocationSummary, DomainError> = await this.commandBus.execute(
      new AllocateSalesOrderCommand(id),
    );
    return unwrapOrThrow(result);
  }

  @Post('orders/:id/shipments')
  @RequirePermissions(SHIP)
  @ApiCreatedResponse({
    type: DispatchedShipmentDto,
    description: 'Despacha lo asignado a un almacén: salida por venta (SUNAT 01) y despacho',
  })
  async dispatch(
    @Param('id') id: string,
    @Body() body: DispatchDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<DispatchedShipment> {
    const result: Result<DispatchedShipment, DomainError> = await this.commandBus.execute(
      new DispatchSalesOrderCommand(
        id,
        body.version,
        body.warehouseId ?? null,
        body.trackingNumber ?? null,
        staff,
        body.carrierId ?? null,
        body.trackingUrl ?? null,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Get('shipments')
  @RequirePermissions(SHIP)
  @ApiOkResponse({
    description: 'Despachos, los más antiguos primero (filtra `status=dispatched` para seguimiento)',
  })
  shipments(@Query() query: ShipmentQueryDto): Promise<Page<ShipmentRow>> {
    return this.reads.shipments({
      status: query.status ?? null,
      text: query.q ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Post('shipments/:id/delivery')
  @HttpCode(200)
  @RequirePermissions(SHIP)
  @ApiOkResponse({
    type: DeliveredShipmentDto,
    description: 'Registra la entrega y avisa a la tienda (`ShipmentDelivered`)',
  })
  async deliver(
    @Param('id') id: string,
    @Body() body: DeliveryDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<DeliveredShipment> {
    const result: Result<DeliveredShipment, DomainError> = await this.commandBus.execute(
      new MarkShipmentDeliveredCommand(
        id,
        body.version,
        body.deliveredAt === undefined ? null : new Date(body.deliveredAt),
        body.receivedBy ?? null,
        staff,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Get('carriers')
  @RequirePermissions(SHIP)
  @ApiOkResponse({ type: [CarrierDto], description: 'Couriers, los activos primero' })
  carriers(): Promise<CarrierProps[]> {
    return this.queryBus.execute(new ListCarriersQuery());
  }

  @Post('carriers')
  @RequirePermissions(MANAGE)
  @ApiCreatedResponse({ type: CarrierDto })
  async createCarrier(@Body() body: CreateCarrierDto): Promise<CarrierProps> {
    const result: Result<CarrierProps, DomainError> = await this.commandBus.execute(
      new CreateCarrierCommand(body.code, body.name, body.trackingUrlTemplate ?? null),
    );
    return unwrapOrThrow(result);
  }

  @Put('carriers/:id')
  @RequirePermissions(MANAGE)
  @ApiOkResponse({ type: CarrierDto })
  async updateCarrier(@Param('id') id: string, @Body() body: UpdateCarrierDto): Promise<CarrierProps> {
    const result: Result<CarrierProps, DomainError> = await this.commandBus.execute(
      new UpdateCarrierCommand(id, body.name, body.trackingUrlTemplate ?? null, body.isActive),
    );
    return unwrapOrThrow(result);
  }
}
