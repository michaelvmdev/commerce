import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type Page,
  type PriceHistoryView,
  type ProductReadModel,
  type ProductSearch,
  type ProductView,
} from '../../application/queries';
import { type ProductKind } from '../../domain/product';

/** Precio base vigente: lista por defecto, desde 1 unidad, sin vigencia programada. */
const BASE_PRICE_WHERE = {
  priceList: { isDefault: true },
  minQuantity: 1,
  validFrom: null,
  validTo: null,
} satisfies Prisma.PriceListEntryWhereInput;

const VIEW_INCLUDE = {
  category: { select: { id: true, code: true, name: true } },
  brand: { select: { id: true, name: true } },
  variants: {
    orderBy: { id: 'asc' },
    include: {
      priceEntries: {
        where: BASE_PRICE_WHERE,
        take: 1,
        include: { priceList: { select: { currency: true } } },
      },
    },
  },
} as const satisfies Prisma.ProductInclude;

type ViewRow = Prisma.ProductGetPayload<{ include: typeof VIEW_INCLUDE }>;

@Injectable()
export class PrismaProductReadModel implements ProductReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async search(criteria: ProductSearch): Promise<Page<ProductView>> {
    const where: Prisma.ProductWhereInput = {
      ...(criteria.status ? { status: criteria.status } : {}),
      ...(criteria.categoryId ? { categoryId: criteria.categoryId } : {}),
      ...(criteria.brandId ? { brandId: criteria.brandId } : {}),
      ...(criteria.text
        ? {
            OR: [
              { name: { contains: criteria.text, mode: 'insensitive' } },
              { variants: { some: { sku: { contains: criteria.text, mode: 'insensitive' } } } },
              { variants: { some: { barcode: criteria.text } } },
            ],
          }
        : {}),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        include: VIEW_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (criteria.page - 1) * criteria.pageSize,
        take: criteria.pageSize,
      }),
    ]);
    return { items: rows.map(toView), page: criteria.page, pageSize: criteria.pageSize, total };
  }

  async findById(id: string): Promise<ProductView | null> {
    const row = await this.prisma.product.findUnique({ where: { id }, include: VIEW_INCLUDE });
    return row && toView(row);
  }

  async priceHistory(variantId: string): Promise<PriceHistoryView[] | null> {
    const exists = await this.prisma.variant.count({ where: { id: variantId } });
    if (exists === 0) return null;
    const rows = await this.prisma.priceHistory.findMany({
      where: { variantId, priceList: { isDefault: true } },
      orderBy: { validFrom: 'desc' },
    });
    return rows.map((row) => ({
      priceCents: Number(row.priceCents),
      compareAtPriceCents: row.compareAtPriceCents === null ? null : Number(row.compareAtPriceCents),
      validFrom: row.validFrom,
      validTo: row.validTo,
      reason: row.reason,
      changedByUserId: row.changedByUserId,
    }));
  }

  categories() {
    return this.prisma.productCategory.findMany({
      select: { id: true, code: true, name: true, parentId: true, isActive: true },
      orderBy: { code: 'asc' },
    });
  }

  brands() {
    return this.prisma.brand.findMany({
      select: { id: true, name: true, isActive: true },
      orderBy: { name: 'asc' },
    });
  }
}

function toView(row: ViewRow): ProductView {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as ProductKind,
    description: row.description,
    category: row.category,
    brand: row.brand,
    status: row.status,
    variants: row.variants.map((variant) => {
      const entry = variant.priceEntries[0];
      return {
        id: variant.id,
        sku: variant.sku,
        name: variant.name,
        optionValues: variant.optionValues as Record<string, string>,
        barcode: variant.barcode,
        baseUomCode: variant.baseUomCode,
        taxCategory: variant.taxCategory,
        isSellable: variant.isSellable,
        weightGrams: variant.weightGrams,
        status: variant.status,
        price: entry
          ? {
              priceCents: Number(entry.priceCents),
              compareAtPriceCents:
                entry.compareAtPriceCents === null ? null : Number(entry.compareAtPriceCents),
              minimumPriceCents: entry.minimumPriceCents === null ? null : Number(entry.minimumPriceCents),
              currency: entry.priceList.currency,
            }
          : null,
      };
    }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    version: row.version,
  };
}
