import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type ErpEventOutcome } from '../../../../shared/application/erp-events';
import {
  type CatalogProjection,
  type ErpPriceSnapshot,
  type ErpStockSnapshot,
  type ProcessedEventRef,
} from '../../application/sync-catalog-from-erp';
import {
  disambiguatedSlug,
  type ErpProductSnapshot,
  isNewerPrice,
  planProductSync,
  type PublicationStatus,
  slugify,
} from '../../domain/erp-catalog-sync';

const CONSUMER = 'catalog';
/** Un producto con 100 variantes hace varios cientos de consultas: margen holgado. */
const TRANSACTION_TIMEOUT_MS = 30_000;

type Tx = Prisma.TransactionClient;

/**
 * Proyección del maestro del ERP en el catálogo. Cada evento se aplica en UNA transacción
 * junto con su registro en `processed_events` (idempotencia), con la fila del producto o
 * del precio bloqueada (`FOR UPDATE`) para que dos entregas concurrentes no se pisen.
 */
@Injectable()
export class PrismaCatalogProjection implements CatalogProjection {
  constructor(private readonly prisma: PrismaService) {}

  applyProduct(event: ProcessedEventRef, snapshot: ErpProductSnapshot): Promise<ErpEventOutcome> {
    return this.prisma.$transaction(
      async (tx) => {
        if (!(await this.markProcessed(tx, event))) return 'duplicate';

        const [current] = await tx.$queryRaw<
          { source_version: bigint; publication_status: PublicationStatus }[]
        >`
          SELECT source_version, publication_status FROM products WHERE id = ${snapshot.productId}::uuid FOR UPDATE`;
        const plan = planProductSync(
          current === undefined
            ? null
            : {
                sourceVersion: Number(current.source_version),
                publicationStatus: current.publication_status,
              },
          snapshot,
        );
        if (plan.kind === 'stale') return 'stale';

        if (plan.kind === 'create') {
          await tx.product.create({
            data: {
              id: snapshot.productId,
              // El título comercial nace del nombre del ERP; luego lo edita merchandising.
              title: snapshot.name.slice(0, 200),
              slug: await this.availableSlug(tx, snapshot),
              kind: snapshot.kind,
              erpStatus: snapshot.status,
              isSellable: plan.isSellable,
              publicationStatus: plan.publicationStatus,
              sourceVersion: BigInt(snapshot.version),
            },
          });
        } else {
          await tx.product.update({
            where: { id: snapshot.productId },
            data: {
              erpStatus: snapshot.status,
              isSellable: plan.isSellable,
              publicationStatus: plan.publicationStatus,
              sourceVersion: BigInt(snapshot.version),
              version: { increment: 1 },
            },
          });
        }

        const optionIds = new Map<string, string>();
        for (const [position, name] of plan.optionNames.entries()) {
          const option = await tx.productOption.upsert({
            where: { productId_name: { productId: snapshot.productId, name } },
            create: { productId: snapshot.productId, name, position },
            update: { position },
            select: { id: true },
          });
          optionIds.set(name, option.id);
        }

        for (const [position, variant] of snapshot.variants.entries()) {
          const data = {
            title: variant.name.slice(0, 200),
            position,
            weightGrams: variant.weightGrams,
            isSellable: variant.isSellable,
            erpStatus: variant.status,
          };
          await tx.variant.upsert({
            where: { id: variant.variantId },
            // El SKU es inmutable en el ERP: solo se escribe al crear.
            create: { id: variant.variantId, productId: snapshot.productId, sku: variant.sku, ...data },
            update: data,
          });
          await tx.variantOptionValue.deleteMany({ where: { variantId: variant.variantId } });
          for (const [name, value] of Object.entries(variant.optionValues)) {
            const optionId = optionIds.get(name)!;
            const optionValue = await tx.productOptionValue.upsert({
              where: { optionId_value: { optionId, value } },
              create: { optionId, value },
              update: {},
              select: { id: true },
            });
            await tx.variantOptionValue.create({
              data: { variantId: variant.variantId, optionValueId: optionValue.id },
            });
          }
        }
        return 'applied';
      },
      { timeout: TRANSACTION_TIMEOUT_MS },
    );
  }

  applyPrice(
    event: ProcessedEventRef,
    price: ErpPriceSnapshot,
  ): Promise<ErpEventOutcome | 'variant_missing'> {
    return this.prisma.$transaction(async (tx) => {
      const variant = await tx.variant.findUnique({ where: { id: price.variantId }, select: { id: true } });
      // Sin registrar el evento: el ERP lo reintentará cuando llegue el producto.
      if (variant === null) return 'variant_missing';
      if (!(await this.markProcessed(tx, event))) return 'duplicate';

      const [current] = await tx.$queryRaw<{ source_version: bigint }[]>`
        SELECT source_version FROM variant_prices
         WHERE variant_id = ${price.variantId}::uuid AND price_list_code = ${price.priceListCode}
           FOR UPDATE`;
      if (!isNewerPrice(current === undefined ? null : Number(current.source_version), price.version)) {
        return 'stale';
      }
      const data = {
        currency: price.currency,
        priceCents: BigInt(price.priceCents),
        compareAtPriceCents: price.compareAtPriceCents === null ? null : BigInt(price.compareAtPriceCents),
        minimumPriceCents: price.minimumPriceCents === null ? null : BigInt(price.minimumPriceCents),
        taxCategory: price.taxCategory,
        validFrom: price.validFrom === null ? null : new Date(price.validFrom),
        validTo: price.validTo === null ? null : new Date(price.validTo),
        sourceVersion: BigInt(price.version),
      };
      await tx.variantPrice.upsert({
        where: {
          variantId_priceListCode: { variantId: price.variantId, priceListCode: price.priceListCode },
        },
        create: { variantId: price.variantId, priceListCode: price.priceListCode, ...data },
        update: data,
      });
      return 'applied';
    });
  }

  applyStock(
    event: ProcessedEventRef,
    items: readonly ErpStockSnapshot[],
  ): Promise<ErpEventOutcome | { readonly missing: readonly string[] }> {
    return this.prisma.$transaction(
      async (tx) => {
        const ids = [...new Set(items.map((item) => item.variantId))];
        const known = new Set(
          (await tx.variant.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((v) => v.id),
        );
        // Las conocidas se aplican igual (con guarda de versión): el reintento no las repite.
        let applied = 0;
        for (const item of items) {
          if (!known.has(item.variantId)) continue;
          applied += await tx.$executeRaw`
            INSERT INTO variant_availability (variant_id, available_quantity, status, source_version, updated_at)
            VALUES (${item.variantId}::uuid, ${item.onlineAvailable}, ${item.status}::availability_status,
                    ${item.version}, now())
            ON CONFLICT (variant_id) DO UPDATE
              SET available_quantity = EXCLUDED.available_quantity, status = EXCLUDED.status,
                  source_version = EXCLUDED.source_version, updated_at = now()
              WHERE variant_availability.source_version < EXCLUDED.source_version`;
        }
        const missing = ids.filter((id) => !known.has(id));
        if (missing.length > 0) return { missing };
        if (!(await this.markProcessed(tx, event))) return 'duplicate';
        return applied > 0 ? 'applied' : 'stale';
      },
      { timeout: TRANSACTION_TIMEOUT_MS },
    );
  }

  /** `false` si el evento ya se procesó (entrega repetida). */
  private async markProcessed(tx: Tx, event: ProcessedEventRef): Promise<boolean> {
    const { count } = await tx.processedEvent.createMany({
      data: [{ eventId: event.eventId, consumer: CONSUMER, eventType: event.eventType }],
      skipDuplicates: true,
    });
    return count === 1;
  }

  private async availableSlug(tx: Tx, snapshot: ErpProductSnapshot): Promise<string> {
    const base = slugify(snapshot.name);
    const taken = await tx.product.findUnique({ where: { slug: base }, select: { id: true } });
    return taken === null ? base : disambiguatedSlug(base, snapshot.productId);
  }
}
