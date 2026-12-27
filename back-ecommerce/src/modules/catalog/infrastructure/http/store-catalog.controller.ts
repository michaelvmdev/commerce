import { Controller, Get, Header, Param, Query, Res } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import {
  ApiMovedPermanentlyResponse,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { type Response } from 'express';
import { type DomainError, type Result } from '@commerce/kernel';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  type CategoryView,
  GetStoreProductQuery,
  ListCategoriesQuery,
  SearchStoreProductsQuery,
  type StoreProductLookup,
  type StoreProductView,
  type StoreSearchResult,
} from '../../application/queries';
import { SLUG_PATTERN } from '../../domain/product-listing';
import { MAX_SEARCH_TEXT, STORE_SORTS, type StoreSort } from '../../domain/store-search';

/** Respuestas de la tienda: cacheables en el CDN/ISR del front un minuto. */
const STORE_CACHE = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';

/** Céntimos con IGV: hasta S/ 10 millones. */
const MAX_PRICE_FILTER = 1_000_000_000;

const toBoolean = ({ value }: { value: unknown }) => value === true || value === 'true';

class StoreSearchQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    example: 'polo algodon',
    description:
      'Texto: título, subtítulo, etiquetas, descripción y marca, sin tildes y por prefijo ("cami" encuentra "camiseta"); tolera errores de tipeo en el título; un SKU exacto también encuentra su ficha',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH_TEXT)
  q?: string;

  @ApiPropertyOptional({ example: 'polos', description: 'Slug de categoría (incluye subcategorías)' })
  @IsOptional()
  @IsString()
  @MaxLength(140)
  category?: string;

  @ApiPropertyOptional({
    example: 'acme,nova',
    description: 'Slugs de marca separados por coma (cualquiera)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((slug) => slug.trim())
          .filter((slug) => slug.length > 0)
      : value,
  )
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Matches(SLUG_PATTERN, { each: true })
  @MaxLength(140, { each: true })
  brand?: string[];

  @ApiPropertyOptional({
    example: 2000,
    description: 'Precio mínimo en céntimos con IGV (sobre el más bajo de la ficha)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_PRICE_FILTER)
  minPrice?: number;

  @ApiPropertyOptional({ example: 9990, description: 'Precio máximo en céntimos con IGV' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_PRICE_FILTER)
  maxPrice?: number;

  @ApiPropertyOptional({ description: 'Solo lo que se puede pedir hoy' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  inStock?: boolean;

  @ApiPropertyOptional({ description: 'Solo con precio tachado (rebaja)' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  onSale?: boolean;

  @ApiPropertyOptional({
    enum: STORE_SORTS,
    description:
      'Por defecto `relevance` con texto y `newest` sin él; `rating` por promedio bayesiano de las reseñas. Los agotados siempre van al final',
  })
  @IsOptional()
  @IsIn(STORE_SORTS)
  sort?: StoreSort;
}

class SlugParamsDto {
  @ApiProperty({ example: 'polo-basico' }) @IsString() @MaxLength(220) @Matches(SLUG_PATTERN) slug!: string;
}

/**
 * Catálogo público de la tienda: solo fichas **publicadas**, precios **con IGV incluido**
 * (céntimos de PEN), con su disponibilidad. Filtros por atributo, más adelante.
 */
@ApiTags('tienda · catálogo')
@Public()
@Controller('store')
export class StoreCatalogController {
  constructor(private readonly queries: QueryBus) {}

  @Get('products')
  @Header('Cache-Control', STORE_CACHE)
  @ApiOkResponse({
    description:
      'Fichas publicadas con rango de precio y disponibilidad, más las facetas (`facets`: marcas, rango de precio, con stock y en oferta; cada una sin su propio filtro). 404 `catalog.category_not_found`, 422 `catalog.invalid_price_range`',
  })
  async search(@Query() query: StoreSearchQueryDto): Promise<StoreSearchResult> {
    return unwrapOrThrow(
      await this.queries.execute<SearchStoreProductsQuery, Result<StoreSearchResult, DomainError>>(
        new SearchStoreProductsQuery({
          page: query.page,
          pageSize: query.pageSize,
          ...(query.q === undefined ? {} : { text: query.q }),
          ...(query.category === undefined ? {} : { categorySlug: query.category }),
          ...(query.brand === undefined ? {} : { brandSlugs: query.brand }),
          ...(query.minPrice === undefined ? {} : { minPriceCents: query.minPrice }),
          ...(query.maxPrice === undefined ? {} : { maxPriceCents: query.maxPrice }),
          ...(query.inStock === undefined ? {} : { inStock: query.inStock }),
          ...(query.onSale === undefined ? {} : { onSale: query.onSale }),
          ...(query.sort === undefined ? {} : { sort: query.sort }),
        }),
      ),
    );
  }

  @Get('products/:slug')
  @ApiOkResponse({ description: 'Ficha publicada con variantes, opciones, imágenes, migas de pan y SEO' })
  @ApiMovedPermanentlyResponse({ description: 'El slug cambió: `Location` apunta al actual' })
  async get(
    @Param() { slug }: SlugParamsDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StoreProductView | { slug: string }> {
    const found = unwrapOrThrow(
      await this.queries.execute<GetStoreProductQuery, Result<StoreProductLookup, DomainError>>(
        new GetStoreProductQuery(slug),
      ),
    );
    res.setHeader('Cache-Control', STORE_CACHE);
    if (found.kind === 'moved') {
      res.status(301).setHeader('Location', `/api/v1/store/products/${found.slug}`);
      return { slug: found.slug };
    }
    return found.product;
  }

  @Get('categories')
  @Header('Cache-Control', STORE_CACHE)
  @ApiOkResponse({ description: 'Árbol de navegación (publicadas, sin ancestros ocultos), plano por nivel' })
  categories(): Promise<CategoryView[]> {
    return this.queries.execute(new ListCategoriesQuery(true));
  }
}
