import { Inject, Injectable } from '@nestjs/common';
import { ConcurrencyConflictError, type IdGenerator, UUID_PATTERN } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { ID_GENERATOR } from '../../../../shared/application/tokens';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { orderCancelledMessage } from '../../application/integration-events';
import {
  type CheckoutCustomer,
  type CheckoutDirectory,
  type OrderListFilter,
  type GuestOrderLookup,
  type GuestOrderMatch,
  type OrderQueries,
  type OrderRepository,
  type OrderSummary,
  type PlaceOutcome,
  type SavedAddress,
} from '../../application/ports';
import { type InvoiceKind } from '../../domain/invoice-data';
import { Order, type OrderEventProps, type OrderProps, type OrderRedemptionProps } from '../../domain/order';

/** Mientras un intento de cobro reciente no tenga respuesta, el pedido no vence. */
const IN_FLIGHT_GRACE_MS = 2 * 60_000;

const ORDER_INCLUDE = {
  lines: {
    orderBy: { position: 'asc' },
    include: { adjustments: { orderBy: { id: 'asc' }, include: { couponCode: { select: { code: true } } } } },
  },
  adjustments: { orderBy: { id: 'asc' }, include: { couponCode: { select: { code: true } } } },
  addresses: { where: { kind: 'shipping' } },
  invoiceData: true,
  shippingLine: true,
  events: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
  redemptions: { orderBy: { reservedAt: 'asc' }, include: { couponCode: { select: { code: true } } } },
} satisfies Prisma.OrderInclude;

type OrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

/** Aborta la transacción del checkout con el motivo (se traduce a `PlaceOutcome`). */
class PlaceAborted extends Error {
  constructor(readonly outcome: PlaceOutcome) {
    super(outcome.kind);
  }
}

const big = (cents: number) => BigInt(cents);
const isoDate = (date: Date | null): IsoDate | null =>
  date === null ? null : date.toISOString().slice(0, 10);
const dateOf = (iso: IsoDate | null) => (iso === null ? null : new Date(`${iso}T00:00:00Z`));

@Injectable()
export class PrismaOrderRepository implements OrderRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async nextNumber(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT nextval('orders_number_seq') AS n`;
    return Number(row!.n);
  }

  async findById(id: string): Promise<Order | null> {
    if (!UUID_PATTERN.test(id)) return null;
    const row = await this.prisma.order.findUnique({ where: { id }, include: ORDER_INCLUDE });
    return row === null ? null : Order.restore(toProps(row));
  }

  async place(order: Order, cart: { id: string; expectedVersion: number }): Promise<PlaceOutcome> {
    const s = order.snapshot();
    try {
      await this.prisma.$transaction(async (tx) => {
        const codeIds = await couponCodeIds(tx, s);
        await this.insertOrder(tx, order, codeIds);
        for (const redemption of s.redemptions) await this.reserve(tx, s, redemption, codeIds);
        const converted = await tx.cart.updateMany({
          where: { id: cart.id, version: cart.expectedVersion, status: 'active' },
          data: { status: 'converted', convertedOrderId: s.id, version: { increment: 1 } },
        });
        if (converted.count !== 1) throw new PlaceAborted({ kind: 'cart_changed' });
      });
      return { kind: 'placed' };
    } catch (error) {
      if (error instanceof PlaceAborted) return error.outcome;
      throw error;
    }
  }

  async save(order: Order, expectedVersion: number): Promise<void> {
    await this.prisma.$transaction((tx) => this.saveIn(tx, order, expectedVersion));
  }

  /** Guarda dentro de una transacción ajena (la del pago, para que pago y pedido cambien juntos). */
  async saveIn(tx: Prisma.TransactionClient, order: Order, expectedVersion: number): Promise<void> {
    const s = order.snapshot();
    const updated = await tx.order.updateMany({
      where: { id: s.id, version: expectedVersion },
      data: {
        status: s.status,
        paymentStatus: s.paymentStatus,
        fulfillmentStatus: s.fulfillmentStatus,
        expiresAt: s.expiresAt,
        paidAt: s.paidAt,
        cancelledAt: s.cancelledAt,
        cancelReason: s.cancelReason,
        cancelledBy: s.cancelledBy,
        completedAt: s.completedAt,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new ConcurrencyConflictError('Order', s.id);
    const events = order.pendingEvents();
    await this.insertEvents(tx, s.id, events);
    // Cancelado o vencido: el ERP libera el stock reservado.
    if (events.some((event) => event.toStatus === 'cancelled')) {
      const cancelled = orderCancelledMessage(order, this.ids.next());
      if (cancelled !== null) await writeOutbox(tx, [cancelled]);
    }
    for (const redemption of s.redemptions) {
      if (redemption.status === 'released') await release(tx, s, redemption);
      if (redemption.status === 'confirmed') await confirm(tx, s, redemption);
    }
  }

  async dueForExpiry(now: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.order.findMany({
      where: {
        status: 'pending_payment',
        expiresAt: { lte: now },
        // Un cobro esperando la respuesta de la pasarela: se espera a que se resuelva.
        payments: {
          none: {
            attempts: {
              some: { status: 'pending', createdAt: { gt: new Date(now.getTime() - IN_FLIGHT_GRACE_MS) } },
            },
          },
        },
      },
      orderBy: { expiresAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  private async insertOrder(
    tx: Prisma.TransactionClient,
    order: Order,
    codeIds: Map<string, string>,
  ): Promise<void> {
    const s = order.snapshot();
    await tx.order.create({
      data: {
        id: s.id,
        number: BigInt(s.number),
        customerId: s.customerId,
        cartId: s.cartId,
        email: s.email,
        phone: s.phone,
        customerName: s.customerName,
        status: s.status,
        paymentStatus: s.paymentStatus,
        fulfillmentStatus: s.fulfillmentStatus,
        currency: s.currency,
        itemsSubtotalCents: big(s.totals.itemsSubtotalCents),
        itemsDiscountCents: big(s.totals.itemsDiscountCents),
        orderDiscountCents: big(s.totals.orderDiscountCents),
        shippingCents: big(s.totals.shippingCents),
        shippingDiscountCents: big(s.totals.shippingDiscountCents),
        taxCents: big(s.totals.taxCents),
        totalCents: big(s.totals.totalCents),
        invoiceKind: s.invoice.kind,
        termsVersionId: s.termsVersionId,
        privacyVersionId: s.privacyVersionId,
        placedAt: s.placedAt,
        expiresAt: s.expiresAt,
        customerNote: s.customerNote,
        ip: s.client.ip?.slice(0, 64) ?? null,
        userAgent: s.client.userAgent,
        version: 0,
      },
    });
    await tx.orderLine.createMany({
      data: s.lines.map((line) => ({
        id: line.id,
        orderId: s.id,
        position: line.position,
        variantId: line.variantId,
        productId: line.productId,
        sku: line.sku,
        productTitle: line.productTitle,
        variantTitle: line.variantTitle,
        options: line.options.map((option) => ({ ...option })),
        imageUrl: line.imageUrl,
        quantity: line.quantity,
        unitPriceCents: big(line.unitPriceCents),
        lineSubtotalCents: big(line.lineSubtotalCents),
        discountCents: big(line.discountCents),
        totalCents: big(line.totalCents),
        taxCategory: line.taxCategory,
        taxCents: big(line.taxCents),
        isGift: line.isGift,
        referenceUnitPriceCents:
          line.referenceUnitPriceCents === null ? null : big(line.referenceUnitPriceCents),
      })),
    });
    const lineAdjustments = s.lines.flatMap((line) =>
      line.adjustments.map((adjustment) => ({
        id: adjustment.id,
        orderId: s.id,
        orderLineId: line.id,
        source: adjustment.source,
        promotionId: adjustment.promotionId,
        couponCodeId: adjustment.couponCode === null ? null : (codeIds.get(adjustment.couponCode) ?? null),
        amountCents: big(adjustment.amountCents),
        description: adjustment.description,
      })),
    );
    if (lineAdjustments.length > 0) await tx.orderLineAdjustment.createMany({ data: lineAdjustments });
    if (s.adjustments.length > 0) {
      await tx.orderAdjustment.createMany({
        data: s.adjustments.map((adjustment) => ({
          id: adjustment.id,
          orderId: s.id,
          scope: adjustment.scope,
          promotionId: adjustment.promotionId,
          couponCodeId: adjustment.couponCode === null ? null : (codeIds.get(adjustment.couponCode) ?? null),
          amountCents: big(adjustment.amountCents),
          description: adjustment.description,
        })),
      });
    }
    const address = s.shippingAddress;
    await tx.orderAddress.create({
      data: {
        orderId: s.id,
        kind: 'shipping',
        recipientName: address.recipientName,
        phone: address.phone,
        ubigeoCode: address.ubigeoCode,
        department: address.department,
        province: address.province,
        district: address.district,
        addressLine1: address.addressLine1,
        addressLine2: address.addressLine2,
        reference: address.reference,
        latitude: address.latitude,
        longitude: address.longitude,
      },
    });
    await tx.orderInvoiceData.create({
      data: {
        orderId: s.id,
        kind: s.invoice.kind,
        documentType: s.invoice.documentType,
        documentNumber: s.invoice.documentNumber,
        name: s.invoice.name,
        fiscalAddress: s.invoice.fiscalAddress,
        email: s.email,
      },
    });
    const shipping = s.shippingLine;
    await tx.orderShippingLine.create({
      data: {
        orderId: s.id,
        methodId: shipping.methodId,
        methodCode: shipping.methodCode,
        methodName: shipping.methodName,
        zoneCode: shipping.zoneCode,
        priceCents: big(shipping.priceCents),
        discountCents: big(shipping.discountCents),
        estimatedFrom: dateOf(shipping.estimatedFrom),
        estimatedTo: dateOf(shipping.estimatedTo),
      },
    });
    await this.insertEvents(tx, s.id, order.pendingEvents());
  }

  private async insertEvents(
    tx: Prisma.TransactionClient,
    orderId: string,
    events: readonly OrderEventProps[],
  ): Promise<void> {
    if (events.length === 0) return;
    await tx.orderEvent.createMany({
      data: events.map((event) => ({
        id: this.ids.next(),
        orderId,
        type: event.type,
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        actorType: event.actor.type,
        actorId: event.actor.id,
        note: event.note,
        visibleToCustomer: event.visibleToCustomer,
        occurredAt: event.occurredAt,
      })),
    });
  }

  /**
   * Reserva el canje con contadores atómicos (doc 03 §4.4): la promoción debe seguir activa, con
   * usos y presupuesto (el presupuesto usado incluye lo reservado), y el código activo, vigente y
   * con usos. Si no, se aborta todo el checkout.
   */
  private async reserve(
    tx: Prisma.TransactionClient,
    s: OrderProps,
    redemption: OrderRedemptionProps,
    codeIds: Map<string, string>,
  ): Promise<void> {
    const unavailable = new PlaceAborted({
      kind: 'promotion_unavailable',
      promotionId: redemption.promotionId,
      couponCode: redemption.couponCode,
    });
    const discount = big(redemption.discountCents);
    const promotion = await tx.$executeRaw`
      UPDATE promotions
         SET reserved_count = reserved_count + 1, budget_used_cents = budget_used_cents + ${discount}
       WHERE id = ${redemption.promotionId}::uuid
         AND status = 'active'
         AND (usage_limit_total IS NULL OR used_count + reserved_count < usage_limit_total)
         AND (budget_cents IS NULL OR budget_used_cents + ${discount} <= budget_cents)`;
    if (promotion !== 1) throw unavailable;
    let couponCodeId: string | null = null;
    if (redemption.couponCode !== null) {
      couponCodeId = codeIds.get(redemption.couponCode) ?? null;
      if (couponCodeId === null) throw unavailable;
      const code = await tx.$executeRaw`
        UPDATE coupon_codes cc
           SET reserved_count = cc.reserved_count + 1
          FROM coupons c
         WHERE cc.id = ${couponCodeId}::uuid
           AND c.id = cc.coupon_id
           AND cc.is_active
           AND (cc.expires_at IS NULL OR cc.expires_at > ${s.placedAt})
           AND (c.usage_limit_per_code IS NULL OR cc.used_count + cc.reserved_count < c.usage_limit_per_code)`;
      if (code !== 1) throw unavailable;
    }
    await tx.redemption.create({
      data: {
        id: this.ids.next(),
        promotionId: redemption.promotionId,
        couponCodeId,
        orderId: s.id,
        customerId: s.customerId,
        email: s.email,
        discountCents: discount,
        status: 'reserved',
        reservedAt: s.placedAt,
        expiresAt: s.expiresAt,
      },
    });
  }
}

async function couponCodeIds(tx: Prisma.TransactionClient, s: OrderProps): Promise<Map<string, string>> {
  const codes = [...new Set(s.redemptions.flatMap((r) => (r.couponCode === null ? [] : [r.couponCode])))];
  if (codes.length === 0) return new Map();
  const rows = await tx.couponCode.findMany({
    where: { code: { in: codes } },
    select: { id: true, code: true },
  });
  return new Map(rows.map((row) => [row.code, row.id]));
}

/** Pedido cancelado: el canje reservado se libera y devuelve el uso y el presupuesto. */
/**
 * Pedido cancelado: el canje reservado (impago) o confirmado (pagado y devuelto) se libera y
 * devuelve su uso y su presupuesto a la promoción y al código.
 */
async function release(tx: Prisma.TransactionClient, s: OrderProps, r: OrderRedemptionProps): Promise<void> {
  const row = await tx.redemption.findUnique({
    where: { promotionId_orderId: { promotionId: r.promotionId, orderId: s.id } },
    select: { id: true, status: true, couponCodeId: true, discountCents: true },
  });
  if (row === null || (row.status !== 'reserved' && row.status !== 'confirmed')) return;
  const moved = await tx.redemption.updateMany({
    where: { id: row.id, status: row.status },
    data: { status: 'released', releasedAt: s.cancelledAt ?? new Date() },
  });
  if (moved.count !== 1) return;
  const reserved = row.status === 'reserved' ? 1 : 0;
  const used = row.status === 'confirmed' ? 1 : 0;
  await tx.$executeRaw`
    UPDATE promotions
       SET reserved_count = GREATEST(reserved_count - ${reserved}, 0),
           used_count = GREATEST(used_count - ${used}, 0),
           budget_used_cents = GREATEST(budget_used_cents - ${row.discountCents}, 0)
     WHERE id = ${r.promotionId}::uuid`;
  if (row.couponCodeId !== null) {
    await tx.$executeRaw`
      UPDATE coupon_codes
         SET reserved_count = GREATEST(reserved_count - ${reserved}, 0),
             used_count = GREATEST(used_count - ${used}, 0)
       WHERE id = ${row.couponCodeId}::uuid`;
  }
}

/** Pedido pagado: el canje reservado pasa a usado (el presupuesto ya estaba descontado). */
async function confirm(tx: Prisma.TransactionClient, s: OrderProps, r: OrderRedemptionProps): Promise<void> {
  const row = await tx.redemption.findUnique({
    where: { promotionId_orderId: { promotionId: r.promotionId, orderId: s.id } },
    select: { id: true, status: true, couponCodeId: true },
  });
  if (row === null || row.status !== 'reserved') return;
  const moved = await tx.redemption.updateMany({
    where: { id: row.id, status: 'reserved' },
    data: { status: 'confirmed', confirmedAt: s.paidAt ?? new Date() },
  });
  if (moved.count !== 1) return;
  await tx.$executeRaw`
    UPDATE promotions
       SET reserved_count = GREATEST(reserved_count - 1, 0), used_count = used_count + 1
     WHERE id = ${r.promotionId}::uuid`;
  if (row.couponCodeId !== null) {
    await tx.$executeRaw`
      UPDATE coupon_codes
         SET reserved_count = GREATEST(reserved_count - 1, 0), used_count = used_count + 1
       WHERE id = ${row.couponCodeId}::uuid`;
  }
}

function toProps(row: OrderRow): OrderProps {
  const address = row.addresses[0];
  const invoice = row.invoiceData;
  const shipping = row.shippingLine;
  if (address === undefined || invoice === null || shipping === null) {
    throw new Error(`Pedido ${row.id} incompleto en la BD`);
  }
  return {
    id: row.id,
    number: Number(row.number),
    customerId: row.customerId,
    cartId: row.cartId,
    email: row.email,
    phone: row.phone ?? '',
    customerName: row.customerName,
    status: row.status,
    paymentStatus: row.paymentStatus,
    fulfillmentStatus: row.fulfillmentStatus,
    currency: 'PEN',
    lines: row.lines.map((line) => ({
      id: line.id,
      position: line.position,
      variantId: line.variantId,
      productId: line.productId,
      sku: line.sku,
      productTitle: line.productTitle,
      variantTitle: line.variantTitle,
      options: Array.isArray(line.options) ? (line.options as { name: string; value: string }[]) : [],
      imageUrl: line.imageUrl,
      quantity: line.quantity,
      unitPriceCents: Number(line.unitPriceCents),
      lineSubtotalCents: Number(line.lineSubtotalCents),
      discountCents: Number(line.discountCents),
      totalCents: Number(line.totalCents),
      taxCategory: line.taxCategory,
      taxCents: Number(line.taxCents),
      isGift: line.isGift,
      referenceUnitPriceCents:
        line.referenceUnitPriceCents === null ? null : Number(line.referenceUnitPriceCents),
      adjustments: line.adjustments.map((adjustment) => ({
        id: adjustment.id,
        source: adjustment.source,
        promotionId: adjustment.promotionId,
        couponCode: adjustment.couponCode?.code ?? null,
        amountCents: Number(adjustment.amountCents),
        description: adjustment.description,
      })),
    })),
    adjustments: row.adjustments.map((adjustment) => ({
      id: adjustment.id,
      scope: adjustment.scope,
      promotionId: adjustment.promotionId,
      couponCode: adjustment.couponCode?.code ?? null,
      amountCents: Number(adjustment.amountCents),
      description: adjustment.description,
    })),
    shippingAddress: {
      recipientName: address.recipientName,
      phone: address.phone,
      ubigeoCode: address.ubigeoCode,
      department: address.department,
      province: address.province,
      district: address.district,
      addressLine1: address.addressLine1,
      addressLine2: address.addressLine2,
      reference: address.reference,
      latitude: address.latitude === null ? null : Number(address.latitude),
      longitude: address.longitude === null ? null : Number(address.longitude),
    },
    invoice: {
      kind: invoice.kind as InvoiceKind,
      documentType: invoice.documentType === 'other' ? 'passport' : invoice.documentType,
      documentNumber: invoice.documentNumber,
      name: invoice.name,
      fiscalAddress: invoice.fiscalAddress,
    },
    shippingLine: {
      methodId: shipping.methodId,
      methodCode: shipping.methodCode,
      methodName: shipping.methodName,
      zoneCode: shipping.zoneCode,
      priceCents: Number(shipping.priceCents),
      discountCents: Number(shipping.discountCents),
      estimatedFrom: isoDate(shipping.estimatedFrom),
      estimatedTo: isoDate(shipping.estimatedTo),
    },
    totals: {
      itemsSubtotalCents: Number(row.itemsSubtotalCents),
      itemsDiscountCents: Number(row.itemsDiscountCents),
      orderDiscountCents: Number(row.orderDiscountCents),
      shippingCents: Number(row.shippingCents),
      shippingDiscountCents: Number(row.shippingDiscountCents),
      taxCents: Number(row.taxCents),
      totalCents: Number(row.totalCents),
    },
    redemptions: row.redemptions.map((redemption) => ({
      promotionId: redemption.promotionId,
      couponCode: redemption.couponCode?.code ?? null,
      discountCents: Number(redemption.discountCents),
      status: redemption.status,
    })),
    termsVersionId: row.termsVersionId,
    privacyVersionId: row.privacyVersionId,
    customerNote: row.customerNote,
    client: { ip: row.ip, userAgent: row.userAgent },
    placedAt: row.placedAt,
    expiresAt: row.expiresAt,
    paidAt: row.paidAt,
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    cancelledBy: row.cancelledBy,
    completedAt: row.completedAt,
    events: row.events.map((event) => ({
      id: event.id,
      type: event.type,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      actor: { type: event.actorType, id: event.actorId },
      note: event.note,
      visibleToCustomer: event.visibleToCustomer,
      occurredAt: event.occurredAt,
    })),
    version: row.version,
  };
}

/** Listados de la tienda («mis pedidos») y del backoffice. */
@Injectable()
export class PrismaOrderQueries implements OrderQueries, GuestOrderLookup {
  constructor(private readonly prisma: PrismaService) {}

  async byNumber(number: number): Promise<GuestOrderMatch | null> {
    const row = await this.prisma.order.findUnique({
      where: { number: BigInt(number) },
      select: { id: true, email: true, customerId: true },
    });
    return row;
  }

  async list(filter: OrderListFilter): Promise<{ items: OrderSummary[]; total: number }> {
    const where: Prisma.OrderWhereInput = {
      ...(filter.customerId === null ? {} : { customerId: filter.customerId }),
      ...(filter.status === null ? {} : { status: filter.status }),
    };
    if (filter.text !== null) {
      const number = /^#?(\d{1,15})$/.exec(filter.text);
      where.OR = [
        { email: { contains: filter.text.toLowerCase(), mode: 'insensitive' } },
        ...(number === null ? [] : [{ number: BigInt(number[1]!) }]),
      ];
    }
    const [total, rows] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        select: {
          id: true,
          number: true,
          status: true,
          paymentStatus: true,
          fulfillmentStatus: true,
          email: true,
          customerName: true,
          totalCents: true,
          placedAt: true,
          lines: { select: { quantity: true } },
        },
      }),
    ]);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        number: Number(row.number),
        status: row.status,
        paymentStatus: row.paymentStatus,
        fulfillmentStatus: row.fulfillmentStatus,
        email: row.email,
        customerName: row.customerName,
        itemCount: row.lines.reduce((sum, line) => sum + line.quantity, 0),
        totalCents: Number(row.totalCents),
        placedAt: row.placedAt,
      })),
    };
  }
}

/** Datos del cliente, su libreta y la versión vigente de los textos legales. */
@Injectable()
export class PrismaCheckoutDirectory implements CheckoutDirectory {
  constructor(private readonly prisma: PrismaService) {}

  async customer(customerId: string): Promise<CheckoutCustomer | null> {
    return this.prisma.customer.findFirst({
      where: { id: customerId, status: 'active' },
      select: { email: true, firstName: true, lastName: true, phone: true },
    });
  }

  async savedAddress(customerId: string, addressId: string): Promise<SavedAddress | null> {
    if (!UUID_PATTERN.test(addressId)) return null;
    const row = await this.prisma.customerAddress.findFirst({
      where: { id: addressId, customerId, archivedAt: null },
    });
    return row === null
      ? null
      : {
          recipientName: row.recipientName,
          phone: row.phone,
          ubigeoCode: row.ubigeoCode,
          addressLine1: row.addressLine1,
          addressLine2: row.addressLine2,
          reference: row.reference,
          latitude: row.latitude === null ? null : Number(row.latitude),
          longitude: row.longitude === null ? null : Number(row.longitude),
        };
  }

  async currentLegalVersion(documentCode: string, now: Date): Promise<string | null> {
    const version = await this.prisma.legalDocumentVersion.findFirst({
      where: {
        legalDocument: { code: documentCode },
        publishedAt: { not: null },
        effectiveFrom: { lte: now },
      },
      orderBy: { versionNumber: 'desc' },
      select: { id: true },
    });
    return version?.id ?? null;
  }
}
