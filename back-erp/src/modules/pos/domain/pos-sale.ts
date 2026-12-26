import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { IdentityDocument, type IdentityDocumentType } from '@commerce/peru';

/**
 * Venta presencial (doc 19 §3): precio de lista con IGV, descuento por línea hasta el tope de la
 * política, IGV por línea, comprobante con el comprador (o «CLIENTES VARIOS» bajo el umbral) y
 * pagos que suman el total.
 */
export type TaxCategory = 'gravado' | 'exonerado' | 'inafecto';
export type PaymentMedium = 'cash' | 'card' | 'wallet';
export type InvoiceKind = 'boleta' | 'factura';

export const PAYMENT_MEDIUMS: readonly PaymentMedium[] = ['cash', 'card', 'wallet'];
export const CARD_ACQUIRERS = ['niubiz', 'izipay'] as const;
export const WALLET_PROVIDERS = ['yape', 'plin'] as const;
export const SALE_LIMITS = { lines: 100, quantity: 10_000, payments: 5 } as const;
const MAX_CENTS = 100_000_000_000;

/** Comprador de una boleta sin identificar (⚠️ validar con el PSE). */
export const ANONYMOUS_BUYER = {
  documentType: 'dni',
  documentNumber: '00000000',
  name: 'CLIENTES VARIOS',
} as const;

export interface CatalogItem {
  readonly variantId: string;
  readonly sku: string;
  readonly description: string;
  /** Precio de lista con IGV para 1 unidad; null si no tiene. */
  readonly unitPriceCents: number | null;
  readonly taxCategory: TaxCategory;
  readonly sellable: boolean;
}

export interface SaleLineInput {
  readonly variantId: string;
  readonly quantity: number;
  /** Descuento en % con hasta 2 decimales (`"5"`, `"7.5"`). */
  readonly discountPercent: string | null;
}

export interface PricedLine {
  readonly variantId: string;
  readonly sku: string;
  readonly description: string;
  readonly quantity: number;
  readonly unitPriceCents: number;
  readonly discountCents: number;
  /** Total con IGV, tras el descuento. */
  readonly totalCents: number;
  readonly taxCategory: TaxCategory;
  readonly taxCents: number;
}

export interface SaleTotals {
  /** Lista × cantidad. */
  readonly itemsSubtotalCents: number;
  readonly discountCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
}

const roundDiv = (numerator: number, denominator: number) =>
  Math.floor((2 * numerator + denominator) / (2 * denominator));

/** Porcentaje con hasta 2 decimales → centésimas de punto (`"7.5"` → 750). */
export function percentToBasisPoints(value: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (match === null) return null;
  const bp = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return bp <= 10_000 ? bp : null;
}

/** IGV incluido en un monto con IGV (0 si no es gravado). */
export function taxIncluded(totalCents: number, category: TaxCategory, igvBasisPoints: number): number {
  if (category !== 'gravado' || totalCents === 0) return 0;
  return totalCents - roundDiv(totalCents * 10_000, 10_000 + igvBasisPoints);
}

const invalidLine = (code: string, message: string, details: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

/** Precia las líneas con el catálogo de la caja (422 por SKU no vendible o descuento sobre el tope). */
export function priceSale(input: {
  readonly lines: readonly SaleLineInput[];
  readonly catalog: ReadonlyMap<string, CatalogItem>;
  readonly maxDiscountBasisPoints: number;
  readonly igvBasisPoints: number;
}): Result<{ lines: PricedLine[]; totals: SaleTotals }, DomainError> {
  if (input.lines.length === 0 || input.lines.length > SALE_LIMITS.lines) {
    return err(
      DomainError.validation('pos.invalid_lines', `La venta tiene de 1 a ${SALE_LIMITS.lines} líneas`),
    );
  }
  const seen = new Set<string>();
  const lines: PricedLine[] = [];
  for (const [index, line] of input.lines.entries()) {
    if (seen.has(line.variantId)) {
      return invalidLine('pos.duplicate_line', 'El SKU está dos veces: suma la cantidad', { index });
    }
    seen.add(line.variantId);
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > SALE_LIMITS.quantity) {
      return invalidLine('pos.invalid_quantity', `La cantidad es un entero de 1 a ${SALE_LIMITS.quantity}`, {
        index,
      });
    }
    const item = input.catalog.get(line.variantId);
    if (item === undefined || !item.sellable) {
      return invalidLine('pos.variant_not_sellable', 'El producto no existe o no se vende', {
        index,
        variantId: line.variantId,
      });
    }
    if (item.unitPriceCents === null || item.unitPriceCents <= 0) {
      return invalidLine('pos.variant_without_price', `${item.sku} no tiene precio vigente`, {
        index,
        sku: item.sku,
      });
    }
    const discountBp = line.discountPercent === null ? 0 : percentToBasisPoints(line.discountPercent);
    if (discountBp === null) {
      return invalidLine('pos.invalid_discount', 'El descuento es un % de 0 a 100 con hasta 2 decimales', {
        index,
      });
    }
    if (discountBp > input.maxDiscountBasisPoints) {
      return err(
        DomainError.businessRule(
          'pos.discount_exceeds_policy',
          `El descuento máximo en caja es ${input.maxDiscountBasisPoints / 100} %`,
          { index, maxDiscountPercent: input.maxDiscountBasisPoints / 100 },
        ),
      );
    }
    const gross = item.unitPriceCents * line.quantity;
    const discount = roundDiv(gross * discountBp, 10_000);
    const total = gross - discount;
    if (total <= 0) {
      return invalidLine('pos.invalid_discount', 'Una línea no puede quedar en cero', { index });
    }
    lines.push({
      variantId: item.variantId,
      sku: item.sku,
      description: item.description.slice(0, 250),
      quantity: line.quantity,
      unitPriceCents: item.unitPriceCents,
      discountCents: discount,
      totalCents: total,
      taxCategory: item.taxCategory,
      taxCents: taxIncluded(total, item.taxCategory, input.igvBasisPoints),
    });
  }
  const sum = (pick: (line: PricedLine) => number) => lines.reduce((acc, line) => acc + pick(line), 0);
  const totals: SaleTotals = {
    itemsSubtotalCents: sum((line) => line.unitPriceCents * line.quantity),
    discountCents: sum((line) => line.discountCents),
    taxCents: sum((line) => line.taxCents),
    totalCents: sum((line) => line.totalCents),
  };
  if (totals.totalCents > MAX_CENTS) {
    return err(DomainError.validation('pos.invalid_lines', 'El total de la venta es demasiado alto'));
  }
  return ok({ lines, totals });
}

// ─── Comprador ──────────────────────────────────────────────────────────────

export interface BuyerInput {
  readonly documentType: IdentityDocumentType;
  readonly documentNumber: string;
  readonly name: string;
  readonly fiscalAddress: string | null;
  readonly email: string | null;
  readonly phone: string | null;
}

export interface SaleBuyer {
  readonly documentType: IdentityDocumentType;
  readonly documentNumber: string;
  readonly name: string;
  readonly fiscalAddress: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  /** «CLIENTES VARIOS»: no se registra como cliente. */
  readonly anonymous: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Factura: RUC y domicilio fiscal. Boleta desde el umbral (en céntimos): comprador identificado;
 * debajo puede ir sin documento (`ANONYMOUS_BUYER`). Sin umbral vigente, siempre identificado.
 */
export function checkBuyer(input: {
  readonly invoiceKind: InvoiceKind;
  readonly buyer: BuyerInput | null;
  readonly totalCents: number;
  readonly identificationThresholdCents: number | null;
}): Result<SaleBuyer, DomainError> {
  const { buyer } = input;
  if (buyer === null) {
    if (input.invoiceKind === 'factura') {
      return err(DomainError.validation('pos.buyer_required', 'La factura necesita el RUC del cliente'));
    }
    const threshold = input.identificationThresholdCents;
    if (threshold === null || input.totalCents >= threshold) {
      return err(
        DomainError.validation(
          'pos.buyer_required',
          'Una boleta de este monto identifica al comprador con su documento',
          { thresholdCents: threshold },
        ),
      );
    }
    return ok({ ...ANONYMOUS_BUYER, fiscalAddress: null, email: null, phone: null, anonymous: true });
  }
  const document = IdentityDocument.create(buyer.documentType, buyer.documentNumber);
  if (!document.ok) return document;
  const name = buyer.name.trim();
  if (name.length < 2 || name.length > 200) {
    return err(DomainError.validation('pos.invalid_buyer', 'El nombre tiene de 2 a 200 caracteres'));
  }
  const fiscalAddress = buyer.fiscalAddress?.trim() || null;
  if (fiscalAddress !== null && fiscalAddress.length > 250) {
    return err(DomainError.validation('pos.invalid_buyer', 'El domicilio admite hasta 250 caracteres'));
  }
  if (input.invoiceKind === 'factura' && (document.value.type !== 'ruc' || fiscalAddress === null)) {
    return err(
      DomainError.validation('pos.buyer_required', 'La factura necesita el RUC y el domicilio fiscal'),
    );
  }
  const email = buyer.email?.trim().toLowerCase() || null;
  if (email !== null && (email.length > 254 || !EMAIL.test(email))) {
    return err(DomainError.validation('pos.invalid_buyer', 'El correo no es válido'));
  }
  const phone = buyer.phone?.trim() || null;
  if (phone !== null && !/^\+?[0-9 ]{6,20}$/.test(phone)) {
    return err(DomainError.validation('pos.invalid_buyer', 'El teléfono no es válido'));
  }
  return ok({
    documentType: document.value.type,
    documentNumber: document.value.number,
    name,
    fiscalAddress,
    email,
    phone,
    anonymous: false,
  });
}

// ─── Pagos ──────────────────────────────────────────────────────────────────

export interface PaymentInput {
  readonly medium: PaymentMedium;
  readonly provider: string | null;
  readonly amountCents: number;
  /** Efectivo recibido (solo efectivo; por defecto, el monto). */
  readonly tenderedCents: number | null;
  readonly operationNumber: string | null;
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
}

export interface SalePayment {
  readonly lineNumber: number;
  readonly medium: PaymentMedium;
  readonly provider: string | null;
  readonly amountCents: number;
  readonly tenderedCents: number | null;
  readonly operationNumber: string | null;
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
}

const OPERATION = /^[A-Za-z0-9-]{1,40}$/;

const invalidPayment = (message: string, index: number) =>
  err(DomainError.validation('pos.invalid_payment', message, { index }));

/** Pagos que suman el total; un solo pago en efectivo, que puede recibir más y dar vuelto. */
export function checkPayments(
  payments: readonly PaymentInput[],
  totalCents: number,
): Result<{ payments: SalePayment[]; changeCents: number }, DomainError> {
  if (payments.length === 0 || payments.length > SALE_LIMITS.payments) {
    return err(
      DomainError.validation('pos.invalid_payment', `Indica de 1 a ${SALE_LIMITS.payments} pagos`, {}),
    );
  }
  const result: SalePayment[] = [];
  const operations = new Set<string>();
  let change = 0;
  for (const [index, payment] of payments.entries()) {
    if (!PAYMENT_MEDIUMS.includes(payment.medium)) {
      return invalidPayment('El medio es cash, card o wallet', index);
    }
    if (!Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0) {
      return invalidPayment('El monto es un entero de céntimos mayor que 0', index);
    }
    if (payment.medium === 'cash') {
      if (result.some((other) => other.medium === 'cash')) {
        return invalidPayment('Junta el efectivo en un solo pago', index);
      }
      const tendered = payment.tenderedCents ?? payment.amountCents;
      if (!Number.isSafeInteger(tendered) || tendered < payment.amountCents || tendered > MAX_CENTS) {
        return invalidPayment('Lo recibido no puede ser menor que el monto', index);
      }
      change = tendered - payment.amountCents;
      result.push({
        lineNumber: index + 1,
        medium: 'cash',
        provider: null,
        amountCents: payment.amountCents,
        tenderedCents: tendered,
        operationNumber: null,
        cardBrand: null,
        cardLast4: null,
      });
      continue;
    }
    const providers: readonly string[] = payment.medium === 'card' ? CARD_ACQUIRERS : WALLET_PROVIDERS;
    if (payment.provider === null || !providers.includes(payment.provider)) {
      return invalidPayment(`El adquirente es ${providers.join(' o ')}`, index);
    }
    const operation = payment.operationNumber?.trim() ?? '';
    if (!OPERATION.test(operation)) {
      return invalidPayment('Indica el número de operación (letras, dígitos o guiones, hasta 40)', index);
    }
    const key = `${payment.provider}:${operation}`;
    if (operations.has(key)) return invalidPayment('El número de operación está repetido', index);
    operations.add(key);
    if (payment.medium !== 'card' && (payment.cardBrand !== null || payment.cardLast4 !== null)) {
      return invalidPayment('La marca y los 4 dígitos son solo de tarjeta', index);
    }
    const brand = payment.cardBrand?.trim() || null;
    if (brand !== null && brand.length > 20)
      return invalidPayment('La marca admite hasta 20 caracteres', index);
    if (payment.cardLast4 !== null && !/^\d{4}$/.test(payment.cardLast4)) {
      return invalidPayment('Los últimos 4 dígitos son 4 números', index);
    }
    result.push({
      lineNumber: index + 1,
      medium: payment.medium,
      provider: payment.provider,
      amountCents: payment.amountCents,
      tenderedCents: null,
      operationNumber: operation,
      cardBrand: brand,
      cardLast4: payment.cardLast4,
    });
  }
  const paid = result.reduce((sum, payment) => sum + payment.amountCents, 0);
  if (paid !== totalCents) {
    return err(
      DomainError.validation('pos.payments_mismatch', 'Los pagos no suman el total de la venta', {
        totalCents,
        paidCents: paid,
      }),
    );
  }
  return ok({ payments: result, changeCents: change });
}

export function saleNumber(sequence: number | bigint): string {
  return `POS-${String(sequence).padStart(6, '0')}`;
}
