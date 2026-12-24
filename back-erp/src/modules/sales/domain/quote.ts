import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { type TaxCategory } from './sales-order';

/**
 * Cotización (proforma) B2B (doc 15 §3): cliente, líneas con precio de lista **con IGV**, descuento
 * por línea, condiciones y validez. Estados:
 *
 * ```
 * draft ──send──► pending_approval ──aprobada──► sent ──accept──► accepted (pedido de venta)
 *   ▲                    │ rechazada/retirada        ├──reject──► rejected
 *   └────────────────────┘                           └─(vence)──► expired
 * ```
 *
 * Al enviarla se pide la aprobación `sales_discount` con el **mayor % de descuento** de sus líneas
 * (la semilla: ≥ 15 % lo aprueba `manager`/`admin`); si alguna queda **bajo el precio mínimo**, el
 * descuento se informa como desconocido (`null`), que el motor cuenta como alto. Sin política
 * aplicable, pasa directo a `sent`. Solo el borrador se edita.
 */

export const QUOTE_STATUSES = [
  'draft',
  'pending_approval',
  'sent',
  'accepted',
  'rejected',
  'expired',
] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const QUOTE_LIMITS = {
  lines: 100,
  maxQuantity: 1_000_000,
  maxValidityDays: 90,
  defaultValidityDays: 15,
  terms: 2_000,
  description: 250,
  reason: 250,
} as const;

/** Precio vigente de un SKU para el cliente (lista acordada o la `DEFAULT`). */
export interface PricedVariant {
  readonly variantId: string;
  readonly sku: string;
  readonly name: string;
  readonly taxCategory: TaxCategory;
  /** Con IGV, para la cantidad pedida. null si no tiene precio. */
  readonly listUnitPriceCents: number | null;
  readonly minimumUnitPriceCents: number | null;
  readonly sellable: boolean;
}

export interface QuoteLineInput {
  readonly variantId: string;
  readonly quantity: number;
  /** 0 a 100, hasta 2 decimales. */
  readonly discountPercent: number;
  readonly description?: string | null;
}

export interface QuoteLine {
  readonly id: string;
  readonly lineNumber: number;
  readonly variantId: string;
  readonly sku: string;
  readonly description: string;
  readonly quantity: number;
  readonly listUnitPriceCents: number;
  /** Descuento en puntos básicos (1 550 = 15,50 %). */
  readonly discountBasisPoints: number;
  /** Con IGV, tras el descuento. */
  readonly unitPriceCents: number;
  readonly totalCents: number;
  readonly taxCategory: TaxCategory;
  readonly taxCents: number;
  readonly belowMinimum: boolean;
}

export interface QuoteTotals {
  /** Precio de lista × cantidad. */
  readonly subtotalCents: number;
  readonly discountCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
}

export interface QuoteProps {
  readonly id: string;
  readonly number: string;
  readonly customerId: string;
  readonly priceListId: string | null;
  readonly status: QuoteStatus;
  readonly currency: 'PEN';
  readonly validUntil: IsoDate;
  readonly terms: string | null;
  readonly salesRepUserId: string | null;
  readonly approvalRequestId: string | null;
  /** Motivo del último rechazo (interno o del cliente) o de la vuelta a borrador. */
  readonly statusReason: string | null;
  readonly convertedSalesOrderId: string | null;
  readonly lines: readonly QuoteLine[];
  readonly totals: QuoteTotals;
  readonly version: number;
}

export interface QuoteDraftInput {
  readonly lines: readonly QuoteLineInput[];
  readonly lineIds: readonly string[];
  readonly prices: ReadonlyMap<string, PricedVariant>;
  readonly validUntil: IsoDate | null;
  readonly today: IsoDate;
  readonly terms: string | null;
  /** Tasa del IGV vigente en puntos básicos (1 800 = 18 %). */
  readonly igvBasisPoints: number;
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Suma días a una fecha ISO (UTC, sin horas). */
export function addDays(date: IsoDate, days: number): IsoDate {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** División entera con redondeo mitad arriba (montos no negativos). */
const roundDiv = (numerator: number, denominator: number): number =>
  Math.floor((2 * numerator + denominator) / (2 * denominator));

/** IGV incluido en un total con IGV (0 si no es gravado). */
export function taxIncluded(totalCents: number, category: TaxCategory, igvBasisPoints: number): number {
  if (category !== 'gravado' || totalCents === 0) return 0;
  return totalCents - roundDiv(totalCents * 10_000, 10_000 + igvBasisPoints);
}

function toBasisPoints(percent: number): number | null {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  const bp = Math.round(percent * 100);
  return Math.abs(bp - percent * 100) > 1e-6 ? null : bp;
}

function priceLines(input: QuoteDraftInput): Result<QuoteLine[], DomainError> {
  if (input.lines.length === 0 || input.lines.length > QUOTE_LIMITS.lines)
    return invalid('sales.invalid_quote', 'La cotización debe tener de 1 a 100 líneas', { field: 'lines' });
  const seen = new Set<string>();
  const lines: QuoteLine[] = [];
  for (const [index, line] of input.lines.entries()) {
    if (seen.has(line.variantId))
      return invalid('sales.invalid_quote', 'Un SKU aparece dos veces: junta las cantidades', { index });
    seen.add(line.variantId);
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > QUOTE_LIMITS.maxQuantity)
      return invalid('sales.invalid_quote', 'La cantidad debe ser un entero de 1 a 1 000 000', { index });
    const bp = toBasisPoints(line.discountPercent);
    if (bp === null)
      return invalid('sales.invalid_quote', 'El descuento va de 0 a 100 % con hasta 2 decimales', { index });
    const price = input.prices.get(line.variantId);
    if (price === undefined || !price.sellable)
      return err(
        DomainError.validation('sales.variant_not_sellable', 'El SKU no existe o no está a la venta', {
          index,
          variantId: line.variantId,
        }),
      );
    if (price.listUnitPriceCents === null)
      return err(
        DomainError.businessRule('sales.variant_without_price', 'El SKU no tiene precio vigente', {
          index,
          sku: price.sku,
        }),
      );
    const description = (line.description?.trim() || price.name).slice(0, QUOTE_LIMITS.description);
    const unitPriceCents = price.listUnitPriceCents - roundDiv(price.listUnitPriceCents * bp, 10_000);
    const totalCents = unitPriceCents * line.quantity;
    const id = input.lineIds[index];
    if (id === undefined) throw new Error('Faltan ids para las líneas de la cotización');
    lines.push({
      id,
      lineNumber: index + 1,
      variantId: price.variantId,
      sku: price.sku,
      description,
      quantity: line.quantity,
      listUnitPriceCents: price.listUnitPriceCents,
      discountBasisPoints: bp,
      unitPriceCents,
      totalCents,
      taxCategory: price.taxCategory,
      taxCents: taxIncluded(totalCents, price.taxCategory, input.igvBasisPoints),
      belowMinimum: price.minimumUnitPriceCents !== null && unitPriceCents < price.minimumUnitPriceCents,
    });
  }
  return ok(lines);
}

function validity(input: QuoteDraftInput): Result<IsoDate, DomainError> {
  const validUntil = input.validUntil ?? addDays(input.today, QUOTE_LIMITS.defaultValidityDays);
  if (
    !ISO.test(validUntil) ||
    validUntil < input.today ||
    validUntil > addDays(input.today, QUOTE_LIMITS.maxValidityDays)
  )
    return invalid('sales.invalid_quote', 'La validez debe ser una fecha entre hoy y 90 días', {
      field: 'validUntil',
    });
  return ok(validUntil);
}

function termsOf(terms: string | null): Result<string | null, DomainError> {
  const value = terms?.trim() ?? '';
  if (value.length > QUOTE_LIMITS.terms)
    return invalid('sales.invalid_quote', 'Las condiciones admiten hasta 2 000 caracteres', {
      field: 'terms',
    });
  return ok(value.length === 0 ? null : value);
}

function totalsOf(lines: readonly QuoteLine[]): QuoteTotals {
  const subtotalCents = lines.reduce((sum, line) => sum + line.listUnitPriceCents * line.quantity, 0);
  const totalCents = lines.reduce((sum, line) => sum + line.totalCents, 0);
  return {
    subtotalCents,
    discountCents: subtotalCents - totalCents,
    taxCents: lines.reduce((sum, line) => sum + line.taxCents, 0),
    totalCents,
  };
}

const statusConflict = (status: QuoteStatus, action: string) =>
  err(
    DomainError.conflict(
      'sales.invalid_quote_status',
      `No se puede ${action} una cotización en estado ${status}`,
      {
        status,
      },
    ),
  );

export class Quote {
  private constructor(private props: QuoteProps) {}

  static restore(props: QuoteProps): Quote {
    return new Quote(props);
  }

  static create(
    input: QuoteDraftInput & {
      id: string;
      number: string;
      customerId: string;
      priceListId: string | null;
      salesRepUserId: string | null;
    },
  ): Result<Quote, DomainError> {
    const lines = priceLines(input);
    if (!lines.ok) return lines;
    const validUntil = validity(input);
    if (!validUntil.ok) return validUntil;
    const terms = termsOf(input.terms);
    if (!terms.ok) return terms;
    return ok(
      new Quote({
        id: input.id,
        number: input.number,
        customerId: input.customerId,
        priceListId: input.priceListId,
        status: 'draft',
        currency: 'PEN',
        validUntil: validUntil.value,
        terms: terms.value,
        salesRepUserId: input.salesRepUserId,
        approvalRequestId: null,
        statusReason: null,
        convertedSalesOrderId: null,
        lines: lines.value,
        totals: totalsOf(lines.value),
        version: 0,
      }),
    );
  }

  get id(): string {
    return this.props.id;
  }

  get status(): QuoteStatus {
    return this.props.status;
  }

  get version(): number {
    return this.props.version;
  }

  snapshot(): QuoteProps {
    return this.props;
  }

  /** Enviada y ya pasó su validez: se ve como vencida aunque nadie la haya marcado. */
  effectiveStatus(today: IsoDate): QuoteStatus {
    return this.props.status === 'sent' && this.props.validUntil < today ? 'expired' : this.props.status;
  }

  /** Lo que mira el motor de aprobaciones: el mayor descuento, o null si alguna línea perfora el mínimo. */
  approvalFacts(): { discountPercent: number | null; amountCents: number; belowMinimum: boolean } {
    const belowMinimum = this.props.lines.some((line) => line.belowMinimum);
    const maxBp = Math.max(0, ...this.props.lines.map((line) => line.discountBasisPoints));
    return {
      discountPercent: belowMinimum ? null : maxBp / 100,
      amountCents: this.props.totals.totalCents,
      belowMinimum,
    };
  }

  edit(input: QuoteDraftInput): Result<void, DomainError> {
    if (this.props.status !== 'draft') return statusConflict(this.props.status, 'editar');
    const lines = priceLines(input);
    if (!lines.ok) return lines;
    const validUntil = validity(input);
    if (!validUntil.ok) return validUntil;
    const terms = termsOf(input.terms);
    if (!terms.ok) return terms;
    this.props = {
      ...this.props,
      lines: lines.value,
      totals: totalsOf(lines.value),
      validUntil: validUntil.value,
      terms: terms.value,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** Enviar: con aprobación pendiente o, si no hace falta, directo a `sent`. */
  submit(approvalRequestId: string, approved: boolean, today: IsoDate): Result<void, DomainError> {
    if (this.props.status !== 'draft') return statusConflict(this.props.status, 'enviar');
    if (this.props.validUntil < today)
      return err(DomainError.businessRule('sales.quote_expired', 'La validez ya pasó: cambia la fecha'));
    this.props = {
      ...this.props,
      status: approved ? 'sent' : 'pending_approval',
      approvalRequestId,
      statusReason: null,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** Se decidió la aprobación de descuento. false si no aplica (otra solicitud u otro estado). */
  resolveApproval(
    approvalRequestId: string,
    outcome: 'approved' | 'rejected' | 'cancelled',
    comment: string | null,
  ): boolean {
    if (this.props.status !== 'pending_approval' || this.props.approvalRequestId !== approvalRequestId)
      return false;
    const label = outcome === 'rejected' ? 'Descuento rechazado' : 'Solicitud retirada';
    this.props = {
      ...this.props,
      status: outcome === 'approved' ? 'sent' : 'draft',
      statusReason:
        outcome === 'approved'
          ? null
          : (comment === null ? label : `${label}: ${comment}`).slice(0, QUOTE_LIMITS.reason),
      version: this.props.version + 1,
    };
    return true;
  }

  /** El cliente la rechazó. */
  reject(reason: string): Result<void, DomainError> {
    if (this.props.status !== 'sent') return statusConflict(this.props.status, 'rechazar');
    const trimmed = reason.trim();
    if (trimmed.length < 3 || trimmed.length > QUOTE_LIMITS.reason)
      return invalid('sales.invalid_reason', 'Indica el motivo (de 3 a 250 caracteres)');
    this.props = {
      ...this.props,
      status: 'rejected',
      statusReason: trimmed,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** El cliente la aceptó dentro de su validez: se convierte en el pedido de venta. */
  accept(salesOrderId: string, today: IsoDate): Result<void, DomainError> {
    if (this.effectiveStatus(today) === 'expired')
      return err(
        DomainError.conflict(
          'sales.quote_expired',
          'La cotización venció: crea otra con los precios de hoy',
          {
            validUntil: this.props.validUntil,
          },
        ),
      );
    if (this.props.status !== 'sent') return statusConflict(this.props.status, 'aceptar');
    this.props = {
      ...this.props,
      status: 'accepted',
      convertedSalesOrderId: salesOrderId,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  /** Vencida: la marca el barrido (o al leerla). false si no correspondía. */
  expire(today: IsoDate): boolean {
    if (this.effectiveStatus(today) !== 'expired' || this.props.status === 'expired') return false;
    this.props = { ...this.props, status: 'expired', version: this.props.version + 1 };
    return true;
  }
}
