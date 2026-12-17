import { createIntegrationEvent, orderCancelledV1, orderPaidV1 } from '@commerce/contracts';

/** IGV contenido en un monto con IGV incluido (18 %), como lo calcula el e-commerce. */
const igvOf = (grossCents: number): number => grossCents - Math.round(grossCents / 1.18);

export interface PaidLineInput {
  readonly orderLineId: string;
  readonly variantId: string | null;
  readonly sku: string;
  readonly quantity: number;
  readonly unitPriceCents?: number;
  readonly discountCents?: number;
  readonly description?: string;
}

export interface OrderPaidInput {
  readonly eventId: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly lines: readonly PaidLineInput[];
  readonly paidAt?: Date;
  readonly ubigeoCode?: string;
  readonly invoice?: {
    readonly kind: 'boleta' | 'factura';
    readonly documentType: 'dni' | 'ce' | 'ruc' | 'passport';
    readonly documentNumber: string;
    readonly name: string;
    readonly fiscalAddress: string | null;
  };
  readonly ecommerceCustomerId?: string | null;
  readonly shippingCents?: number;
  /** Comisión que informó Culqi al cobrar (por defecto, ninguna). */
  readonly feeCents?: number | null;
}

/** `OrderPaid@1` completo y válido, como lo publica back-ecommerce. */
export function orderPaid(input: OrderPaidInput) {
  const paidAt = input.paidAt ?? new Date();
  const shippingCents = input.shippingCents ?? 1_000;
  const lines = input.lines.map((line) => {
    const unitPriceCents = line.unitPriceCents ?? 2_490;
    const discountCents = line.discountCents ?? 0;
    const totalCents = unitPriceCents * line.quantity - discountCents;
    return {
      orderLineId: line.orderLineId,
      variantId: line.variantId,
      sku: line.sku,
      description: line.description ?? `Producto ${line.sku}`,
      quantity: line.quantity,
      unitPriceCents,
      discountCents,
      totalCents,
      taxCategory: 'gravado' as const,
      taxCents: igvOf(totalCents),
      isGift: false,
      referenceUnitPriceCents: null,
    };
  });
  const items = lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
  const discounts = lines.reduce((sum, line) => sum + line.discountCents, 0);
  const totalCents = items - discounts + shippingCents;
  return createIntegrationEvent(
    orderPaidV1,
    { eventId: input.eventId, occurredAt: paidAt },
    {
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      placedAt: new Date(paidAt.getTime() - 60_000).toISOString(),
      paidAt: paidAt.toISOString(),
      currency: 'PEN',
      customer: {
        ecommerceCustomerId: input.ecommerceCustomerId ?? null,
        name: 'Ana Torres',
        email: 'ana@example.com',
        phone: '+51987654321',
      },
      invoice: input.invoice ?? {
        kind: 'boleta',
        documentType: 'dni',
        documentNumber: '45678912',
        name: 'Ana Torres',
        fiscalAddress: null,
      },
      shipTo: {
        recipientName: 'Ana Torres',
        phone: '+51987654321',
        ubigeoCode: input.ubigeoCode ?? '150122',
        department: 'LIMA',
        province: 'LIMA',
        district: 'MIRAFLORES',
        addressLine1: 'Av. Larco 123',
        addressLine2: null,
        reference: 'Frente al parque',
      },
      shipping: {
        methodCode: 'STANDARD',
        methodName: 'Envío estándar',
        priceCents: shippingCents,
        discountCents: 0,
        estimatedFrom: null,
        estimatedTo: null,
      },
      totals: {
        itemsSubtotalCents: items,
        itemsDiscountCents: discounts,
        orderDiscountCents: 0,
        shippingCents,
        shippingDiscountCents: 0,
        // Como la tienda: IGV de cada línea más el del envío (doc 10 §1.2).
        taxCents: lines.reduce((sum, line) => sum + line.taxCents, 0) + igvOf(shippingCents),
        totalCents,
      },
      payment: {
        paymentId: input.eventId,
        provider: 'culqi',
        method: 'card',
        chargeId: `chr_test_${input.orderNumber}`,
        amountCents: totalCents,
        cardBrand: 'Visa',
        cardLast4: '1111',
        installments: null,
        feeCents: input.feeCents ?? null,
      },
      lines,
    },
  );
}

export function orderCancelled(input: {
  readonly eventId: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly reason?: string;
  readonly wasPaid?: boolean;
  readonly cancelledBy?: 'customer' | 'staff' | 'system';
}) {
  const now = new Date();
  return createIntegrationEvent(
    orderCancelledV1,
    { eventId: input.eventId, occurredAt: now },
    {
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      reason: input.reason ?? 'Cancelado por el cliente',
      cancelledBy: input.cancelledBy ?? 'staff',
      cancelledAt: now.toISOString(),
      wasPaid: input.wasPaid ?? true,
    },
  );
}
