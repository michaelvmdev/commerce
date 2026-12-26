import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { IdentityDocument, type IdentityDocumentType } from '@commerce/peru';

export type MarketplaceOrderStatus = 'received' | 'imported' | 'failed' | 'cancelled';
export type MarketplaceOrderSource = 'api' | 'manual';
export type TaxCategory = 'gravado' | 'exonerado' | 'inafecto';

export const ORDER_LIMITS = {
  lines: 100,
  quantity: 10_000,
  amountCents: 100_000_000,
  maxAttempts: 10,
} as const;

/**
 * Pedido de un marketplace ya normalizado por su adaptador (o tipeado por el personal, doc 18
 * §5.1): montos en céntimos **con IGV**, como los cobró el marketplace.
 */
export interface MarketplaceOrderData {
  readonly externalOrderId: string;
  readonly placedAt: string;
  readonly status: 'paid' | 'cancelled';
  readonly cancelReason: string | null;
  readonly invoiceKind: 'boleta' | 'factura';
  readonly buyer: {
    readonly documentType: IdentityDocumentType;
    readonly documentNumber: string;
    readonly name: string;
    readonly email: string;
    readonly phone: string | null;
    readonly fiscalAddress: string | null;
  };
  readonly shipTo: {
    readonly recipientName: string;
    readonly phone: string;
    readonly ubigeoCode: string;
    readonly addressLine1: string;
    readonly addressLine2: string | null;
    readonly reference: string | null;
  };
  /** Envío cobrado al comprador (0 si es gratis o lo paga el marketplace). */
  readonly shippingCents: number;
  /** Comisión que informó el marketplace (la real llega en la liquidación). */
  readonly commissionCents: number | null;
  readonly lines: readonly {
    readonly externalSku: string;
    readonly description: string | null;
    readonly quantity: number;
    /** Precio unitario con IGV antes de descuentos. */
    readonly unitPriceCents: number;
    /** Descuento de la línea (promociones del marketplace). */
    readonly discountCents: number;
  }[];
}

/** La variante del ERP que corresponde a un SKU del marketplace (por su publicación). */
export interface LineMatch {
  readonly variantId: string;
  readonly sku: string;
  readonly name: string;
  readonly taxCategory: TaxCategory;
}

export interface UbigeoNames {
  readonly department: string;
  readonly province: string;
  readonly district: string;
}

/** Pedido de venta que se pide a `sales` (misma forma que su `MarketplaceOrderInput`). */
export interface MarketplaceSale {
  readonly number: string;
  readonly accountCode: string;
  readonly externalOrderId: string;
  readonly currency: string;
  readonly invoiceKind: 'boleta' | 'factura';
  readonly buyer: {
    readonly documentType: IdentityDocumentType;
    readonly documentNumber: string;
    readonly name: string;
    readonly email: string;
    readonly phone: string;
    readonly fiscalAddress: string | null;
  };
  readonly shipTo: MarketplaceOrderData['shipTo'] & UbigeoNames;
  readonly shipping: {
    readonly methodCode: string;
    readonly methodName: string;
    readonly priceCents: number;
    readonly discountCents: number;
    readonly estimatedFrom: string | null;
    readonly estimatedTo: string | null;
  } | null;
  readonly payment: {
    readonly paymentId: string;
    readonly provider: string;
    readonly method: string;
    readonly chargeId: string;
    readonly amountCents: number;
    readonly cardBrand: null;
    readonly cardLast4: null;
    readonly installments: null;
    readonly feeCents: number | null;
  };
  readonly totals: {
    readonly itemsSubtotalCents: number;
    readonly discountCents: number;
    readonly shippingCents: number;
    readonly taxCents: number;
    readonly totalCents: number;
  };
  readonly placedAt: Date;
  readonly approvedAt: Date;
  readonly lines: readonly {
    readonly externalLineId: string;
    readonly variantId: string;
    readonly sku: string;
    readonly description: string;
    readonly quantity: number;
    readonly unitPriceCents: number;
    readonly discountCents: number;
    readonly totalCents: number;
    readonly taxCategory: TaxCategory;
    readonly taxCents: number;
  }[];
}

type Issue = { readonly field: string; readonly message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

class Reader {
  readonly issues: Issue[] = [];

  constructor(
    private readonly source: Record<string, unknown>,
    private readonly prefix = '',
  ) {}

  private fail(field: string, message: string): void {
    this.issues.push({ field: `${this.prefix}${field}`, message });
  }

  text(field: string, max: number, min = 1): string {
    const raw = this.source[field];
    const value = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
    if (value.length < min || value.length > max) {
      this.fail(field, `Debe tener de ${min} a ${max} caracteres`);
    }
    return value;
  }

  optionalText(field: string, max: number): string | null {
    const raw = this.source[field];
    if (raw === undefined || raw === null) return null;
    const value = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
    if (value.length === 0) return null;
    if (value.length > max) this.fail(field, `Tiene hasta ${max} caracteres`);
    return value;
  }

  cents(field: string, { min = 0, optional = false } = {}): number | null {
    const raw = this.source[field];
    if (optional && (raw === undefined || raw === null)) return null;
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > ORDER_LIMITS.amountCents) {
      this.fail(field, `Debe ser un monto entero en céntimos de ${min} a ${ORDER_LIMITS.amountCents}`);
      return 0;
    }
    return raw;
  }

  oneOf<T extends string>(field: string, values: readonly T[], fallback?: T): T {
    const raw = this.source[field];
    if (raw === undefined && fallback !== undefined) return fallback;
    if (typeof raw !== 'string' || !(values as readonly string[]).includes(raw)) {
      this.fail(field, `Debe ser uno de: ${values.join(', ')}`);
      return values[0] as T;
    }
    return raw as T;
  }

  record(field: string): Reader {
    const raw = this.source[field];
    if (!isRecord(raw)) this.fail(field, 'Falta o no es un objeto');
    const child = new Reader(isRecord(raw) ? raw : {}, `${this.prefix}${field}.`);
    return child;
  }

  merge(child: Reader): void {
    this.issues.push(...child.issues);
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Valida y normaliza un pedido de marketplace (doc 18 §5.1): mismas reglas para el adaptador y el
 * registro a mano. 422 `marketplaces.invalid_order` con el detalle por campo.
 */
export function readOrderData(input: unknown): Result<MarketplaceOrderData, DomainError> {
  const root = new Reader(isRecord(input) ? input : {});
  const externalOrderId = root.text('externalOrderId', 80);
  const placedAtRaw = root.text('placedAt', 40);
  const placedAt = new Date(placedAtRaw);
  if (placedAtRaw.length > 0 && Number.isNaN(placedAt.getTime())) {
    root.issues.push({ field: 'placedAt', message: 'Fecha y hora inválidas (ISO 8601)' });
  }
  const status = root.oneOf('status', ['paid', 'cancelled'] as const, 'paid');
  const cancelReason = root.optionalText('cancelReason', 250);
  const invoiceKind = root.oneOf('invoiceKind', ['boleta', 'factura'] as const, 'boleta');

  const buyerReader = root.record('buyer');
  const documentType = buyerReader.oneOf('documentType', ['dni', 'ce', 'ruc', 'passport'] as const);
  const rawDocument = buyerReader.text('documentNumber', 15);
  const buyerName = buyerReader.text('name', 200, 2);
  const email = buyerReader.text('email', 254, 3).toLowerCase();
  if (email.length > 0 && !EMAIL.test(email)) {
    buyerReader.issues.push({ field: 'buyer.email', message: 'Correo inválido' });
  }
  const phone = buyerReader.optionalText('phone', 20);
  const fiscalAddress = buyerReader.optionalText('fiscalAddress', 300);
  root.merge(buyerReader);
  let documentNumber = rawDocument;
  if (rawDocument.length > 0) {
    const document = IdentityDocument.create(documentType, rawDocument);
    if (document.ok) documentNumber = document.value.number;
    else root.issues.push({ field: 'buyer.documentNumber', message: document.error.message });
  }
  if (invoiceKind === 'factura') {
    if (documentType !== 'ruc') {
      root.issues.push({ field: 'buyer.documentType', message: 'La factura exige RUC' });
    }
    if (fiscalAddress === null) {
      root.issues.push({ field: 'buyer.fiscalAddress', message: 'La factura exige el domicilio fiscal' });
    }
  }

  const shipReader = root.record('shipTo');
  const shipTo = {
    recipientName: shipReader.text('recipientName', 160, 2),
    phone: shipReader.text('phone', 20, 6),
    ubigeoCode: shipReader.text('ubigeoCode', 6, 6),
    addressLine1: shipReader.text('addressLine1', 200, 3),
    addressLine2: shipReader.optionalText('addressLine2', 200),
    reference: shipReader.optionalText('reference', 200),
  };
  if (shipTo.ubigeoCode.length > 0 && !/^\d{6}$/.test(shipTo.ubigeoCode)) {
    shipReader.issues.push({ field: 'shipTo.ubigeoCode', message: 'El Ubigeo tiene 6 dígitos' });
  }
  root.merge(shipReader);

  const shippingCents = root.cents('shippingCents') ?? 0;
  const commissionCents = root.cents('commissionCents', { optional: true });

  const rawLines = (isRecord(input) ? input['lines'] : undefined) as unknown;
  const lines: MarketplaceOrderData['lines'][number][] = [];
  if (!Array.isArray(rawLines) || rawLines.length === 0 || rawLines.length > ORDER_LIMITS.lines) {
    root.issues.push({ field: 'lines', message: `El pedido lleva de 1 a ${ORDER_LIMITS.lines} líneas` });
  } else {
    rawLines.forEach((raw: unknown, index) => {
      const line = new Reader(isRecord(raw) ? raw : {}, `lines[${index}].`);
      const externalSku = line.text('externalSku', 80);
      const description = line.optionalText('description', 200);
      const rawQuantity = isRecord(raw) ? raw['quantity'] : undefined;
      const quantity =
        typeof rawQuantity === 'number' &&
        Number.isInteger(rawQuantity) &&
        rawQuantity >= 1 &&
        rawQuantity <= ORDER_LIMITS.quantity
          ? rawQuantity
          : 0;
      if (quantity === 0) {
        line.issues.push({
          field: `lines[${index}].quantity`,
          message: 'La cantidad es un entero de 1 a 10 000',
        });
      }
      const unitPriceCents = line.cents('unitPriceCents', { min: 1 }) ?? 0;
      const discountCents = line.cents('discountCents') ?? 0;
      if (quantity > 0 && discountCents >= unitPriceCents * quantity) {
        line.issues.push({
          field: `lines[${index}].discountCents`,
          message: 'El descuento debe ser menor que la línea',
        });
      }
      root.merge(line);
      lines.push({ externalSku, description, quantity, unitPriceCents, discountCents });
    });
  }
  if (commissionCents !== null && root.issues.length === 0) {
    const total = orderTotal({ lines, shippingCents });
    if (commissionCents > total) {
      root.issues.push({
        field: 'commissionCents',
        message: 'La comisión no puede superar el total del pedido',
      });
    }
  }

  if (root.issues.length > 0) {
    return err(
      DomainError.validation('marketplaces.invalid_order', 'El pedido del marketplace no es válido', {
        issues: root.issues,
      }),
    );
  }
  return ok({
    externalOrderId,
    placedAt: placedAt.toISOString(),
    status,
    cancelReason,
    invoiceKind,
    buyer: { documentType, documentNumber, name: buyerName, email, phone, fiscalAddress },
    shipTo,
    shippingCents,
    commissionCents,
    lines,
  });
}

/** Total cobrado al comprador: líneas tras descuentos + envío. */
export function orderTotal(data: Pick<MarketplaceOrderData, 'lines' | 'shippingCents'>): number {
  return (
    data.lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity - line.discountCents, 0) +
    data.shippingCents
  );
}

const roundDiv = (numerator: number, denominator: number) =>
  Math.floor((2 * numerator + denominator) / (2 * denominator));

/** IGV incluido en un monto con IGV (0 si no es gravado). */
export function taxIncluded(totalCents: number, category: TaxCategory, igvBasisPoints: number): number {
  if (category !== 'gravado' || totalCents === 0) return 0;
  return totalCents - roundDiv(totalCents * 10_000, 10_000 + igvBasisPoints);
}

/**
 * Arma el pedido de venta (doc 18 §5.2): cada línea por su publicación (SKU desconocido → 422
 * `marketplaces.listing_not_found`), precio y descuento del marketplace, IGV de cada línea y del
 * envío con la tasa vigente. El cobro es el del marketplace, con su comisión informada.
 */
export function buildSale(input: {
  readonly number: string;
  readonly accountCode: string;
  readonly marketplaceOrderId: string;
  readonly data: MarketplaceOrderData;
  readonly matches: ReadonlyMap<string, LineMatch>;
  readonly ubigeo: UbigeoNames | null;
  readonly igvBasisPoints: number;
  readonly receivedAt: Date;
}): Result<MarketplaceSale, DomainError> {
  const { data } = input;
  const unknown = [...new Set(data.lines.map((line) => line.externalSku))].filter(
    (sku) => !input.matches.has(sku),
  );
  if (unknown.length > 0) {
    return err(
      DomainError.businessRule(
        'marketplaces.listing_not_found',
        `No hay una publicación con el SKU ${unknown.join(', ')} en esta cuenta`,
        { externalSkus: unknown },
      ),
    );
  }
  if (input.ubigeo === null) {
    return err(
      DomainError.validation('marketplaces.invalid_order', 'El Ubigeo de entrega no existe', {
        issues: [{ field: 'shipTo.ubigeoCode', message: 'Ubigeo desconocido' }],
      }),
    );
  }
  const lines = data.lines.map((line, index) => {
    const match = input.matches.get(line.externalSku) as LineMatch;
    const totalCents = line.unitPriceCents * line.quantity - line.discountCents;
    return {
      externalLineId: `${input.marketplaceOrderId}:${index + 1}`,
      variantId: match.variantId,
      sku: match.sku,
      description: (line.description ?? match.name).slice(0, 200),
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      discountCents: line.discountCents,
      totalCents,
      taxCategory: match.taxCategory,
      taxCents: taxIncluded(totalCents, match.taxCategory, input.igvBasisPoints),
    };
  });
  const shippingTax = taxIncluded(data.shippingCents, 'gravado', input.igvBasisPoints);
  const itemsSubtotalCents = data.lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0);
  const discountCents = data.lines.reduce((sum, line) => sum + line.discountCents, 0);
  const totalCents = orderTotal(data);
  const provider = input.accountCode.toLowerCase();
  return ok({
    number: input.number,
    accountCode: input.accountCode,
    externalOrderId: data.externalOrderId,
    currency: 'PEN',
    invoiceKind: data.invoiceKind,
    buyer: {
      documentType: data.buyer.documentType,
      documentNumber: data.buyer.documentNumber,
      name: data.buyer.name,
      email: data.buyer.email,
      phone: data.buyer.phone ?? data.shipTo.phone,
      fiscalAddress: data.buyer.fiscalAddress,
    },
    shipTo: { ...data.shipTo, ...input.ubigeo },
    shipping:
      data.shippingCents > 0
        ? {
            methodCode: 'marketplace',
            methodName: `Envío ${input.accountCode}`,
            priceCents: data.shippingCents,
            discountCents: 0,
            estimatedFrom: null,
            estimatedTo: null,
          }
        : null,
    payment: {
      paymentId: `${input.accountCode}:${data.externalOrderId}`,
      provider,
      method: 'marketplace',
      chargeId: data.externalOrderId,
      amountCents: totalCents,
      cardBrand: null,
      cardLast4: null,
      installments: null,
      feeCents: data.commissionCents,
    },
    totals: {
      itemsSubtotalCents,
      discountCents,
      shippingCents: data.shippingCents,
      taxCents: lines.reduce((sum, line) => sum + line.taxCents, 0) + shippingTax,
      totalCents,
    },
    placedAt: new Date(data.placedAt),
    approvedAt: input.receivedAt,
    lines,
  });
}
