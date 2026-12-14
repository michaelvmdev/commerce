import { Inject, Injectable } from '@nestjs/common';
import { type Clock, ConcurrencyConflictError } from '@commerce/kernel';
import { CLOCK } from '../../../../shared/application/tokens';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { ProductListing } from '../../domain/product-listing';
import { type ProductListingRepository, type TaxonomyRepository } from '../../domain/repositories';
import { type BrandProps, type CategoryProps } from '../../domain/taxonomy';
import { DEFAULT_PRICE_LIST, isCurrentPrice, PRODUCT_REDIRECT } from './catalog-persistence';

/** Adaptador Prisma de la ficha: `products` + `product_categories` + `product_media` + `slug_redirects`. */
@Injectable()
export class PrismaProductListingRepository implements ProductListingRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async findById(id: string): Promise<ProductListing | null> {
    const row = await this.prisma.product.findUnique({
      where: { id },
      include: {
        categories: { orderBy: { sortOrder: 'asc' } },
        media: { orderBy: { position: 'asc' } },
        variants: {
          orderBy: { position: 'asc' },
          include: { prices: { where: { priceListCode: DEFAULT_PRICE_LIST } } },
        },
      },
    });
    if (row === null) return null;
    const now = this.clock.now();
    return ProductListing.restore({
      id: row.id,
      title: row.title,
      slug: row.slug,
      subtitle: row.subtitle,
      description: row.description,
      brandId: row.brandId,
      primaryCategoryId: row.primaryCategoryId,
      secondaryCategoryIds: row.categories.map((category) => category.categoryId),
      tags: row.tags,
      seoTitle: row.seoTitle,
      seoDescription: row.seoDescription,
      warrantyMonths: row.warrantyMonths,
      warrantyTerms: row.warrantyTerms,
      publicationStatus: row.publicationStatus,
      publishedAt: row.publishedAt,
      erpStatus: row.erpStatus,
      isSellable: row.isSellable,
      variants: row.variants.map((variant) => ({
        id: variant.id,
        erpStatus: variant.erpStatus,
        isSellable: variant.isSellable,
        hasPrice: variant.prices.some((price) => isCurrentPrice(price, now)),
      })),
      media: row.media.map((media) => ({
        id: media.id,
        fileId: media.fileId,
        url: media.url,
        altText: media.altText,
        variantId: media.variantId,
        position: media.position,
      })),
      version: row.version,
    });
  }

  async slugTaken(slug: string, exceptProductId: string): Promise<boolean> {
    const found = await this.prisma.product.findFirst({
      where: { slug, id: { not: exceptProductId } },
      select: { id: true },
    });
    return found !== null;
  }

  async save(listing: ProductListing): Promise<void> {
    const s = listing.snapshot();
    await this.prisma.$transaction(async (tx) => {
      // Concurrencia optimista: solo si nadie (personal o ERP) cambió la ficha desde que se leyó.
      // No toca erpStatus / isSellable: son del ERP.
      const updated = await tx.product.updateMany({
        where: { id: s.id, version: s.version },
        data: {
          title: s.title,
          slug: s.slug,
          subtitle: s.subtitle,
          description: s.description,
          brandId: s.brandId,
          primaryCategoryId: s.primaryCategoryId,
          tags: [...s.tags],
          seoTitle: s.seoTitle,
          seoDescription: s.seoDescription,
          warrantyMonths: s.warrantyMonths,
          warrantyTerms: s.warrantyTerms,
          publicationStatus: s.publicationStatus,
          publishedAt: s.publishedAt,
          version: { increment: 1 },
        },
      });
      if (updated.count === 0) throw new ConcurrencyConflictError('Product', s.id);

      await tx.productCategory.deleteMany({ where: { productId: s.id } });
      if (s.secondaryCategoryIds.length > 0) {
        await tx.productCategory.createMany({
          data: s.secondaryCategoryIds.map((categoryId, sortOrder) => ({
            productId: s.id,
            categoryId,
            sortOrder,
          })),
        });
      }

      await tx.productMedia.deleteMany({
        where: { productId: s.id, id: { notIn: s.media.map((media) => media.id) } },
      });
      for (const media of s.media) {
        const data = { altText: media.altText, variantId: media.variantId, position: media.position };
        await tx.productMedia.upsert({
          where: { id: media.id },
          create: { id: media.id, productId: s.id, fileId: media.fileId, url: media.url, ...data },
          update: data,
        });
      }

      // El slug vigente nunca es una redirección (por si la ficha vuelve a un slug anterior).
      await tx.slugRedirect.deleteMany({ where: { entityType: PRODUCT_REDIRECT, fromSlug: s.slug } });
      for (const fromSlug of listing.slugRedirects) {
        await tx.slugRedirect.upsert({
          where: { entityType_fromSlug: { entityType: PRODUCT_REDIRECT, fromSlug } },
          create: { entityType: PRODUCT_REDIRECT, fromSlug, toEntityId: s.id },
          update: { toEntityId: s.id },
        });
      }
    });
  }
}

/** Adaptador Prisma de categorías (`categories`) y marcas (`brands`). */
@Injectable()
export class PrismaTaxonomyRepository implements TaxonomyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findCategory(id: string): Promise<CategoryProps | null> {
    const row = await this.prisma.category.findUnique({ where: { id } });
    if (row === null) return null;
    return {
      id: row.id,
      parentId: row.parentId,
      name: row.name,
      slug: row.slug,
      path: row.path,
      depth: row.depth,
      sortOrder: row.sortOrder,
      description: row.description,
      seoTitle: row.seoTitle,
      seoDescription: row.seoDescription,
      // `draft`/`archived` no se usan en categorías: cuentan como ocultas.
      status: row.status === 'published' ? 'published' : 'hidden',
    };
  }

  async missingCategories(ids: readonly string[]): Promise<string[]> {
    const found = await this.prisma.category.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true },
    });
    const existing = new Set(found.map((row) => row.id));
    return ids.filter((id) => !existing.has(id));
  }

  async categorySlugTaken(slug: string): Promise<boolean> {
    return (await this.prisma.category.count({ where: { slug } })) > 0;
  }

  async createCategory(category: CategoryProps): Promise<void> {
    await this.prisma.category.create({ data: category });
  }

  async updateCategory(category: CategoryProps): Promise<void> {
    const { id, name, sortOrder, description, seoTitle, seoDescription, status } = category;
    await this.prisma.category.update({
      where: { id },
      data: { name, sortOrder, description, seoTitle, seoDescription, status },
    });
  }

  async brandExists(id: string): Promise<boolean> {
    return (await this.prisma.brand.count({ where: { id } })) > 0;
  }

  async brandSlugTaken(slug: string): Promise<boolean> {
    return (await this.prisma.brand.count({ where: { slug } })) > 0;
  }

  async createBrand(brand: BrandProps): Promise<void> {
    await this.prisma.brand.create({ data: brand });
  }
}
