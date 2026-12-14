import { Body, Controller, Get, Header, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiExtraModels,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { type Response } from 'express';
import { type DomainError, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  AddVariantCommand,
  ChangeStatusCommand,
  CreateBrandCommand,
  CreateCategoryCommand,
  CreateProductCommand,
  type PriceRef,
  type ProductRef,
  SetVariantPriceCommand,
  UpdateProductCommand,
  UpdateVariantCommand,
} from '../../application/product-commands';
import {
  GetPriceHistoryQuery,
  GetProductQuery,
  ListBrandsQuery,
  ListCategoriesQuery,
  type Page,
  type PriceHistoryView,
  type ProductView,
  SearchProductsQuery,
} from '../../application/queries';
import { type ItemStatus, SUPPORTED_PRODUCT_KINDS, type TaxCategory } from '../../domain/product';

const ITEM_STATUSES = ['active', 'inactive', 'archived'] as const;
const TAX_CATEGORIES = ['gravado', 'exonerado', 'inafecto'] as const;

// ─── Requests ────────────────────────────────────────────────────────────────

class VariantRequestDto {
  @ApiProperty({ example: 'POLO-ROJ-M', description: 'Único e inmutable; se guarda en mayúsculas' })
  @IsString()
  @MaxLength(60)
  sku!: string;

  @ApiPropertyOptional({ description: 'Por defecto: nombre del producto + valores de opción' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ example: { Color: 'Rojo', Talla: 'M' }, description: 'Vacío en productos simples' })
  @IsOptional()
  @IsObject()
  optionValues?: Record<string, string>;

  @ApiPropertyOptional({ example: '7751271002141', description: 'GTIN (EAN-8/13, UPC-A, GTIN-14)' })
  @IsOptional()
  @IsString()
  @MaxLength(14)
  barcode?: string;

  @ApiPropertyOptional({ enum: TAX_CATEGORIES, default: 'gravado' })
  @IsOptional()
  @IsIn(TAX_CATEGORIES)
  taxCategory?: TaxCategory;

  @ApiPropertyOptional({ default: true, description: 'false = solo se entrega como regalo' })
  @IsOptional()
  @IsBoolean()
  isSellable?: boolean;

  @ApiPropertyOptional({ example: 180 })
  @IsOptional()
  @IsInt()
  weightGrams?: number;
}

class CreateProductRequestDto {
  @ApiProperty({ example: 'Polo básico' }) @IsString() @MaxLength(200) name!: string;

  @ApiProperty({ enum: SUPPORTED_PRODUCT_KINDS, example: 'variant' })
  @IsIn(SUPPORTED_PRODUCT_KINDS)
  kind!: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(5000) description?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() categoryId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() brandId?: string;

  @ApiProperty({ type: [VariantRequestDto] })
  @ValidateNested({ each: true })
  @Type(() => VariantRequestDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  variants!: VariantRequestDto[];
}

/** Versión que el usuario vio: si otro la cambió antes, responde 409 (`products.version_mismatch`). */
class VersionedRequestDto {
  @ApiPropertyOptional({ description: 'Versión del producto que se editó (concurrencia optimista)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  version?: number;
}

class UpdateProductRequestDto extends VersionedRequestDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) name?: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string | null;

  @ApiPropertyOptional({ nullable: true, format: 'uuid', type: String })
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @ApiPropertyOptional({ nullable: true, format: 'uuid', type: String })
  @IsOptional()
  @IsUUID()
  brandId?: string | null;
}

class AddVariantRequestDto extends VariantRequestDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) version?: number;
}

class UpdateVariantRequestDto extends VersionedRequestDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) name?: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(14)
  barcode?: string | null;

  @ApiPropertyOptional({ enum: TAX_CATEGORIES })
  @IsOptional()
  @IsIn(TAX_CATEGORIES)
  taxCategory?: TaxCategory;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isSellable?: boolean;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @IsOptional()
  @IsInt()
  weightGrams?: number | null;
}

class ChangeStatusRequestDto extends VersionedRequestDto {
  @ApiProperty({ enum: ITEM_STATUSES, description: '`archived` es definitivo' })
  @IsIn(ITEM_STATUSES)
  status!: ItemStatus;
}

class SetPriceRequestDto {
  @ApiProperty({ example: 4990, description: 'Precio de venta en céntimos, **con IGV incluido**' })
  @IsInt()
  @Min(1)
  priceCents!: number;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    example: 5990,
    description: 'Precio tachado: debe haberse cobrado en los últimos 30 días',
  })
  @IsOptional()
  @IsInt()
  compareAtPriceCents?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: 'Piso que ninguna promoción puede perforar',
  })
  @IsOptional()
  @IsInt()
  minimumPriceCents?: number | null;

  @ApiPropertyOptional({ example: 'Campaña de verano' })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  reason?: string;
}

class SearchProductsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Nombre, SKU o código de barras' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: ITEM_STATUSES }) @IsOptional() @IsIn(ITEM_STATUSES) status?: ItemStatus;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() categoryId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() brandId?: string;
}

class ProductParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

class VariantParamsDto extends ProductParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() variantId!: string;
}

class VariantIdParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() variantId!: string;
}

class CreateCategoryRequestDto {
  @ApiProperty({ example: 'ROPA' }) @IsString() @MaxLength(40) code!: string;
  @ApiProperty({ example: 'Ropa' }) @IsString() @MaxLength(120) name!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() parentId?: string;
}

class CreateBrandRequestDto {
  @ApiProperty({ example: 'Marca Perú' }) @IsString() @MaxLength(120) name!: string;
}

// ─── Responses ───────────────────────────────────────────────────────────────

class ProductRefResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 0 }) version!: number;
  @ApiProperty({ type: [String], format: 'uuid' }) variantIds!: string[];
}

class PriceResponseDto {
  @ApiProperty({ example: 4990 }) priceCents!: number;
  @ApiProperty({ nullable: true, type: Number }) compareAtPriceCents!: number | null;
  @ApiProperty({ nullable: true, type: Number }) minimumPriceCents!: number | null;
  @ApiProperty({ example: 'PEN' }) currency!: string;
}

class VariantResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'POLO-ROJ-M' }) sku!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ example: { Color: 'Rojo', Talla: 'M' } }) optionValues!: Record<string, string>;
  @ApiProperty({ nullable: true, type: String }) barcode!: string | null;
  @ApiProperty({ example: 'NIU' }) baseUomCode!: string;
  @ApiProperty({ enum: TAX_CATEGORIES }) taxCategory!: TaxCategory;
  @ApiProperty() isSellable!: boolean;
  @ApiProperty({ nullable: true, type: Number }) weightGrams!: number | null;
  @ApiProperty({ enum: ITEM_STATUSES }) status!: ItemStatus;
  @ApiProperty({
    type: PriceResponseDto,
    nullable: true,
    description: 'Lista por defecto; null = sin precio',
  })
  price!: PriceResponseDto | null;
}

class ReferenceResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

class ProductResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: SUPPORTED_PRODUCT_KINDS }) kind!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ type: ReferenceResponseDto, nullable: true }) category!: ReferenceResponseDto | null;
  @ApiProperty({ type: ReferenceResponseDto, nullable: true }) brand!: ReferenceResponseDto | null;
  @ApiProperty({ enum: ITEM_STATUSES }) status!: ItemStatus;
  @ApiProperty({ type: [VariantResponseDto] }) variants!: VariantResponseDto[];
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
  @ApiProperty({ description: 'Enviar en las ediciones para detectar cambios simultáneos' }) version!: number;

  static from(view: ProductView): ProductResponseDto {
    return {
      ...view,
      variants: view.variants.map((variant) => ({ ...variant, optionValues: { ...variant.optionValues } })),
      createdAt: view.createdAt.toISOString(),
      updatedAt: view.updatedAt.toISOString(),
    };
  }
}

class ProductPageResponseDto extends PageMetaDto {
  @ApiProperty({ type: [ProductResponseDto] }) items!: ProductResponseDto[];
}

class PriceRefResponseDto {
  @ApiProperty({ format: 'uuid' }) variantId!: string;
  @ApiProperty({ description: 'false si el precio ya era ese (no se registró nada)' }) changed!: boolean;
}

class PriceHistoryResponseDto {
  @ApiProperty() priceCents!: number;
  @ApiProperty({ nullable: true, type: Number }) compareAtPriceCents!: number | null;
  @ApiProperty() validFrom!: string;
  @ApiProperty({ nullable: true, type: String, description: 'null = vigente' }) validTo!: string | null;
  @ApiProperty({ nullable: true, type: String }) reason!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) changedByUserId!: string | null;
}

class CategoryResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) parentId!: string | null;
  @ApiProperty() isActive!: boolean;
}

class BrandResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() isActive!: boolean;
}

class CreatedIdResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
}

// ─── Controllers ─────────────────────────────────────────────────────────────

/** Maestro de productos (fuente de verdad de SKU y precio para toda la plataforma). */
@ApiTags('products')
@ApiExtraModels(ProductResponseDto)
@StaffAuth()
@Controller('products')
export class ProductsController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get()
  @RequirePermissions('erp:products.read')
  @ApiOkResponse({ type: ProductPageResponseDto })
  async search(@Query() query: SearchProductsQueryDto): Promise<ProductPageResponseDto> {
    const page = await this.queryBus.execute<SearchProductsQuery, Page<ProductView>>(
      new SearchProductsQuery({
        text: query.q,
        status: query.status,
        categoryId: query.categoryId,
        brandId: query.brandId,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return { ...page, items: page.items.map((view) => ProductResponseDto.from(view)) };
  }

  @Get(':id')
  @RequirePermissions('erp:products.read')
  @ApiOkResponse({ type: ProductResponseDto })
  async get(@Param() { id }: ProductParamsDto): Promise<ProductResponseDto> {
    const result = await this.queryBus.execute<GetProductQuery, Result<ProductView, DomainError>>(
      new GetProductQuery(id),
    );
    return ProductResponseDto.from(unwrapOrThrow(result));
  }

  @Post()
  @RequirePermissions('erp:products.write')
  @ApiCreatedResponse({ type: ProductRefResponseDto, description: 'Publica `ProductCreated` vía outbox' })
  async create(
    @Body() body: CreateProductRequestDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ProductRefResponseDto> {
    const ref = unwrapOrThrow(await this.run(new CreateProductCommand(body)));
    response.location(`/api/v1/products/${ref.id}`);
    return { ...ref, variantIds: [...ref.variantIds] };
  }

  @Patch(':id')
  @RequirePermissions('erp:products.write')
  @ApiOkResponse({ type: ProductRefResponseDto, description: 'Publica `ProductUpdated` si algo cambió' })
  async update(@Param() { id }: ProductParamsDto, @Body() { version, ...patch }: UpdateProductRequestDto) {
    return this.respond(await this.run(new UpdateProductCommand(id, patch, version)));
  }

  @Post(':id/variants')
  @RequirePermissions('erp:products.write')
  @ApiCreatedResponse({ type: ProductRefResponseDto })
  async addVariant(@Param() { id }: ProductParamsDto, @Body() { version, ...variant }: AddVariantRequestDto) {
    return this.respond(await this.run(new AddVariantCommand(id, variant, version)));
  }

  @Patch(':id/variants/:variantId')
  @RequirePermissions('erp:products.write')
  @ApiOkResponse({ type: ProductRefResponseDto, description: 'El SKU no se puede cambiar' })
  async updateVariant(
    @Param() { id, variantId }: VariantParamsDto,
    @Body() { version, ...patch }: UpdateVariantRequestDto,
  ) {
    return this.respond(await this.run(new UpdateVariantCommand(id, variantId, patch, version)));
  }

  @Put(':id/status')
  @RequirePermissions('erp:products.write')
  @ApiOkResponse({
    type: ProductRefResponseDto,
    description: 'Archivar es definitivo y archiva las variantes',
  })
  async changeStatus(@Param() { id }: ProductParamsDto, @Body() body: ChangeStatusRequestDto) {
    return this.respond(await this.run(new ChangeStatusCommand(id, null, body.status, body.version)));
  }

  @Put(':id/variants/:variantId/status')
  @RequirePermissions('erp:products.write')
  @ApiOkResponse({ type: ProductRefResponseDto, description: 'No se puede archivar la última variante' })
  async changeVariantStatus(
    @Param() { id, variantId }: VariantParamsDto,
    @Body() body: ChangeStatusRequestDto,
  ) {
    return this.respond(await this.run(new ChangeStatusCommand(id, variantId, body.status, body.version)));
  }

  private run(command: object): Promise<Result<ProductRef, DomainError>> {
    return this.commandBus.execute(command);
  }

  private respond(result: Result<ProductRef, DomainError>): ProductRefResponseDto {
    const ref = unwrapOrThrow(result);
    return { ...ref, variantIds: [...ref.variantIds] };
  }
}

/** Precios por variante en la lista por defecto (con IGV) y su historial (prueba ante Indecopi). */
@ApiTags('products')
@StaffAuth()
@Controller('variants/:variantId')
export class VariantPricesController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Put('price')
  @HttpCode(200)
  @RequirePermissions('erp:prices.write')
  @ApiOkResponse({ type: PriceRefResponseDto, description: 'Guarda el historial y publica `PriceChanged`' })
  async setPrice(
    @Param() { variantId }: VariantIdParamsDto,
    @Body() body: SetPriceRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<PriceRefResponseDto> {
    const result = await this.commandBus.execute<SetVariantPriceCommand, Result<PriceRef, DomainError>>(
      new SetVariantPriceCommand(staff.userId, variantId, {
        priceCents: body.priceCents,
        compareAtPriceCents: body.compareAtPriceCents ?? null,
        minimumPriceCents: body.minimumPriceCents ?? null,
        reason: body.reason ?? null,
      }),
    );
    return unwrapOrThrow(result);
  }

  @Get('price-history')
  @RequirePermissions('erp:products.read')
  @ApiOkResponse({ type: [PriceHistoryResponseDto] })
  async priceHistory(@Param() { variantId }: VariantIdParamsDto): Promise<PriceHistoryResponseDto[]> {
    const result = await this.queryBus.execute<GetPriceHistoryQuery, Result<PriceHistoryView[], DomainError>>(
      new GetPriceHistoryQuery(variantId),
    );
    return unwrapOrThrow(result).map((period) => ({
      ...period,
      validFrom: period.validFrom.toISOString(),
      validTo: period.validTo?.toISOString() ?? null,
    }));
  }
}

/** Categorías internas del ERP y marcas. */
@ApiTags('products')
@StaffAuth()
@Controller()
export class CatalogReferencesController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('product-categories')
  @RequirePermissions('erp:products.read')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: [CategoryResponseDto] })
  categories(): Promise<CategoryResponseDto[]> {
    return this.queryBus.execute(new ListCategoriesQuery());
  }

  @Post('product-categories')
  @RequirePermissions('erp:products.write')
  @ApiCreatedResponse({ type: CreatedIdResponseDto })
  async createCategory(@Body() body: CreateCategoryRequestDto): Promise<CreatedIdResponseDto> {
    return unwrapOrThrow(await this.commandBus.execute(new CreateCategoryCommand(body)));
  }

  @Get('brands')
  @RequirePermissions('erp:products.read')
  @ApiOkResponse({ type: [BrandResponseDto] })
  brands(): Promise<BrandResponseDto[]> {
    return this.queryBus.execute(new ListBrandsQuery());
  }

  @Post('brands')
  @RequirePermissions('erp:products.write')
  @ApiCreatedResponse({ type: CreatedIdResponseDto })
  async createBrand(@Body() body: CreateBrandRequestDto): Promise<CreatedIdResponseDto> {
    return unwrapOrThrow(await this.commandBus.execute(new CreateBrandCommand(body.name)));
  }
}
