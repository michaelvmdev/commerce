import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type DomainError, type Result } from '@commerce/kernel';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { variantAvailability } from '../../../catalog/domain/store-search';
import {
  DEFAULT_PRICE_LIST,
  isCurrentPrice,
} from '../../../catalog/infrastructure/persistence/catalog-persistence';
import { type WishlistCatalog, type WishlistShareTokens } from '../../application/ports';
import { type WishlistRepository } from '../../domain/repositories';
import { WishlistBook, type WishlistProduct, type WishlistProps } from '../../domain/wishlist';

const WITH_ITEMS = {
  items: { orderBy: [{ addedAt: 'desc' }, { variantId: 'asc' }] },
} as const satisfies Prisma.WishlistInclude;

type WishlistRow = Prisma.WishlistGetPayload<{ include: typeof WITH_ITEMS }>;

const toProps = (row: WishlistRow): WishlistProps => ({
  id: row.id,
  name: row.name,
  isDefault: row.isDefault,
  shareToken: row.shareToken,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  items: row.items.map((item) => ({
    variantId: item.variantId,
    priceAtAddCents: item.priceAtAddCents === null ? null : Number(item.priceAtAddCents),
    addedAt: item.addedAt,
  })),
});

/**
 * Listas de deseos (`wishlists`, `wishlist_items`). Cada cambio bloquea la fila del cliente
 * (`FOR UPDATE`): los límites y la única predeterminada valen aunque lleguen dos pedidos a la vez
 * (además lo garantiza el índice único parcial `wishlists_customer_default_key`).
 */
@Injectable()
export class PrismaWishlistRepository implements WishlistRepository {
  constructor(private readonly prisma: PrismaService) {}

  async load(customerId: string): Promise<WishlistBook | null> {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, status: 'active' },
      select: { id: true },
    });
    if (customer === null) return null;
    return WishlistBook.load(customerId, await this.rows(this.prisma, customerId));
  }

  async mutate<T>(
    customerId: string,
    change: (book: WishlistBook) => Result<T, DomainError>,
  ): Promise<Result<T, DomainError> | null> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM customers WHERE id = ${customerId}::uuid AND status = 'active' FOR UPDATE`;
      if (locked.length === 0) return null;
      const before = await this.rows(tx, customerId);
      const book = WishlistBook.load(customerId, before);
      const result = change(book);
      if (result.ok) await write(tx, customerId, before, book.all);
      return result;
    });
  }

  async findShared(shareToken: string): Promise<WishlistProps | null> {
    const row = await this.prisma.wishlist.findFirst({
      where: { shareToken, isPublic: true, customer: { status: 'active' } },
      include: WITH_ITEMS,
    });
    return row === null ? null : toProps(row);
  }

  private async rows(db: Prisma.TransactionClient, customerId: string): Promise<WishlistProps[]> {
    const rows = await db.wishlist.findMany({
      where: { customerId },
      include: WITH_ITEMS,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toProps);
  }
}

/** Escribe solo lo que cambió: listas nuevas, editadas o borradas y sus productos. */
async function write(
  tx: Prisma.TransactionClient,
  customerId: string,
  before: readonly WishlistProps[],
  after: readonly WishlistProps[],
): Promise<void> {
  const previous = new Map(before.map((list) => [list.id, list]));
  const kept = new Set(after.map((list) => list.id));
  const removed = before.filter((list) => !kept.has(list.id)).map((list) => list.id);
  if (removed.length > 0) await tx.wishlist.deleteMany({ where: { id: { in: removed }, customerId } });

  // Primero se quita la marca de predeterminada que cambió, por el índice único parcial.
  for (const list of after) {
    const old = previous.get(list.id);
    if (old?.isDefault === true && !list.isDefault) {
      await tx.wishlist.update({ where: { id: list.id }, data: { isDefault: false } });
    }
  }

  for (const list of after) {
    const old = previous.get(list.id);
    const data = {
      name: list.name,
      isDefault: list.isDefault,
      isPublic: list.shareToken !== null,
      shareToken: list.shareToken,
      updatedAt: list.updatedAt,
    };
    if (old === undefined) {
      await tx.wishlist.create({ data: { id: list.id, customerId, createdAt: list.createdAt, ...data } });
    } else if (
      old.name !== list.name ||
      old.isDefault !== list.isDefault ||
      old.shareToken !== list.shareToken ||
      old.updatedAt.getTime() !== list.updatedAt.getTime()
    ) {
      await tx.wishlist.update({ where: { id: list.id }, data });
    }

    const oldItems = new Set((old?.items ?? []).map((item) => item.variantId));
    const newItems = new Set(list.items.map((item) => item.variantId));
    const gone = [...oldItems].filter((variantId) => !newItems.has(variantId));
    if (gone.length > 0) {
      await tx.wishlistItem.deleteMany({ where: { wishlistId: list.id, variantId: { in: gone } } });
    }
    const added = list.items.filter((item) => !oldItems.has(item.variantId));
    if (added.length > 0) {
      await tx.wishlistItem.createMany({
        data: added.map((item) => ({
          wishlistId: list.id,
          variantId: item.variantId,
          priceAtAddCents: item.priceAtAddCents === null ? null : BigInt(item.priceAtAddCents),
          addedAt: item.addedAt,
        })),
      });
    }
  }
}

const PRODUCT_INCLUDE = {
  product: {
    include: { media: { where: { variantId: null }, orderBy: { position: 'asc' }, take: 1 } },
  },
  media: { orderBy: { position: 'asc' }, take: 1 },
  prices: { where: { priceListCode: DEFAULT_PRICE_LIST } },
  availability: true,
  optionValues: { include: { optionValue: { include: { option: true } } } },
} as const satisfies Prisma.VariantInclude;

/**
 * Lo que la tienda muestra hoy de cada variante guardada: mismo precio vigente, disponibilidad
 * (`variantAvailability`) y criterio de «se puede comprar» que el catálogo público.
 */
@Injectable()
export class PrismaWishlistCatalog implements WishlistCatalog {
  constructor(private readonly prisma: PrismaService) {}

  async describe(variantIds: readonly string[], now: Date): Promise<Map<string, WishlistProduct>> {
    if (variantIds.length === 0) return new Map();
    const rows = await this.prisma.variant.findMany({
      where: { id: { in: [...variantIds] } },
      include: PRODUCT_INCLUDE,
    });
    return new Map(
      rows.map((row) => {
        const { product } = row;
        const price = row.prices.find((candidate) => isCurrentPrice(candidate, now)) ?? null;
        const published = product.publicationStatus === 'published';
        const sellable =
          published &&
          product.erpStatus === 'active' &&
          product.isSellable &&
          row.erpStatus === 'active' &&
          row.isSellable;
        const availability = variantAvailability(row.availability);
        const media = row.media[0] ?? product.media[0] ?? null;
        const view: WishlistProduct = {
          variantId: row.id,
          productId: product.id,
          slug: product.slug,
          published,
          productTitle: product.title,
          variantTitle: row.title,
          options: [...row.optionValues]
            .sort((a, b) => a.optionValue.option.position - b.optionValue.option.position)
            .map(({ optionValue }) => ({ name: optionValue.option.name, value: optionValue.value })),
          imageUrl: media?.url ?? null,
          imageAlt: media?.altText ?? null,
          priceCents: price === null ? null : Number(price.priceCents),
          compareAtPriceCents:
            price === null || price.compareAtPriceCents === null ? null : Number(price.compareAtPriceCents),
          availability: { status: availability.status, remaining: availability.remaining },
          purchasable: sellable && price !== null && availability.orderable,
        };
        return [row.id, view];
      }),
    );
  }
}

/** 24 bytes aleatorios en base64url (32 caracteres): no se deduce del id de la lista. */
export class CryptoWishlistShareTokens implements WishlistShareTokens {
  issue(): string {
    return randomBytes(24).toString('base64url');
  }
}
