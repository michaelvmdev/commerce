import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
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
import { type ReturnReceiptRow } from '../../application/ports';
import {
  GetReturnReceiptQuery,
  InspectReturnCommand,
  ListReturnReceiptsQuery,
} from '../../application/return-commands';
import {
  DESTINATIONS,
  type Destination,
  ITEM_CONDITIONS,
  type ItemCondition,
  RECEIPT_LIMITS,
  type ReceiptStatus,
  type ReturnReceiptProps,
} from '../../domain/return-receipt';

const READ = 'erp:sales.read';
const INSPECT = 'erp:returns.inspect';
const STATUSES: readonly ReceiptStatus[] = ['awaiting', 'inspected'];
const nullable = (_o: object, value: unknown) => value !== null;

class ReturnReceiptQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Número (DEV-7), pedido de venta, nombre o correo del cliente' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: ReceiptStatus;
}

class InspectionItemDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() itemId!: string;
  @ApiProperty({ enum: ITEM_CONDITIONS }) @IsIn(ITEM_CONDITIONS) condition!: ItemCondition;
  @ApiProperty({ description: 'false = no se acepta (vuelve al cliente, sin movimiento de stock)' })
  @IsBoolean()
  accepted!: boolean;

  @ApiPropertyOptional({
    enum: DESTINATIONS,
    nullable: true,
    description: 'Obligatorio si se acepta: `stock` (solo revendible), `quarantine`, `scrap`, `supplier`',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsIn(DESTINATIONS)
  destination?: Destination | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Obligatorio si no se acepta (se le comunica al cliente)',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(RECEIPT_LIMITS.notes)
  notes?: string | null;
}

class InspectionDto {
  @ApiProperty({ description: 'Versión de la devolución que se ve (concurrencia optimista)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;

  @ApiPropertyOptional({ format: 'date-time', description: 'Cuándo llegó el producto (por defecto, ahora)' })
  @IsOptional()
  @IsDateString()
  receivedAt?: string;

  @ApiProperty({ type: [InspectionItemDto] })
  @ValidateNested({ each: true })
  @Type(() => InspectionItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  items!: InspectionItemDto[];
}

/**
 * Devoluciones del e-commerce en el almacén (doc 06 §3, doc 13 §10.2): llegan aprobadas con
 * `ReturnRequested`; la inspección devuelve lo aceptado al stock y avisa a la tienda.
 */
@ApiTags('returns')
@Controller('returns')
@StaffAuth()
export class ReturnsController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get()
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Devoluciones; las que esperan el producto primero, las más antiguas arriba',
  })
  async list(
    @Query() query: ReturnReceiptQueryDto,
  ): Promise<{ items: ReturnReceiptRow[]; total: number; page: number; pageSize: number }> {
    const result: { items: ReturnReceiptRow[]; total: number } = await this.queryBus.execute(
      new ListReturnReceiptsQuery({
        status: query.status ?? null,
        q: query.q ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...result, page: query.page, pageSize: query.pageSize };
  }

  @Get(':id')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Devolución con motivo, cliente, ítems, costo con que salió e inspección' })
  async get(@Param('id') id: string): Promise<ReturnReceiptProps> {
    const result: Result<ReturnReceiptProps, DomainError> = await this.queryBus.execute(
      new GetReturnReceiptQuery(id),
    );
    return unwrapOrThrow(result);
  }

  @Post(':id/inspection')
  @HttpCode(200)
  @RequirePermissions(INSPECT)
  @ApiOkResponse({
    description:
      'Registra la recepción e inspección: lo aceptado entra al stock (documento `customer_return`, SUNAT 05, al costo con que salió) y la tienda recibe `ReturnInspected`',
  })
  async inspect(
    @Param('id') id: string,
    @Body() body: InspectionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ReturnReceiptProps> {
    const result: Result<ReturnReceiptProps, DomainError> = await this.commandBus.execute(
      new InspectReturnCommand(
        id,
        body.version,
        {
          receivedAt: body.receivedAt === undefined ? null : new Date(body.receivedAt),
          items: body.items.map((item) => ({
            itemId: item.itemId,
            condition: item.condition,
            accepted: item.accepted,
            destination: item.destination ?? null,
            notes: item.notes ?? null,
          })),
        },
        staff,
      ),
    );
    return unwrapOrThrow(result);
  }
}
