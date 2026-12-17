import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { type StaffRef } from '../../inventory/domain/inventory-document';

/** Controles del cierre diario de ventas (doc 15 §10). */
export const CLOSING_CHECKS = [
  'order_without_charge',
  'order_without_invoice',
  'invoice_not_accepted',
  'refund_without_credit_note',
  'charge_not_settled',
  'settlement_item_unmatched',
  'settlement_not_deposited',
  'fee_mismatch',
] as const;
export type ClosingCheck = (typeof CLOSING_CHECKS)[number];

export type ClosingStatus = 'ok' | 'exceptions' | 'closed';

export const CLOSING_LIMITS = { notes: 500, minNotes: 10 } as const;

export interface ClosingException {
  readonly check: ClosingCheck;
  /** Qué documento revisar: `WEB-1001`, `B001-12`, el cargo o la liquidación. */
  readonly reference: string;
  readonly message: string;
  readonly amountCents: number | null;
}

/** Lo que el cierre lee de la BD para una fecha de Lima. */
export interface ClosingFacts {
  /** Pedidos del e-commerce pagados ese día. */
  readonly paidOrders: readonly {
    readonly number: string;
    readonly totalCents: number;
    readonly hasCharge: boolean;
    readonly hasInvoice: boolean;
  }[];
  /** Comprobantes emitidos ese día que SUNAT aún no acepta (o rechazó sin reemplazo, u observó). */
  readonly invoicesNotAccepted: readonly {
    readonly number: string;
    readonly status: string;
    readonly totalCents: number;
  }[];
  /** Reembolsos de ese día. */
  readonly refunds: readonly {
    readonly orderNumber: string | null;
    readonly chargeId: string;
    readonly amountCents: number;
    readonly hasCreditNote: boolean;
  }[];
  /** Cargos cobrados hasta `fecha − plazo de liquidación` con saldo distinto de cero. */
  readonly unsettledCharges: readonly {
    readonly chargeId: string;
    readonly orderNumber: string | null;
    readonly balanceCents: number;
    readonly chargedOn: IsoDate;
  }[];
  readonly unmatchedSettlementItems: readonly {
    readonly settlementExternalId: string;
    readonly chargeId: string;
    readonly kind: string;
    readonly amountCents: number;
    readonly exception: string;
  }[];
  /** Liquidaciones cruzadas hasta `fecha − plazo del depósito` sin depósito. */
  readonly undepositedSettlements: readonly {
    readonly externalId: string;
    readonly settlementDate: IsoDate;
    readonly netCents: number;
  }[];
  /** Cargos liquidados ese día con una comisión distinta de la informada al cobrar. */
  readonly feeMismatches: readonly {
    readonly chargeId: string;
    readonly estimatedFeeCents: number;
    readonly settledFeeCents: number;
  }[];
  /** Totales del día. */
  readonly totals: {
    readonly chargesCents: number;
    readonly refundsCents: number;
    readonly invoicesIssued: number;
    readonly creditNotesIssued: number;
    readonly settlementsNetCents: number;
  };
}

export interface ClosingSummary {
  readonly paidOrders: number;
  readonly salesCents: number;
  readonly chargesCents: number;
  readonly refundsCents: number;
  readonly invoicesIssued: number;
  readonly creditNotesIssued: number;
  readonly settlementsNetCents: number;
  readonly exceptionsByCheck: Partial<Record<ClosingCheck, number>>;
  /** Por qué se cerró con excepciones (null si no hubo). */
  readonly closingNotes: string | null;
}

export interface DailySalesClosingProps {
  readonly date: IsoDate;
  readonly status: ClosingStatus;
  readonly summary: ClosingSummary;
  readonly exceptions: readonly ClosingException[];
  readonly closedBy: StaffRef | null;
  readonly closedAt: Date | null;
  readonly updatedAt: Date;
}

const soles = (cents: number) => `S/ ${(cents / 100).toFixed(2)}`;

/** Arma las excepciones del día a partir de los hechos (puro; doc 15 §10). */
export function evaluateClosing(facts: ClosingFacts): ClosingException[] {
  const exceptions: ClosingException[] = [];
  for (const order of facts.paidOrders) {
    if (!order.hasCharge) {
      exceptions.push({
        check: 'order_without_charge',
        reference: order.number,
        message: 'Pedido pagado sin cobro registrado en la pasarela',
        amountCents: order.totalCents,
      });
    }
    if (!order.hasInvoice) {
      exceptions.push({
        check: 'order_without_invoice',
        reference: order.number,
        message: 'Pedido pagado sin boleta ni factura vigente',
        amountCents: order.totalCents,
      });
    }
  }
  for (const invoice of facts.invoicesNotAccepted) {
    exceptions.push({
      check: 'invoice_not_accepted',
      reference: invoice.number,
      message: `Comprobante ${invoice.status} en SUNAT`,
      amountCents: invoice.totalCents,
    });
  }
  for (const refund of facts.refunds) {
    if (!refund.hasCreditNote) {
      exceptions.push({
        check: 'refund_without_credit_note',
        reference: refund.orderNumber ?? refund.chargeId,
        message: `Reembolso de ${soles(refund.amountCents)} sin nota de crédito`,
        amountCents: refund.amountCents,
      });
    }
  }
  for (const charge of facts.unsettledCharges) {
    exceptions.push({
      check: 'charge_not_settled',
      reference: charge.chargeId,
      message:
        charge.balanceCents > 0
          ? `Cargo del ${charge.chargedOn}${charge.orderNumber === null ? '' : ` (${charge.orderNumber})`} sin liquidar`
          : `La pasarela aún no descuenta un reembolso del cargo del ${charge.chargedOn}`,
      amountCents: charge.balanceCents,
    });
  }
  for (const item of facts.unmatchedSettlementItems) {
    exceptions.push({
      check: 'settlement_item_unmatched',
      reference: `${item.settlementExternalId} / ${item.chargeId}`,
      message: `Fila ${item.kind} sin cruzar: ${item.exception}`,
      amountCents: item.amountCents,
    });
  }
  for (const settlement of facts.undepositedSettlements) {
    exceptions.push({
      check: 'settlement_not_deposited',
      reference: settlement.externalId,
      message: `Liquidación del ${settlement.settlementDate} sin depósito en el banco`,
      amountCents: settlement.netCents,
    });
  }
  for (const fee of facts.feeMismatches) {
    exceptions.push({
      check: 'fee_mismatch',
      reference: fee.chargeId,
      message: `Comisión liquidada ${soles(fee.settledFeeCents)}; al cobrar se informó ${soles(fee.estimatedFeeCents)}`,
      amountCents: fee.settledFeeCents - fee.estimatedFeeCents,
    });
  }
  return exceptions;
}

/**
 * Cierre diario de ventas (doc 15 §10, decisión 8): un reporte por fecha de Lima que cruza pedidos
 * pagados, cobros, comprobantes, reembolsos, notas de crédito, liquidaciones y depósitos. La meta
 * es cero excepciones; se puede volver a calcular hasta cerrarlo y cerrar con excepciones exige
 * explicar por qué. Cerrado, ya no cambia.
 */
export class DailySalesClosing {
  private constructor(private props: DailySalesClosingProps) {}

  static rehydrate(props: DailySalesClosingProps): DailySalesClosing {
    return new DailySalesClosing(props);
  }

  static compute(date: IsoDate, facts: ClosingFacts, now: Date): DailySalesClosing {
    const closing = new DailySalesClosing({
      date,
      status: 'ok',
      summary: emptySummary(),
      exceptions: [],
      closedBy: null,
      closedAt: null,
      updatedAt: now,
    });
    closing.apply(facts, now);
    return closing;
  }

  /** Vuelve a calcular con los hechos de hoy (lo que se corrigió deja de ser excepción). */
  recompute(facts: ClosingFacts, now: Date): Result<void, DomainError> {
    if (this.props.status === 'closed') {
      return err(DomainError.conflict('receivables.closing_closed', 'Ese día ya está cerrado'));
    }
    this.apply(facts, now);
    return ok(undefined);
  }

  close(input: {
    readonly notes: string | null;
    readonly by: StaffRef;
    readonly now: Date;
  }): Result<void, DomainError> {
    if (this.props.status === 'closed') {
      return err(DomainError.conflict('receivables.closing_closed', 'Ese día ya está cerrado'));
    }
    if (this.props.date >= limaDate(input.now)) {
      return err(
        DomainError.businessRule(
          'receivables.closing_day_not_over',
          'Solo se cierran días que ya terminaron',
        ),
      );
    }
    const notes = input.notes?.trim() || null;
    if (notes !== null && notes.length > CLOSING_LIMITS.notes) {
      return err(DomainError.validation('receivables.invalid_closing_notes', 'La explicación es muy larga'));
    }
    if (this.props.exceptions.length > 0 && (notes === null || notes.length < CLOSING_LIMITS.minNotes)) {
      return err(
        DomainError.validation(
          'receivables.closing_notes_required',
          'Para cerrar con excepciones hay que explicar por qué',
          { exceptions: this.props.exceptions.length },
        ),
      );
    }
    this.props = {
      ...this.props,
      status: 'closed',
      summary: { ...this.props.summary, closingNotes: notes },
      closedBy: input.by,
      closedAt: input.now,
      updatedAt: input.now,
    };
    return ok(undefined);
  }

  snapshot(): DailySalesClosingProps {
    return this.props;
  }

  private apply(facts: ClosingFacts, now: Date): void {
    const exceptions = evaluateClosing(facts);
    const exceptionsByCheck: Partial<Record<ClosingCheck, number>> = {};
    for (const exception of exceptions) {
      exceptionsByCheck[exception.check] = (exceptionsByCheck[exception.check] ?? 0) + 1;
    }
    this.props = {
      ...this.props,
      status: exceptions.length === 0 ? 'ok' : 'exceptions',
      exceptions,
      summary: {
        paidOrders: facts.paidOrders.length,
        salesCents: facts.paidOrders.reduce((total, order) => total + order.totalCents, 0),
        ...facts.totals,
        exceptionsByCheck,
        closingNotes: null,
      },
      updatedAt: now,
    };
  }
}

function emptySummary(): ClosingSummary {
  return {
    paidOrders: 0,
    salesCents: 0,
    chargesCents: 0,
    refundsCents: 0,
    invoicesIssued: 0,
    creditNotesIssued: 0,
    settlementsNetCents: 0,
    exceptionsByCheck: {},
    closingNotes: null,
  };
}
