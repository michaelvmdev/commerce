import { Controller, Get, Header, Param, Query, Res } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiMovedPermanentlyResponse, ApiOkResponse, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { type Response } from 'express';
import { type DomainError, type Result } from '@commerce/kernel';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  type CategoryView,
  GetStoreProductQuery,
  ListCategoriesQuery,
  type Page,
  SearchStoreProductsQuery,
  type StoreProductLookup,
  type StoreProductSummary,
  type StoreProductView,
} from '../../application/queries';
import { SLUG_PATTERN } from '../../domain/product-listing';

/** Respuestas de la tienda: cacheables en el CDN/ISR del front un minuto. */
const STORE_CACHE = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';

class StoreSearchQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: 'polos', description: 'Slug de categoría (incluye subcategorías)' })
  @IsOptional()
  @IsString()
  @MaxLength(140)
  category?: string;
}

class SlugParamsDto {
  @IsString() @MaxLength(220) @Matches(SLUG_PATTERN) slug!: string;
}

/**
 * Catálogo público de la tienda: solo fichas **publicadas**, precios **con IGV incluido**
 * (céntimos de PEN). Búsqueda por texto y filtros por atributo, más adelante.
 */
@ApiTags('tienda · catálogo')
@Public()
@Controller('store')
export class StoreCatalogController {
  constructor(private readonly queries: QueryBus) {}

  @Get('products')
  @Header('Cache-Control', STORE_CACHE)
  @ApiOkResponse({ description: 'Productos publicados, los más recientes primero, con rango de precio' })
  async search(
    @Query() { category, page, pageSize }: StoreSearchQueryDto,
  ): Promise<Page<StoreProductSummary>> {
    return unwrapOrThrow(
      await this.queries.execute<SearchStoreProductsQuery, Result<Page<StoreProductSummary>, DomainError>>(
        new SearchStoreProductsQuery({
          page,
          pageSize,
          ...(category === undefined ? {} : { categorySlug: category }),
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
