import { AggregateRoot, DomainError, err, ok, type DomainEvent, type Result } from '@commerce/kernel';
import { type Currency } from '@commerce/peru';
import { type TaxCategory } from './product';

/**
 * El precio tachado debe haberse cobrado realmente (doc 01 §5.1, doc 10): se acepta solo si
 * no supera el mayor precio vigente en esta ventana. Indecopi no fija un plazo; 30 días es una
 * política prudente y se puede mover a `business_policies` si el negocio lo pide.
 */
export const COMPARE_AT_LOOKBACK_DAYS = 30;
const DAY_MS = 86_400_000;

/** Tramo del historial de precios (`price_history`). `validTo` nulo = vigente. */
export interface PricePeriod {
  readonly priceCents: number;
  readonly compareAtPriceCents: number | null;
  readonly validFrom: Date;
  readonly validTo: Date | null;
}

export interface VariantPriceProps {
  readonly variantId: string;
  readonly variantStatus: 'active' | 'inactive' | 'archived';
  readonly taxCategory: TaxCategory;
  readonly priceListId: string;
  readonly priceListCode: string;
  readonly currency: Currency;
  priceCents: number | null;
  compareAtPriceCents: number | null;
  minimumPriceCents: number | null;
  /** Tramos que se cruzan con la ventana del precio tachado (incluye el vigente). */
  readonly recentHistory: readonly PricePeriod[];
  /** Versión de la variante: serializa los cambios de precio y ordena `PriceChanged`. */
  readonly variantVersion: number;
}

export interface PriceChange {
  readonly priceCents: number;
  readonly compareAtPriceCents: number | null;
  readonly minimumPriceCents: number | null;
  readonly reason: string | null;
  readonly changedBy: string;
  readonly at: Date;
}

export class VariantPriceChanged implements DomainEvent {
  readonly eventType = 'VariantPriceChanged';
  constructor(
    readonly aggregateId: string,
    readonly occurredAt: Date,
    readonly change: PriceChange,
  ) {}
}

/**
 * Precio de venta de una variante en una lista (la `DEFAULT` en el MVP), **con IGV incluido**.
 * Cada cambio cierra el tramo vigente del historial y abre otro: prueba ante Indecopi.
 */
export class VariantPrice extends AggregateRoot {
  private pending: PriceChange | null = null;

  private constructor(private props: VariantPriceProps) {
    super(props.variantId);
  }

  static restore(props: VariantPriceProps): VariantPrice {
    return new VariantPrice({ ...props });
  }

  get variantId(): string {
    return this.props.variantId;
  }

  get priceCents(): number | null {
    return this.props.priceCents;
  }

  /** Cambio pendiente de guardar (para el repositorio). */
  get pendingChange(): PriceChange | null {
    return this.pending;
  }

  /** Versión que tendrá la variante tras guardar el cambio. */
  get nextVersion(): number {
    return this.props.variantVersion + 1;
  }

  snapshot(): Readonly<VariantPriceProps> {
    return { ...this.props };
  }

  /** Devuelve `false` si el precio ya era ese (no se registra nada). */
  change(input: Omit<PriceChange, 'reason'> & { reason?: string | null }): Result<boolean, DomainError> {
    if (this.props.variantStatus === 'archived') {
      return err(
        DomainError.businessRule(
          'products.variant_archived',
          'La variante está archivada; no se le cambia el precio',
          {
            variantId: this.props.variantId,
          },
        ),
      );
    }
    const { priceCents, compareAtPriceCents, minimumPriceCents } = input;
    if (!isPositiveCents(priceCents)) {
      return err(
        DomainError.validation('products.invalid_price', 'El precio debe ser un entero positivo de céntimos'),
      );
    }
    if (
      minimumPriceCents !== null &&
      (!isNonNegativeCents(minimumPriceCents) || minimumPriceCents > priceCents)
    ) {
      return err(
        DomainError.validation(
          'products.invalid_minimum_price',
          'El precio mínimo debe estar entre 0 y el precio de venta',
          {
            priceCents,
            minimumPriceCents,
          },
        ),
      );
    }
    if (compareAtPriceCents !== null) {
      if (!isPositiveCents(compareAtPriceCents) || compareAtPriceCents <= priceCents) {
        return err(
          DomainError.validation(
            'products.invalid_compare_at_price',
            'El precio tachado debe ser mayor que el precio de venta',
            {
              priceCents,
              compareAtPriceCents,
            },
          ),
        );
      }
      const highest = this.highestRecentPrice(input.at);
      if (highest === null || compareAtPriceCents > highest) {
        return err(
          DomainError.businessRule(
            'products.compare_at_not_charged',
            `El precio tachado debe haberse cobrado en los últimos ${COMPARE_AT_LOOKBACK_DAYS} días`,
            { compareAtPriceCents, highestRecentPriceCents: highest, lookbackDays: COMPARE_AT_LOOKBACK_DAYS },
          ),
        );
      }
    }
    if (
      priceCents === this.props.priceCents &&
      compareAtPriceCents === this.props.compareAtPriceCents &&
      minimumPriceCents === this.props.minimumPriceCents
    ) {
      return ok(false);
    }

    const reason = input.reason?.trim() || null;
    if (reason !== null && reason.length > 250) {
      return err(
        DomainError.validation('products.invalid_price_reason', 'El motivo admite hasta 250 caracteres'),
      );
    }
    this.props = { ...this.props, priceCents, compareAtPriceCents, minimumPriceCents };
    this.pending = {
      priceCents,
      compareAtPriceCents,
      minimumPriceCents,
      reason,
      changedBy: input.changedBy,
      at: input.at,
    };
    this.record(new VariantPriceChanged(this.props.variantId, input.at, this.pending));
    return ok(true);
  }

  /** Mayor precio vigente en algún momento de la ventana (null si nunca tuvo precio). */
  private highestRecentPrice(now: Date): number | null {
    const windowStart = now.getTime() - COMPARE_AT_LOOKBACK_DAYS * DAY_MS;
    const prices = this.props.recentHistory
      .filter((period) => period.validTo === null || period.validTo.getTime() >= windowStart)
      .map((period) => period.priceCents);
    return prices.length === 0 ? null : Math.max(...prices);
  }
}

function isPositiveCents(cents: number): boolean {
  return Number.isSafeInteger(cents) && cents > 0;
}

function isNonNegativeCents(cents: number): boolean {
  return Number.isSafeInteger(cents) && cents >= 0;
}
