import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Param,
  ParseFilePipeBuilder,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  type ApiBodyOptions,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProduces,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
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
  type ImportJobView,
  type ImportRowStatus,
  type ImportRowView,
  type Page,
} from '../../application/ports';
import {
  ExecuteInitialStockImportCommand,
  SimulateInitialStockImportCommand,
} from '../../application/initial-stock-import';
import { ExecuteProductImportCommand, SimulateProductImportCommand } from '../../application/product-import';
import { GetImportJobQuery, ListImportJobsQuery, ListImportRowsQuery } from '../../application/queries';
import { INITIAL_STOCK_COLUMNS, initialStockTemplateCsv } from '../../domain/initial-stock-sheet';
import { PRODUCT_COLUMNS, productTemplateCsv } from '../../domain/product-sheet';
import { MAX_IMPORT_ROWS } from '../../domain/sheet';

const RUN = 'erp:imports.run';
/** Además de `erp:imports.run`, lo que exige cargar cada entidad (lo mismo que el alta manual). */
const ENTITY_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  products: ['erp:products.write', 'erp:prices.write'],
  initial_stock: ['erp:inventory.adjust'],
};
const BOM = String.fromCharCode(0xfeff);
/** Un CSV de 1 000 filas pesa bastante menos; el tope evita cargar archivos enormes en memoria. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const ROW_STATUSES = ['ok', 'error', 'skipped'] as const;

interface UploadedCsv {
  readonly originalname: string;
  readonly mimetype: string;
  readonly buffer: Buffer;
}

const CSV_BODY: ApiBodyOptions = {
  schema: {
    type: 'object',
    required: ['file'],
    properties: {
      file: {
        type: 'string',
        format: 'binary',
        description: `CSV (coma, punto y coma o tabulador; UTF-8 o Windows-1252), hasta ${MAX_IMPORT_ROWS} filas`,
      },
    },
  },
};

/** Windows suele enviar los .csv como application/vnd.ms-excel. */
function csvFile(file: UploadedCsv) {
  const contentType = /\.csv$/i.test(file.originalname) ? 'text/csv' : file.mimetype;
  return { originalName: file.originalname, contentType, content: new Uint8Array(file.buffer) };
}

class JobParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

class ListJobsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: 'products' }) @IsOptional() @IsString() @MaxLength(60) entity?: string;
}

class ListRowsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ROW_STATUSES }) @IsOptional() @IsIn(ROW_STATUSES) status?: ImportRowStatus;
}

/**
 * Carga masiva (doc 17 §3.9): se sube el CSV y se **simula** (valida cada fila sin guardar
 * nada); si no hay errores, se **ejecuta** el mismo trabajo. Cada fila queda registrada.
 */
@ApiTags('imports')
@StaffAuth()
@Controller('imports')
export class ImportsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get('templates/products')
  @RequirePermissions(RUN)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="plantilla-productos.csv"')
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: `Plantilla CSV (UTF-8) con ejemplos. Columnas: ${PRODUCT_COLUMNS.map((c) => c.name).join(', ')}`,
  })
  productTemplate(): string {
    // BOM: sin él, Excel abre el UTF-8 como si fuera Windows-1252 y rompe las tildes.
    return `${BOM}${productTemplateCsv()}`;
  }

  @Post('products')
  @RequirePermissions(RUN, 'erp:products.write', 'erp:prices.write')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 }, defParamCharset: 'utf8' }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(CSV_BODY)
  @ApiCreatedResponse({
    description: 'Simulación: trabajo `validated` con `okRows` y `errorRows` (no crea nada)',
  })
  async simulateProducts(
    @UploadedFile(new ParseFilePipeBuilder().build({ fileIsRequired: true })) file: UploadedCsv,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ImportJobView> {
    return unwrapOrThrow(
      await this.commands.execute<SimulateProductImportCommand, Result<ImportJobView, DomainError>>(
        new SimulateProductImportCommand(csvFile(file), staff.userId),
      ),
    );
  }

  @Get('templates/initial-stock')
  @RequirePermissions(RUN)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="plantilla-stock-inicial.csv"')
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: `Plantilla CSV (UTF-8) con ejemplos. Columnas: ${INITIAL_STOCK_COLUMNS.map((c) => c.name).join(', ')}`,
  })
  initialStockTemplate(): string {
    return `${BOM}${initialStockTemplateCsv()}`;
  }

  /**
   * Stock inicial valorizado: una fila por SKU, almacén, ubicación y estado con el costo unitario
   * **sin IGV**. Al ejecutarse crea documentos `initial_balance` (uno por almacén).
   */
  @Post('initial-stock')
  @RequirePermissions(RUN, 'erp:inventory.adjust')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 }, defParamCharset: 'utf8' }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(CSV_BODY)
  @ApiCreatedResponse({
    description: 'Simulación: trabajo `validated` con `okRows` y `errorRows` (no mueve stock)',
  })
  async simulateInitialStock(
    @UploadedFile(new ParseFilePipeBuilder().build({ fileIsRequired: true })) file: UploadedCsv,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ImportJobView> {
    return unwrapOrThrow(
      await this.commands.execute<SimulateInitialStockImportCommand, Result<ImportJobView, DomainError>>(
        new SimulateInitialStockImportCommand(csvFile(file), staff.userId),
      ),
    );
  }

  @Post(':id/execute')
  @RequirePermissions(RUN)
  @HttpCode(200)
  @ApiOkResponse({
    description:
      'Crea lo simulado (solo si la simulación no tuvo errores). Exige además los permisos de la ' +
      'entidad: productos `erp:products.write` y `erp:prices.write`; stock inicial `erp:inventory.adjust`. ' +
      '409 si ya se ejecutó o se está ejecutando',
  })
  async execute(
    @Param() { id }: JobParamsDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ImportJobView> {
    const job = unwrapOrThrow(
      await this.queries.execute<GetImportJobQuery, Result<ImportJobView, DomainError>>(
        new GetImportJobQuery(id),
      ),
    );
    const missing = (ENTITY_PERMISSIONS[job.entity] ?? []).filter((p) => !staff.permissions.includes(p));
    if (missing.length > 0) throw new ForbiddenException(`Requiere ${missing.join(', ')}`);
    const command =
      job.entity === 'initial_stock'
        ? new ExecuteInitialStockImportCommand(id, staff)
        : new ExecuteProductImportCommand(id, staff.userId);
    return unwrapOrThrow(
      await this.commands.execute<typeof command, Result<ImportJobView, DomainError>>(command),
    );
  }

  @Get()
  @RequirePermissions(RUN)
  @ApiOkResponse({ description: 'Importaciones, la más reciente primero (paginado)' })
  list(@Query() { entity, page, pageSize }: ListJobsQueryDto): Promise<Page<ImportJobView>> {
    return this.queries.execute(new ListImportJobsQuery({ entity, page, pageSize }));
  }

  @Get(':id')
  @RequirePermissions(RUN)
  @ApiOkResponse({ description: 'Estado y contadores' })
  async get(@Param() { id }: JobParamsDto): Promise<ImportJobView> {
    return unwrapOrThrow(
      await this.queries.execute<GetImportJobQuery, Result<ImportJobView, DomainError>>(
        new GetImportJobQuery(id),
      ),
    );
  }

  @Get(':id/rows')
  @RequirePermissions(RUN)
  @ApiOkResponse({
    description: 'Filas con sus datos, errores y la entidad creada (paginado; `?status=error`)',
  })
  async rows(
    @Param() { id }: JobParamsDto,
    @Query() { status, page, pageSize }: ListRowsQueryDto,
  ): Promise<Page<ImportRowView>> {
    return unwrapOrThrow(
      await this.queries.execute<ListImportRowsQuery, Result<Page<ImportRowView>, DomainError>>(
        new ListImportRowsQuery(id, { status, page, pageSize }),
      ),
    );
  }
}
