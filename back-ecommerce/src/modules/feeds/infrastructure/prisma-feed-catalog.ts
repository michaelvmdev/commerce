import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../shared/infrastructure/prisma/prisma.service';
import { type AvailabilityStatus } from '../../catalog/domain/store-search';
import {
  DEFAULT_PRICE_LIST,
  isCurrentPrice,
} from '../../catalog/infrastructure/persistence/catalog-persistence';
import { type FeedCatalog } from '../application/feed-queries';
import { type FeedProduct } from '../domain/feed';

const BATCH = 500;

/** Fichas publicadas (producto activo en el ERP) por lotes, con variantes activas, precio e imágenes. */
@Injectable()
export class PrismaFeedCatalog implements FeedCatalog {
  constructor(private readonly prisma: PrismaService) {}

  async publishedProducts(now: Date): Promise<FeedProduct[]> {
    const categories = await this.prisma.category.findMany({
      select: { id: true, name: true, parentId: true },
    });
    const byId = new Map(categories.map((category) => [category.id, category]));
    const pathOf = (id: string | null): string[] => {
      const names: string[] = [];
      const seen = new Set<string>();
      for (let current = id === null ? undefined : byId.get(id); current !== undefined;) {
        if (seen.has(current.id)) break;
        seen.add(current.id);
        names.unshift(current.name);
        current = current.parentId === null ? undefined : byId.get(current.parentId);
      }
      return names;
    };

    const products: FeedProduct[] = [];
    let cursor: string | undefined;
    for (;;) {
      const rows = await this.prisma.product.findMany({
        where: { publicationStatus: 'published', erpStatus: 'active' },
        orderBy: { id: 'asc' },
        take: BATCH,
        ...(cursor === undefined ? {} : { skip: 1, cursor: { id: cursor } }),
        include: {
          brand: { select: { name: true } },
          media: {
            where: { mediaType: 'image' },
            orderBy: { position: 'asc' },
            select: { url: true, variantId: true },
          },
          variants: {
            where: { erpStatus: 'active' },
            orderBy: { position: 'asc' },
            include: {
              prices: { where: { priceListCode: DEFAULT_PRICE_LIST } },
              availability: true,
              optionValues: { include: { optionValue: { include: { option: true } } } },
            },
          },
        },
      });
      for (const row of rows) {
        products.push({
          id: row.id,
          title: row.title,
          subtitle: row.subtitle,
          description: row.description,
          slug: row.slug,
          brand: row.brand?.name ?? null,
          categoryPath: pathOf(row.primaryCategoryId),
          images: row.media.map((media) => ({ url: media.url, variantId: media.variantId })),
          variants: row.variants.map((variant) => {
            const price =
              variant.prices
                .filter((candidate) => isCurrentPrice(candidate, now))
                .sort((a, b) => (b.validFrom?.getTime() ?? 0) - (a.validFrom?.getTime() ?? 0))[0] ?? null;
            return {
              id: variant.id,
              sku: variant.sku,
              barcode: variant.barcode,
              title: variant.title,
              options: [...variant.optionValues]
                .sort((a, b) => a.optionValue.option.position - b.optionValue.option.position)
                .map((link) => ({ name: link.optionValue.option.name, value: link.optionValue.value })),
              priceCents: price === null ? null : Number(price.priceCents),
              compareAtPriceCents:
                price?.compareAtPriceCents === null || price === null
                  ? null
                  : Number(price.compareAtPriceCents),
              sellable: row.isSellable && variant.isSellable,
              stock:
                variant.availability === null
                  ? null
                  : {
                      availableQuantity: variant.availability.availableQuantity,
                      status: variant.availability.status as AvailabilityStatus,
                      allowBackorder: variant.availability.allowBackorder,
                    },
            };
          }),
        });
      }
      if (rows.length < BATCH) break;
      cursor = rows[rows.length - 1]!.id;
    }
    return products;
  }

  async storeName(): Promise<string | null> {
    const row = await this.prisma.storeSetting.findUnique({ where: { key: 'store_profile' } });
    const value = row?.value as { name?: unknown } | null | undefined;
    return typeof value?.name === 'string' && value.name.trim() !== '' ? value.name.trim() : null;
  }
}
