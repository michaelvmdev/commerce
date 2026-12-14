import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { Prisma } from '../../../../generated/prisma/client';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type Brand, type ProductCategory } from '../../domain/catalog-references';
import { IGV_AFFECTATION_CODE, Product, type ProductKind, type VariantData } from '../../domain/product';
import {
  type CatalogReferenceRepository,
  type OutboxMessage,
  type ProductRepository,
  type VariantPriceRepository,
} from '../../domain/repositories';
import { VariantPrice } from '../../domain/variant-price';

const PRODUCT_INCLUDE = { variants: { orderBy: { id: 'asc' } } } as const;
type ProductRow = Prisma.ProductGetPayload<{ include: typeof PRODUCT_INCLUDE }>;

/** products + variants ↔ Product, con concurrencia optimista por `products.version`. */
@Injectable()
export class PrismaProductRepository implements ProductRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Product | null> {
    const row = await this.prisma.product.findUnique({ where: { id }, include: PRODUCT_INCLUDE });
    return row && toProduct(row);
  }

  async findExistingSkus(skus: readonly string[]): Promise<string[]> {
    if (skus.length === 0) return [];
    const rows = await this.prisma.variant.findMany({
      where: { sku: { in: [...skus] } },
      select: { sku: true },
    });
    return rows.map((row) => row.sku);
  }

  async save(product: Product, outbox: readonly OutboxMessage[]): Promise<void> {
    const s = product.snapshot();
    const data = {
      name: s.name,
      kind: s.kind,
      description: s.description,
      categoryId: s.categoryId,
      brandId: s.brandId,
      status: s.status,
      updatedAt: s.updatedAt,
    };
    try {
      await this.prisma.$transaction(async (tx) => {
        if (product.isNew) {
          await tx.product.create({ data: { id: product.id, ...data, createdAt: s.createdAt, version: 0 } });
        } else {
          const updated = await tx.product.updateMany({
            where: { id: product.id, version: s.version },
            data: { ...data, version: { increment: 1 } },
          });
          if (updated.count === 0) throw new ConcurrencyConflictError('Product', product.id);
        }
        for (const variant of s.variants) {
          const fields = variantFields(variant);
          // El SKU y la versión de la variante (la usan los cambios de precio) no se tocan al editar.
          await tx.variant.upsert({
            where: { id: variant.id },
            create: {
              id: variant.id,
              productId: product.id,
              sku: variant.sku,
              baseUomCode: variant.baseUomCode,
              ...fields,
            },
            update: fields,
          });
        }
        await writeOutbox(tx, outbox);
      });
    } catch (error) {
      // Dos altas simultáneas con el mismo SKU o id: la BD lo impide; se informa como conflicto.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConcurrencyConflictError('Product', product.id);
      }
      throw error;
    }
  }
}

function variantFields(variant: VariantData) {
  return {
    name: variant.name,
    optionValues: { ...variant.optionValues },
    barcode: variant.barcode,
    taxCategory: variant.taxCategory,
    igvAffectationCode: IGV_AFFECTATION_CODE[variant.taxCategory],
    isSellable: variant.isSellable,
    weightGrams: variant.weightGrams,
    status: variant.status,
  };
}

function toProduct(row: ProductRow): Product {
  return Product.restore(row.id, {
    name: row.name,
    kind: row.kind as ProductKind,
    description: row.description,
    categoryId: row.categoryId,
    brandId: row.brandId,
    status: row.status,
    variants: row.variants.map((variant) => ({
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
    })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    version: row.version,
  });
}

/** Precio en la lista por defecto (sin escalas ni vigencia) + `price_history`. */
@Injectable()
export class PrismaVariantPriceRepository implements VariantPriceRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findForVariant(variantId: string, historySince: Date): Promise<VariantPrice | null> {
    const variant = await this.prisma.variant.findUnique({
      where: { id: variantId },
      select: { id: true, status: true, taxCategory: true, version: true },
    });
    if (!variant) return null;
    const priceList = await this.defaultPriceList();
    const [entry, history] = await Promise.all([
      this.prisma.priceListEntry.findFirst({ where: baseEntryWhere(priceList.id, variantId) }),
      this.prisma.priceHistory.findMany({
        where: {
          variantId,
          priceListId: priceList.id,
          OR: [{ validTo: null }, { validTo: { gte: historySince } }],
        },
        orderBy: { validFrom: 'asc' },
      }),
    ]);
    return VariantPrice.restore({
      variantId,
      variantStatus: variant.status,
      taxCategory: variant.taxCategory,
      priceListId: priceList.id,
      priceListCode: priceList.code,
      currency: priceList.currency === 'USD' ? 'USD' : 'PEN',
      priceCents: entry ? Number(entry.priceCents) : null,
      compareAtPriceCents: toCents(entry?.compareAtPriceCents),
      minimumPriceCents: toCents(entry?.minimumPriceCents),
      recentHistory: history.map((period) => ({
        priceCents: Number(period.priceCents),
        compareAtPriceCents: toCents(period.compareAtPriceCents),
        validFrom: period.validFrom,
        validTo: period.validTo,
      })),
      variantVersion: variant.version,
    });
  }

  async save(price: VariantPrice, outbox: readonly OutboxMessage[]): Promise<void> {
    const change = price.pendingChange;
    if (change === null) return;
    const { priceListId, variantVersion } = price.snapshot();
    const amounts = {
      priceCents: BigInt(change.priceCents),
      compareAtPriceCents: change.compareAtPriceCents === null ? null : BigInt(change.compareAtPriceCents),
    };
    await this.prisma.$transaction(async (tx) => {
      const bumped = await tx.variant.updateMany({
        where: { id: price.variantId, version: variantVersion },
        data: { version: { increment: 1 }, updatedAt: change.at },
      });
      if (bumped.count === 0) throw new ConcurrencyConflictError('Variant', price.variantId);

      const entryData = {
        ...amounts,
        minimumPriceCents: change.minimumPriceCents === null ? null : BigInt(change.minimumPriceCents),
        updatedAt: change.at,
      };
      const entry = await tx.priceListEntry.findFirst({
        where: baseEntryWhere(priceListId, price.variantId),
        select: { id: true },
      });
      if (entry) {
        await tx.priceListEntry.update({ where: { id: entry.id }, data: entryData });
      } else {
        await tx.priceListEntry.create({
          data: { priceListId, variantId: price.variantId, minQuantity: 1, ...entryData },
        });
      }

      await tx.priceHistory.updateMany({
        where: { variantId: price.variantId, priceListId, validTo: null },
        data: { validTo: change.at },
      });
      await tx.priceHistory.create({
        data: {
          variantId: price.variantId,
          priceListId,
          ...amounts,
          validFrom: change.at,
          reason: change.reason,
          changedByUserId: change.changedBy,
        },
      });
      await writeOutbox(tx, outbox);
    });
  }

  private async defaultPriceList() {
    const priceList = await this.prisma.priceList.findFirst({
      where: { isDefault: true },
      select: { id: true, code: true, currency: true },
    });
    // La semilla 01_reference crea la lista DEFAULT; sin ella el ERP está mal instalado.
    if (!priceList)
      throw new Error('No existe la lista de precios por defecto (falta la semilla de referencia)');
    return priceList;
  }
}

/** Precio base: escala desde 1 unidad y sin vigencia (las listas programadas llegan después). */
function baseEntryWhere(priceListId: string, variantId: string) {
  return { priceListId, variantId, minQuantity: 1, validFrom: null, validTo: null };
}

function toCents(value: bigint | null | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

@Injectable()
export class PrismaCatalogReferenceRepository implements CatalogReferenceRepository {
  constructor(private readonly prisma: PrismaService) {}

  async categoryExists(id: string): Promise<boolean> {
    return (await this.prisma.productCategory.count({ where: { id } })) > 0;
  }

  async categoryCodeTaken(code: string): Promise<boolean> {
    return (await this.prisma.productCategory.count({ where: { code } })) > 0;
  }

  async createCategory(category: ProductCategory): Promise<void> {
    await this.prisma.productCategory.create({ data: { ...category } });
  }

  async brandExists(id: string): Promise<boolean> {
    return (await this.prisma.brand.count({ where: { id } })) > 0;
  }

  async brandNameTaken(name: string): Promise<boolean> {
    return (await this.prisma.brand.count({ where: { name: { equals: name, mode: 'insensitive' } } })) > 0;
  }

  async createBrand(brand: Brand): Promise<void> {
    await this.prisma.brand.create({ data: { ...brand } });
  }
}
