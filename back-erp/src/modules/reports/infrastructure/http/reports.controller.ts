import { Controller, Get, Query } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiOkResponse, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, MaxLength } from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';

import { RequirePermissions, StaffAuth } from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  DeadStockQuery,
  type DeadStockReport,
  IgvReportQuery,
  type IgvReport,
  InventoryValuationQuery,
  LossReportQuery,
  type LossReport,
  SalesReportQuery,
  type SalesReport,
  type ValuationReport,
} from '../../application/report-queries';
import {
  DEAD_STOCK_DAYS,
  SALES_GROUPS,
  type SalesGroup,
  VALUATION_GROUPS,
  type ValuationGroup,
} from '../../domain/reports';

const READ = 'erp:reports.read';

class SalesQueryDto {
  @ApiPropertyOptional({ description: 'Desde (YYYY-MM-DD, Lima); por defecto el 1 del mes de `to`' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  from?: string;

  @ApiPropertyOptional({ description: 'Hasta (YYYY-MM-DD, inclusive); por defecto hoy. Máximo 366 días' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  to?: string;

  @ApiPropertyOptional({ enum: SALES_GROUPS, default: 'day' })
  @IsOptional()
  @IsIn(SALES_GROUPS)
  groupBy?: SalesGroup;
}

class ValuationQueryDto {
  @ApiPropertyOptional({ description: 'Al cierre de este día de Lima (YYYY-MM-DD); sin fecha, la actual' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  date?: string;

  @ApiPropertyOptional({ enum: VALUATION_GROUPS, default: 'category' })
  @IsOptional()
  @IsIn(VALUATION_GROUPS)
  groupBy?: ValuationGroup;
}

class DeadStockQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Días sin ventas',
    minimum: DEAD_STOCK_DAYS.min,
    maximum: DEAD_STOCK_DAYS.max,
    default: DEAD_STOCK_DAYS.default,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  days?: number;
}

class PeriodQueryDto {
  @ApiPropertyOptional({ description: 'Periodo tributario YYYY-MM; por defecto el mes en curso' })
  @IsOptional()
  @IsString()
  @MaxLength(7)
  period?: string;
}

class YearQueryDto {
  @ApiPropertyOptional({ description: 'Año; por defecto el en curso' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  year?: number;
}

@ApiTags('reports')
@Controller('reports')
@StaffAuth()
export class ReportsController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get('sales')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description:
      'Ventas de los pedidos (sin anulados) por día, mes, producto o categoría: unidades, descuento, venta sin IGV, IGV, ' +
      'costo y margen de lo despachado; totales con ticket promedio',
  })
  sales(@Query() query: SalesQueryDto): Promise<SalesReport> {
    return this.run(
      new SalesReportQuery({
        from: query.from ?? null,
        to: query.to ?? null,
        groupBy: query.groupBy ?? 'day',
      }),
    );
  }

  @Get('inventory-valuation')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Valorización al costo promedio por categoría (actual o a una fecha) o por almacén (actual)',
  })
  valuation(@Query() query: ValuationQueryDto): Promise<ValuationReport> {
    return this.run(
      new InventoryValuationQuery({ date: query.date ?? null, groupBy: query.groupBy ?? 'category' }),
    );
  }

  @Get('dead-stock')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Inventario sin ventas en N días (con stock y entrado antes del corte), por valor',
  })
  deadStock(@Query() query: DeadStockQueryDto): Promise<DeadStockReport> {
    return this.run(
      new DeadStockQuery({ days: query.days ?? null, page: query.page, pageSize: query.pageSize }),
    );
  }

  @Get('igv')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description:
      'IGV del periodo: débito fiscal de los comprobantes emitidos (notas restan) − crédito fiscal de las facturas de ' +
      'proveedor registradas en el periodo, en soles',
  })
  igv(@Query() query: PeriodQueryDto): Promise<IgvReport> {
    return this.run(new IgvReportQuery(query.period ?? null));
  }

  @Get('losses')
  @RequirePermissions(READ)
  @ApiOkResponse({
    description: 'Mermas, desmedros, robos y consumo interno del año, con el límite de 10 UIT',
  })
  losses(@Query() query: YearQueryDto): Promise<LossReport> {
    return this.run(new LossReportQuery(query.year ?? null));
  }

  private async run<T>(query: object): Promise<T> {
    const result: Result<T, DomainError> = await this.queryBus.execute(query);
    return unwrapOrThrow(result);
  }
}
