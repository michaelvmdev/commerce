import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Pasarelas y adquirentes que liquidan cobros: Culqi (la tienda) y los de la tienda física (doc 19:
 * tarjeta en el terminal de Niubiz o Izipay, Yape y Plin).
 */
export const PAYMENT_GATEWAYS = ['culqi', 'niubiz', 'izipay', 'yape', 'plin'] as const;

/**
 * Quién liquida el cobro: una pasarela (`culqi`) o un marketplace (el código de su cuenta en
 * minúsculas, `fal`; doc 18 §6).
 */
export type PspProvider = string;

export const isPspProvider = (value: string): boolean => /^[a-z][a-z0-9]{1,19}$/.test(value);

/** Deudor de la cuenta por cobrar según quién liquida. */
export const debtorKindOf = (provider: PspProvider): 'psp' | 'marketplace' =>
  (PAYMENT_GATEWAYS as readonly string[]).includes(provider) ? 'psp' : 'marketplace';

export type ReceivableStatus = 'open' | 'partially_paid' | 'paid' | 'cancelled';

/**
 * Lo que la pasarela devolvió al cliente sobre el cargo: reembolso, contracargo o la **reversión**
 * de un contracargo ganado (resta de lo acreditado: la pasarela vuelve a deber ese monto).
 */
export type CreditKind = 'refund' | 'chargeback' | 'reversal';

/** Id externo del contracargo que informó la tienda (los de una liquidación empiezan con la pasarela). */
export const disputeExternalId = (disputeId: string) => `dispute:${disputeId}`;

export interface ReceivableCredit {
  readonly id: string;
  readonly kind: CreditKind;
  /**
   * Id del reembolso en la tienda; `dispute:<id>` en un contracargo informado por la tienda (y su
   * reversión); `<pasarela>:<liquidación>:<cargo>` en uno que solo trajo la liquidación.
   */
  readonly externalId: string;
  /** Devolución de la tienda que originó el reembolso (null: manual o por cancelación). */
  readonly returnExternalId: string | null;
  readonly amountCents: number;
  readonly occurredAt: Date;
}

export interface PspReceivableProps {
  readonly id: string;
  readonly provider: PspProvider;
  readonly chargeId: string;
  /** Pedido de venta del cargo; null si el pedido aún no existía al registrar el cobro. */
  readonly salesOrderId: string | null;
  readonly currency: string;
  /** Lo cobrado al cliente (con IGV). */
  readonly totalCents: number;
  /** Comisión que informó la pasarela al cobrar; la real llega en la liquidación. */
  readonly estimatedFeeCents: number | null;
  readonly chargedAt: Date;
  /** Reembolsos y contracargos. */
  readonly creditedCents: number;
  /** Lo que la pasarela ya liquidó del cargo (bruto, neto de lo que descontó). */
  readonly paidCents: number;
  /** Alguna liquidación ya incluyó el cargo. */
  readonly chargeSettled: boolean;
  readonly credits: readonly ReceivableCredit[];
  readonly createdAt: Date;
  readonly version: number;
}

export interface ChargeInput {
  readonly provider: PspProvider;
  readonly chargeId: string;
  readonly salesOrderId: string | null;
  readonly currency: string;
  readonly amountCents: number;
  readonly feeCents: number | null;
  readonly chargedAt: Date;
}

export interface CreditInput {
  readonly id: string;
  readonly kind: CreditKind;
  readonly externalId: string;
  readonly returnExternalId: string | null;
  readonly amountCents: number;
  readonly occurredAt: Date;
}

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

const isCents = (value: number) => Number.isInteger(value) && value >= 0;

/**
 * Cuenta por cobrar a la pasarela por un cargo (doc 15 §6.1 y §8.3): Culqi nos debe lo cobrado al
 * cliente hasta que lo liquida. Los reembolsos y contracargos bajan lo que debe; la liquidación lo
 * paga (el cargo suma, un reembolso o contracargo descontado resta). El saldo puede quedar negativo
 * cuando Culqi aún debe descontarnos un reembolso de un cargo ya liquidado.
 */
export class PspReceivable {
  private constructor(private props: PspReceivableProps) {}

  static rehydrate(props: PspReceivableProps): PspReceivable {
    return new PspReceivable(props);
  }

  static fromCharge(id: string, charge: ChargeInput, now: Date): Result<PspReceivable, DomainError> {
    if (charge.chargeId.trim() === '') {
      return invalid('receivables.invalid_charge', 'El cargo no tiene id');
    }
    if (!isPspProvider(charge.provider)) {
      return invalid('receivables.invalid_provider', 'El proveedor del cobro no es válido', {
        provider: charge.provider,
      });
    }
    if (!isCents(charge.amountCents) || charge.amountCents === 0) {
      return invalid('receivables.invalid_charge', 'El monto del cargo debe ser mayor que cero');
    }
    if (charge.feeCents !== null && (!isCents(charge.feeCents) || charge.feeCents > charge.amountCents)) {
      return invalid('receivables.invalid_charge', 'La comisión del cargo no es válida');
    }
    return ok(
      new PspReceivable({
        id,
        provider: charge.provider,
        chargeId: charge.chargeId,
        salesOrderId: charge.salesOrderId,
        currency: charge.currency,
        totalCents: charge.amountCents,
        estimatedFeeCents: charge.feeCents,
        chargedAt: charge.chargedAt,
        creditedCents: 0,
        paidCents: 0,
        chargeSettled: false,
        credits: [],
        createdAt: now,
        version: 0,
      }),
    );
  }

  get id(): string {
    return this.props.id;
  }

  get version(): number {
    return this.props.version;
  }

  /** Total − acreditado − pagado. Negativo: la pasarela debe descontarnos algo. */
  get balanceCents(): number {
    return this.props.totalCents - this.props.creditedCents - this.props.paidCents;
  }

  get status(): ReceivableStatus {
    const balance = this.balanceCents;
    if (balance === 0) return this.props.paidCents === 0 ? 'cancelled' : 'paid';
    return this.props.paidCents === 0 ? 'open' : 'partially_paid';
  }

  hasCredit(kind: CreditKind, externalId: string): boolean {
    return this.props.credits.some((credit) => credit.kind === kind && credit.externalId === externalId);
  }

  /** Reembolso o contracargo: nunca más de lo que queda del cargo. */
  credit(input: CreditInput): Result<ReceivableCredit, DomainError> {
    if (input.kind === 'reversal') throw new Error('Una reversión se registra con reverseChargeback');
    if (!isCents(input.amountCents) || input.amountCents === 0) {
      return invalid('receivables.invalid_credit', 'El monto devuelto debe ser mayor que cero');
    }
    if (this.hasCredit(input.kind, input.externalId)) {
      return err(DomainError.conflict('receivables.credit_exists', 'Esa devolución ya está registrada'));
    }
    const available = this.props.totalCents - this.props.creditedCents;
    if (input.amountCents > available) {
      return invalid('receivables.credit_exceeds_charge', 'Se devolvió más de lo que queda del cargo', {
        chargeId: this.props.chargeId,
        availableCents: available,
        amountCents: input.amountCents,
      });
    }
    const credit: ReceivableCredit = { ...input };
    this.props = {
      ...this.props,
      creditedCents: this.props.creditedCents + input.amountCents,
      credits: [...this.props.credits, credit],
    };
    return ok(credit);
  }

  /**
   * Contracargo ganado (`DisputeResolved` con `won`): la pasarela devuelve lo que retuvo. Se anota
   * una reversión por el monto del contracargo, que baja lo acreditado.
   */
  reverseChargeback(input: {
    readonly id: string;
    readonly disputeId: string;
    readonly occurredAt: Date;
  }): Result<ReceivableCredit, DomainError> {
    const externalId = disputeExternalId(input.disputeId);
    const chargeback = this.props.credits.find((c) => c.kind === 'chargeback' && c.externalId === externalId);
    if (chargeback === undefined) {
      return err(
        DomainError.conflict(
          'receivables.chargeback_not_found',
          'Aún no llega el contracargo que se resolvió',
        ),
      );
    }
    if (this.hasCredit('reversal', externalId)) {
      return err(DomainError.conflict('receivables.credit_exists', 'Ese contracargo ya se revirtió'));
    }
    const credit: ReceivableCredit = {
      id: input.id,
      kind: 'reversal',
      externalId,
      returnExternalId: null,
      amountCents: chargeback.amountCents,
      occurredAt: input.occurredAt,
    };
    this.props = {
      ...this.props,
      creditedCents: this.props.creditedCents - chargeback.amountCents,
      credits: [...this.props.credits, credit],
    };
    return ok(credit);
  }

  /** Lo que la tienda informó como contracargo y sigue vigente (no revertido). */
  informedChargebackCents(): number {
    const sum = (kind: CreditKind) =>
      this.props.credits
        .filter((c) => c.kind === kind && c.externalId.startsWith('dispute:'))
        .reduce((total, c) => total + c.amountCents, 0);
    return sum('chargeback') - sum('reversal');
  }

  /** La liquidación incluye el cargo: la pasarela paga lo cobrado (la comisión es un gasto aparte). */
  settleCharge(amountCents: number): Result<void, DomainError> {
    if (this.props.chargeSettled) {
      return err(DomainError.conflict('receivables.already_settled', 'El cargo ya se liquidó'));
    }
    if (amountCents !== this.props.totalCents) {
      return invalid('receivables.amount_mismatch', 'El monto liquidado no es el del cargo', {
        expectedCents: this.props.totalCents,
        settledCents: amountCents,
      });
    }
    this.props = { ...this.props, paidCents: this.props.paidCents + amountCents, chargeSettled: true };
    return ok(undefined);
  }

  /**
   * La liquidación descuenta un reembolso o contracargo ya acreditado de un cargo que pagó antes
   * (o en la misma liquidación): baja lo pagado.
   */
  settleDeduction(amountCents: number): Result<void, DomainError> {
    if (!isCents(amountCents) || amountCents === 0) {
      return invalid('receivables.invalid_deduction', 'El monto descontado debe ser mayor que cero');
    }
    if (amountCents > this.props.paidCents) {
      return invalid('receivables.deduction_before_charge', 'Se descontó más de lo liquidado del cargo', {
        paidCents: this.props.paidCents,
        amountCents,
      });
    }
    if (this.balanceCents + amountCents > 0) {
      return invalid('receivables.deduction_not_credited', 'Se descontó algo que la tienda no devolvió', {
        pendingCents: -this.balanceCents,
        amountCents,
      });
    }
    this.props = { ...this.props, paidCents: this.props.paidCents - amountCents };
    return ok(undefined);
  }

  /** El pedido de venta llegó después del cobro. */
  linkSalesOrder(salesOrderId: string): void {
    if (this.props.salesOrderId === null) this.props = { ...this.props, salesOrderId };
  }

  persistedAs(version: number): void {
    this.props = { ...this.props, version };
  }

  snapshot(): PspReceivableProps & { readonly balanceCents: number; readonly status: ReceivableStatus } {
    return { ...this.props, balanceCents: this.balanceCents, status: this.status };
  }
}
