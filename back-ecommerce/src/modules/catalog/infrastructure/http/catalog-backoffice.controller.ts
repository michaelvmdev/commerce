import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseFilePipeBuilder,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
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
  AddListingMediaCommand,
  HideListingCommand,
  type ListingRef,
  type MediaRef,
  PublishListingCommand,
  RemoveListingMediaCommand,
  ReorderListingMediaCommand,
  SetListingCategoriesCommand,
  UpdateListingCommand,
  UpdateListingMediaCommand,
} from '../../application/listing-commands';
import {
  type CategoryView,
  GetListingQuery,
  type ListingDetail,
  type ListingSummaryView,
  ListBrandsQuery,
  ListCategoriesQuery,
  type Page,
  SearchListingsQuery,
} from '../../application/queries';
import {
  CreateBrandCommand,
  CreateCategoryCommand,
  UpdateCategoryCommand,
} from '../../application/taxonomy-commands';
import { type PublicationStatus } from '../../domain/erp-catalog-sync';
import { LISTING_LIMITS } from '../../domain/product-listing';

const WRITE = 'ecommerce:catalog.write';
const PUBLISH = 'ecommerce:catalog.publish';
const PUBLICATION_STATUSES = ['draft', 'published', 'hidden', 'archived'] as const;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Archivo recibido por multer (sin depender de `@types/multer`). */
interface UploadedImage {
  readonly originalname: string;
  readonly mimetype: string;
  readonly buffer: Buffer;
}

// ─── Requests ────────────────────────────────────────────────────────────────

class ProductParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

class MediaParamsDto extends ProductParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() mediaId!: string;
}

class CategoryParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

/** Versión que el usuario vio: si cambió (otro usuario o el ERP), responde 409 `catalog.version_mismatch`. */
class VersionedDto {
  @ApiProperty({ example: 3, description: 'Versión de la ficha que se está editando' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

class SearchListingsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Texto en el título o el SKU' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  text?: string;

  @ApiPropertyOptional({ enum: PUBLICATION_STATUSES })
  @IsOptional()
  @IsIn(PUBLICATION_STATUSES)
  status?: PublicationStatus;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() categoryId?: string;
}

class UpdateListingRequestDto extends VersionedDto {
  @ApiPropertyOptional({ maxLength: LISTING_LIMITS.title })
  @ValidateIf((dto: UpdateListingRequestDto) => dto.title !== undefined)
  @IsString()
  title?: string;

  @ApiPropertyOptional({
    example: 'polo-nino-algodon-pima',
    description: 'Cambiarlo en una ficha ya publicada deja una redirección 301',
  })
  @ValidateIf((dto: UpdateListingRequestDto) => dto.slug !== undefined)
  @IsString()
  slug?: string;

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() subtitle?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Texto o HTML simple saneado por el front' })
  @IsOptional()
  @IsString()
  description?: string | null;

  @ApiPropertyOptional({ nullable: true, format: 'uuid' }) @IsOptional() @IsUUID() brandId?: string | null;

  @ApiPropertyOptional({ type: [String], example: ['verano', 'algodon'] })
  @ValidateIf((dto: UpdateListingRequestDto) => dto.tags !== undefined)
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() seoTitle?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() seoDescription?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 12 }) @IsOptional() @IsInt() warrantyMonths?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() warrantyTerms?: string | null;
}

class SetCategoriesRequestDto extends VersionedDto {
  @ApiProperty({ nullable: true, format: 'uuid', description: 'Categoría principal (migas de pan y URL)' })
  @IsOptional()
  @IsUUID()
  primaryCategoryId!: string | null;

  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray()
  @ArrayMaxSize(LISTING_LIMITS.maxSecondaryCategories + 1)
  @IsUUID('all', { each: true })
  secondaryCategoryIds!: string[];
}

class AddMediaRequestDto extends VersionedDto {
  @ApiProperty({ example: 'Polo rojo de algodón, vista frontal', maxLength: LISTING_LIMITS.altText })
  @IsString()
  altText!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Imagen propia de una variante (p. ej. un color)' })
  @IsOptional()
  @IsUUID()
  variantId?: string;
}

class UpdateMediaRequestDto extends VersionedDto {
  @ApiPropertyOptional()
  @ValidateIf((dto: UpdateMediaRequestDto) => dto.altText !== undefined)
  @IsString()
  altText?: string;

  @ApiPropertyOptional({ nullable: true, format: 'uuid' }) @IsOptional() @IsUUID() variantId?: string | null;
}

class ReorderMediaRequestDto extends VersionedDto {
  @ApiProperty({
    type: [String],
    format: 'uuid',
    description: 'Todas las imágenes; la primera es la principal',
  })
  @IsArray()
  @ArrayMaxSize(LISTING_LIMITS.maxMedia)
  @IsUUID('all', { each: true })
  mediaIds!: string[];
}

class CreateCategoryRequestDto {
  @ApiProperty({ example: 'Polos' }) @IsString() name!: string;
  @ApiPropertyOptional({ example: 'polos', description: 'Por defecto, derivado del nombre' })
  @IsOptional()
  @IsString()
  slug?: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true }) @IsOptional() @IsUUID() parentId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() sortOrder?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() description?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() seoTitle?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() seoDescription?: string | null;
}

class UpdateCategoryRequestDto {
  @ApiPropertyOptional()
  @ValidateIf((dto: UpdateCategoryRequestDto) => dto.name !== undefined)
  @IsString()
  name?: string;
  @ApiPropertyOptional()
  @ValidateIf((dto: UpdateCategoryRequestDto) => dto.sortOrder !== undefined)
  @IsInt()
  sortOrder?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() description?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() seoTitle?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() seoDescription?: string | null;
  @ApiPropertyOptional({ enum: ['published', 'hidden'] })
  @ValidateIf((dto: UpdateCategoryRequestDto) => dto.status !== undefined)
  @IsIn(['published', 'hidden'])
  status?: 'published' | 'hidden';
}

class CreateBrandRequestDto {
  @ApiProperty({ example: 'Pima Perú' }) @IsString() name!: string;
  @ApiPropertyOptional({ example: 'pima-peru' }) @IsOptional() @IsString() slug?: string;
}

// ─── Responses ───────────────────────────────────────────────────────────────

class ListingRefResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ description: 'Versión nueva: enviarla en la siguiente edición' }) version!: number;
}

class MediaRefResponseDto extends ListingRefResponseDto {
  @ApiProperty({ format: 'uuid' }) mediaId!: string;
  @ApiProperty({ example: '/api/v1/files/0193…' }) url!: string;
}

class IdResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
}

class ListingSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ enum: PUBLICATION_STATUSES }) publicationStatus!: string;
  @ApiProperty({ enum: ['active', 'inactive', 'archived'] }) erpStatus!: string;
  @ApiProperty({ nullable: true, type: String }) mainImageUrl!: string | null;
  @ApiProperty() variantCount!: number;
  @ApiProperty() updatedAt!: Date;
  @ApiProperty() version!: number;
}

class ListingPageDto extends PageMetaDto {
  @ApiProperty({ type: [ListingSummaryDto] }) items!: ListingSummaryDto[];
}

/**
 * Ficha de producto en el backoffice (doc 01, doc 17 §3.5). Edición con `ecommerce:catalog.write`;
 * publicar u ocultar con `ecommerce:catalog.publish`.
 */
@ApiTags('backoffice · catálogo')
@StaffAuth()
@Controller('backoffice/catalog')
export class CatalogBackofficeController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get('products')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: ListingPageDto })
  search(
    @Query() { text, status, categoryId, page, pageSize }: SearchListingsQueryDto,
  ): Promise<Page<ListingSummaryView>> {
    return this.queries.execute(
      new SearchListingsQuery({
        page,
        pageSize,
        ...(text === undefined ? {} : { text }),
        ...(status === undefined ? {} : { publicationStatus: status }),
        ...(categoryId === undefined ? {} : { categoryId }),
      }),
    );
  }

  @Get('products/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({
    description: 'Ficha completa con variantes, precios con IGV, imágenes y `missingRequirements`',
  })
  async get(@Param() { id }: ProductParamsDto): Promise<ListingDetail> {
    return unwrapOrThrow(
      await this.queries.execute<GetListingQuery, Result<ListingDetail, DomainError>>(
        new GetListingQuery(id),
      ),
    );
  }

  @Patch('products/:id')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: ListingRefResponseDto })
  async update(
    @Param() { id }: ProductParamsDto,
    @Body() { version, ...patch }: UpdateListingRequestDto,
  ): Promise<ListingRef> {
    return this.run(new UpdateListingCommand(id, version, definedOnly(patch)));
  }

  @Put('products/:id/categories')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: ListingRefResponseDto })
  async setCategories(
    @Param() { id }: ProductParamsDto,
    @Body() body: SetCategoriesRequestDto,
  ): Promise<ListingRef> {
    return this.run(
      new SetListingCategoriesCommand(
        id,
        body.version,
        body.primaryCategoryId ?? null,
        body.secondaryCategoryIds,
      ),
    );
  }

  @Post('products/:id/media')
  @RequirePermissions(WRITE)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 }, defParamCharset: 'utf8' }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'altText', 'version'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'JPEG, PNG, WebP, AVIF o GIF (máx. 10 MB)' },
        altText: { type: 'string' },
        variantId: { type: 'string', format: 'uuid' },
        version: { type: 'integer' },
      },
    },
  })
  @ApiCreatedResponse({ type: MediaRefResponseDto })
  async addMedia(
    @Param() { id }: ProductParamsDto,
    @Body() body: AddMediaRequestDto,
    @UploadedFile(new ParseFilePipeBuilder().build({ fileIsRequired: true })) file: UploadedImage,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<MediaRef> {
    const upload = {
      originalName: file.originalname,
      contentType: file.mimetype,
      content: new Uint8Array(file.buffer),
    };
    return this.run<MediaRef>(
      new AddListingMediaCommand(
        id,
        body.version,
        upload,
        body.altText,
        body.variantId ?? null,
        staff.userId,
      ),
    );
  }

  @Patch('products/:id/media/:mediaId')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: ListingRefResponseDto })
  async updateMedia(
    @Param() { id, mediaId }: MediaParamsDto,
    @Body() { version, ...patch }: UpdateMediaRequestDto,
  ): Promise<ListingRef> {
    return this.run(new UpdateListingMediaCommand(id, version, mediaId, definedOnly(patch)));
  }

  @Put('products/:id/media/order')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: ListingRefResponseDto })
  async reorderMedia(
    @Param() { id }: ProductParamsDto,
    @Body() body: ReorderMediaRequestDto,
  ): Promise<ListingRef> {
    return this.run(new ReorderListingMediaCommand(id, body.version, body.mediaIds));
  }

  @Delete('products/:id/media/:mediaId')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ type: ListingRefResponseDto, description: 'También borra el archivo' })
  async removeMedia(
    @Param() { id, mediaId }: MediaParamsDto,
    @Query() { version }: VersionedDto,
  ): Promise<ListingRef> {
    return this.run(new RemoveListingMediaCommand(id, version, mediaId));
  }

  @Post('products/:id/publish')
  @HttpCode(200)
  @RequirePermissions(PUBLISH)
  @ApiOkResponse({
    type: ListingRefResponseDto,
    description:
      '422 `catalog.publish_requirements` con `missing` si falta algo (SKU vendible, precio, imagen, descripción, categoría)',
  })
  async publish(@Param() { id }: ProductParamsDto, @Body() { version }: VersionedDto): Promise<ListingRef> {
    return this.run(new PublishListingCommand(id, version));
  }

  @Post('products/:id/hide')
  @HttpCode(200)
  @RequirePermissions(PUBLISH)
  @ApiOkResponse({ type: ListingRefResponseDto })
  async hide(@Param() { id }: ProductParamsDto, @Body() { version }: VersionedDto): Promise<ListingRef> {
    return this.run(new HideListingCommand(id, version));
  }

  @Get('categories')
  @RequirePermissions(WRITE)
  @ApiOkResponse({ description: 'Todas las categorías (también ocultas), ordenadas por nivel y orden' })
  categories(): Promise<CategoryView[]> {
    return this.queries.execute(new ListCategoriesQuery(false));
  }

  @Post('categories')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ type: IdResponseDto })
  async createCategory(@Body() body: CreateCategoryRequestDto): Promise<{ id: string }> {
    return this.run(new CreateCategoryCommand(definedOnly({ ...body })));
  }

  @Patch('categories/:id')
  @HttpCode(204)
  @RequirePermissions(WRITE)
  async updateCategory(
    @Param() { id }: CategoryParamsDto,
    @Body() body: UpdateCategoryRequestDto,
  ): Promise<void> {
    await this.run(new UpdateCategoryCommand(id, definedOnly({ ...body })));
  }

  @Get('brands')
  @RequirePermissions(WRITE)
  brands(): Promise<{ id: string; name: string; slug: string }[]> {
    return this.queries.execute(new ListBrandsQuery());
  }

  @Post('brands')
  @RequirePermissions(WRITE)
  @ApiCreatedResponse({ type: IdResponseDto })
  async createBrand(@Body() { name, slug }: CreateBrandRequestDto): Promise<{ id: string }> {
    return this.run(new CreateBrandCommand(name, slug));
  }

  private async run<T>(command: object): Promise<T> {
    return unwrapOrThrow(await this.commands.execute<object, Result<T, DomainError>>(command));
  }
}

/** Quita las claves `undefined` (class-transformer las crea para los campos no enviados). */
function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}
