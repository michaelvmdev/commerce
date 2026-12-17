import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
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
import { IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { type DispatchedShipment } from '../../application/ports';
import {
  type Page,
  SALES_READ_MODEL,
  type SalesOrderDetail,
  type SalesOrderRow,
  type SalesReadModel,
} from '../../application/queries';
import {
  type AllocationSummary,
  AllocateSalesOrderCommand,
  DispatchSalesOrderCommand,
} from '../../application/sales-commands';
import { type SalesOrderStatus } from '../../domain/sales-order';

const READ = 'erp:sales.read';
const WRITE = 'erp:sales.write';
const SHIP = 'erp:shipping.write';
const STATUSES: readonly SalesOrderStatus[] = [
  'approved',
  'in_fulfillment',
  'partially_shipped',
  'shipped',
  'cancelled',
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
      ),
    );
    return unwrapOrThrow(result);
  }
}
