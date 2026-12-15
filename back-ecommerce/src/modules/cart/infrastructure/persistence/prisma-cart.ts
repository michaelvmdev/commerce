import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { limaDate, rateToBasisPoints } from '@commerce/peru';
import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  DEFAULT_PRICE_LIST,
  isCurrentPrice,
} from '../../../catalog/infrastructure/persistence/catalog-persistence';
import { type CartCatalog, type CartTokens, type TaxRates } from '../../application/ports';
import { Cart, type CartProps } from '../../domain/cart';
import { type VariantOffer } from '../../domain/cart-pricing';
import { type CartRepository } from '../../domain/repositories';

const WITH_LINES = {
  lines: { orderBy: [{ addedAt: 'asc' }, { id: 'asc' }] },
  coupons: { orderBy: [{ addedAt: 'asc' }, { id: 'asc' }] },
} as const satisfies Prisma.CartInclude;

type CartRow = Prisma.CartGetPayload<{ include: typeof WITH_LINES }>;

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

@Injectable()
export class PrismaCartRepository implements CartRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findActiveByCustomer(customerId: string): Promise<Cart | null> {
    const row = await this.prisma.cart.findFirst({
      where: { customerId, status: 'active' },
      include: WITH_LINES,
    });
    return row === null ? null : toCart(row);
  }

  async findActiveByTokenHash(tokenHash: string): Promise<Cart | null> {
    const row = await this.prisma.cart.findUnique({ where: { tokenHash }, include: WITH_LINES });
    return row === null || row.status !== 'active' ? null : toCart(row);
  }

  save(cart: Cart): Promise<void> {
    return this.saveAll([cart]);
  }

  async saveAll(carts: readonly Cart[]): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        for (const cart of carts) await write(tx, cart);
      });
    } catch (error) {
      // El cliente ya tiene otro carrito activo (dos pestañas creando a la vez).
      if (isUniqueViolation(error)) throw new ConcurrencyConflictError('Cart', carts[0]?.id ?? '');
      throw error;
    }
  }

  deleteInactiveGuestCarts(before: Date, limit: number): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM carts WHERE id IN (
        SELECT id FROM carts
         WHERE customer_id IS NULL AND status <> 'converted' AND last_activity_at < ${before}
         LIMIT ${limit}
      )`;
  }
}

async function write(tx: Prisma.TransactionClient, cart: Cart): Promise<void> {
  const s = cart.snapshot();
  const data = {
    tokenHash: s.tokenHash,
    customerId: s.customerId,
    status: s.status,
    lastActivityAt: s.lastActivityAt,
    mergedIntoCartId: s.mergedIntoCartId,
    shippingUbigeoCode: s.shipping?.ubigeoCode ?? null,
    shippingMethodId: s.shipping?.methodId ?? null,
  };
  const exists = await tx.cart.findUnique({ where: { id: s.id }, select: { id: true } });
  if (exists === null) {
    await tx.cart.create({ data: { id: s.id, ...data, createdAt: s.createdAt, version: 0 } });
  } else {
    const { count } = await tx.cart.updateMany({
      where: { id: s.id, version: s.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw new ConcurrencyConflictError('Cart', s.id);
    await tx.cartLine.deleteMany({ where: { cartId: s.id } });
    await tx.cartCoupon.deleteMany({ where: { cartId: s.id } });
  }
  if (s.coupons.length > 0) {
    // El estado (aplica o no) se calcula en cada recálculo: aquí solo el código ingresado.
    await tx.cartCoupon.createMany({
      data: s.coupons.map((coupon) => ({ cartId: s.id, code: coupon.code, addedAt: coupon.addedAt })),
    });
  }
  if (s.lines.length > 0) {
    await tx.cartLine.createMany({
      data: s.lines.map((line) => ({
        id: line.id,
        cartId: s.id,
        variantId: line.variantId,
        quantity: line.quantity,
        unitPriceSnapshotCents: BigInt(line.unitPriceSnapshotCents),
        isGift: line.isGift,
        promotionId: line.promotionId,
        source: line.source,
        savedForLater: line.savedForLater,
        addedAt: line.addedAt,
      })),
    });
  }
}

function toCart(row: CartRow): Cart {
  const props: CartProps = {
    id: row.id,
    tokenHash: row.tokenHash,
    customerId: row.customerId,
    status: row.status,
    lastActivityAt: row.lastActivityAt,
    mergedIntoCartId: row.mergedIntoCartId,
    createdAt: row.createdAt,
    version: row.version,
    lines: row.lines.map((line) => ({
      id: line.id,
      variantId: line.variantId,
      quantity: line.quantity,
      unitPriceSnapshotCents: Number(line.unitPriceSnapshotCents),
      savedForLater: line.savedForLater,
      isGift: line.isGift,
      promotionId: line.promotionId,
      source: line.source,
      addedAt: line.addedAt,
    })),
    coupons: row.coupons.map((coupon) => ({ code: coupon.code, addedAt: coupon.addedAt })),
    shipping:
      row.shippingUbigeoCode === null
        ? null
        : { ubigeoCode: row.shippingUbigeoCode, methodId: row.shippingMethodId },
  };
  return Cart.restore(props);
}

const OFFER_INCLUDE = {
  product: { include: { media: { where: { variantId: null }, orderBy: { position: 'asc' }, take: 1 } } },
  media: { orderBy: { position: 'asc' }, take: 1 },
  prices: { where: { priceListCode: DEFAULT_PRICE_LIST } },
  availability: true,
  optionValues: { include: { optionValue: { include: { option: true } } } },
} as const satisfies Prisma.VariantInclude;

/**
 * Oferta de la tienda por variante (lectura directa de la proyección del catálogo). Se vende si
 * la ficha está publicada, el producto y la variante están activos y vendibles en el ERP y hay
 * precio vigente en la lista de la tienda — el mismo criterio que `purchasable` del catálogo.
 */
@Injectable()
export class PrismaCartCatalog implements CartCatalog {
  constructor(private readonly prisma: PrismaService) {}

  async offers(variantIds: readonly string[], now: Date): Promise<Map<string, VariantOffer>> {
    if (variantIds.length === 0) return new Map();
    const rows = await this.prisma.variant.findMany({
      where: { id: { in: [...variantIds] } },
      include: OFFER_INCLUDE,
    });
    return new Map(
      rows.map((row) => {
        const price = row.prices.find((candidate) => isCurrentPrice(candidate, now)) ?? null;
        const { product } = row;
        const offer: VariantOffer = {
          variantId: row.id,
          productId: product.id,
          sku: row.sku,
          productTitle: product.title,
          variantTitle: row.title,
          slug: product.slug,
          imageUrl: row.media[0]?.url ?? product.media[0]?.url ?? null,
          options: [...row.optionValues]
            .sort((a, b) => a.optionValue.option.position - b.optionValue.option.position)
            .map(({ optionValue }) => ({ name: optionValue.option.name, value: optionValue.value })),
          sellable:
            product.publicationStatus === 'published' &&
            product.erpStatus === 'active' &&
            product.isSellable &&
            row.erpStatus === 'active' &&
            row.isSellable,
          priceCents: price === null ? null : Number(price.priceCents),
          compareAtPriceCents:
            price === null || price.compareAtPriceCents === null ? null : Number(price.compareAtPriceCents),
          taxCategory: price?.taxCategory ?? 'gravado',
          rules: { min: row.minPerOrder, max: row.maxPerOrder, step: row.quantityStep },
          availableQuantity: row.availability?.availableQuantity ?? null,
          allowBackorder: row.availability?.allowBackorder ?? false,
          weightGrams: row.weightGrams,
        };
        return [row.id, offer];
      }),
    );
  }
}

/**
 * IGV vigente desde `synced_parameters` (`igv_rate`, lo envía el ERP con `SettingsChanged`;
 * la semilla deja el 18 % desde 2011). La vigencia es por fecha de Lima.
 */
@Injectable()
export class PrismaTaxRates implements TaxRates {
  constructor(private readonly prisma: PrismaService) {}

  async igvBasisPoints(at: Date): Promise<number> {
    const day = new Date(`${limaDate(at)}T00:00:00Z`);
    const row = await this.prisma.syncedParameter.findFirst({
      where: { key: 'igv_rate', validFrom: { lte: day }, OR: [{ validTo: null }, { validTo: { gt: day } }] },
      orderBy: { validFrom: 'desc' },
    });
    if (row === null) throw new Error('Falta el parámetro igv_rate vigente en synced_parameters');
    return rateToBasisPoints(String(row.value));
  }
}

/** Token del invitado: 32 bytes aleatorios en base64url; en la BD solo su SHA-256. */
export class CryptoCartTokens implements CartTokens {
  issue(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: this.hash(token) };
  }

  hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
