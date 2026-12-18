import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { type PaymentStatus } from './payment';

/**
 * Conciliación operativa diaria con Culqi (doc 04 §6): los cargos aprobados y las devoluciones que
 * la pasarela registró en un día de Lima contra los pagos y devoluciones de nuestra BD. Detecta
 * webhooks perdidos, cobros sin pedido, montos distintos y devoluciones atascadas o fallidas (entre
 * ellas las automáticas de cobros duplicados o tardíos). La conciliación financiera (liquidaciones
 * y banco) vive en el ERP.
 */

export const RECONCILIATION_CHECKS = [
  'charge_not_recorded',
  'charge_not_applied',
  'charge_amount_mismatch',
  'charge_missing_in_gateway',
  'refund_not_recorded',
  'refund_amount_mismatch',
  'refund_status_mismatch',
  'refund_missing_in_gateway',
  'refund_stuck',
  'refund_failed',
] as const;
export type ReconciliationCheck = (typeof RECONCILIATION_CHECKS)[number];

export type ReconciliationStatus = 'clean' | 'exceptions' | 'reviewed';

export const RECONCILIATION_LIMITS = {
  notes: 500,
  minNotes: 10,
  /** Una devolución pendiente más de esto se considera atascada (falta sincronizarla). */
  stuckRefundMinutes: 60,
} as const;

/** Estados de un pago que ya cobró (lo que Culqi debería tener como cargo aprobado). */
const COLLECTED: ReadonlySet<PaymentStatus> = new Set(['paid', 'partially_refunded', 'refunded', 'disputed']);

export interface GatewayCharge {
  readonly chargeId: string;
  readonly amountCents: number;
  readonly approved: boolean;
  readonly createdAt: Date;
  /** `metadata.payment_id` y `metadata.order_number` que la tienda guarda en cada cargo. */
  readonly paymentId: string | null;
  readonly orderNumber: string | null;
}

export type GatewayRefundStatus = 'completed' | 'pending' | 'rejected';

export interface GatewayRefund {
  readonly refundId: string;
  readonly chargeId: string;
  readonly amountCents: number;
  readonly status: GatewayRefundStatus;
  readonly createdAt: Date;
}

export interface LocalCharge {
  readonly paymentId: string;
  readonly orderNumber: number;
  readonly chargeId: string;
  readonly amountCents: number;
  readonly status: PaymentStatus;
  readonly paidAt: Date | null;
}

export type LocalRefundStatus = 'pending' | 'processing' | 'succeeded' | 'failed';

export interface LocalRefund {
  readonly refundId: string;
  readonly paymentId: string;
  readonly orderNumber: number;
  readonly chargeId: string | null;
  readonly providerRefundId: string | null;
  readonly amountCents: number;
  readonly status: LocalRefundStatus;
  readonly failureMessage: string | null;
  readonly createdAt: Date;
  readonly processedAt: Date | null;
}

/**
 * Lo que se cruza para una fecha de Lima. Los cargos y devoluciones de la pasarela son los creados
 * ese día; los locales, los de ese día **más** los que tienen un id que la pasarela listó (un cargo
 * de las 23:59 puede registrarse pasada la medianoche).
 */
export interface ReconciliationFacts {
  readonly gatewayCharges: readonly GatewayCharge[];
  readonly gatewayRefunds: readonly GatewayRefund[];
  readonly localCharges: readonly LocalCharge[];
  readonly localRefunds: readonly LocalRefund[];
}

export interface ReconciliationException {
  readonly check: ReconciliationCheck;
  /** Qué revisar: `#10458`, el cargo o la devolución en Culqi. */
  readonly reference: string;
  readonly message: string;
  readonly amountCents: number | null;
  /** Pago a sincronizar desde el backoffice (`POST payments/:paymentId/sync`), si se conoce. */
  readonly paymentId: string | null;
  readonly chargeId: string | null;
}

export interface ReconciliationSummary {
  readonly gatewayCharges: number;
  readonly gatewayChargesCents: number;
  readonly localCharges: number;
  readonly localChargesCents: number;
  readonly gatewayRefunds: number;
  readonly gatewayRefundsCents: number;
  readonly localRefunds: number;
  readonly localRefundsCents: number;
  readonly exceptionsByCheck: Partial<Record<ReconciliationCheck, number>>;
}

export interface DayWindow {
  readonly from: Date;
  /** Exclusivo. */
  readonly to: Date;
}

/** El día de Lima en UTC (Perú no cambia de hora: siempre UTC−5). */
export function limaDayWindow(date: IsoDate): DayWindow {
  const from = new Date(`${date}T05:00:00.000Z`);
  return { from, to: new Date(from.getTime() + 24 * 60 * 60 * 1000) };
}

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const soles = (cents: number) => `S/ ${(cents / 100).toFixed(2)}`;
const within = (instant: Date | null, window: DayWindow) =>
  instant !== null && instant >= window.from && instant < window.to;
const orderRef = (number: number) => `#${number}`;

/** Arma las excepciones del día (puro). */
export function evaluateReconciliation(
  facts: ReconciliationFacts,
  window: DayWindow,
  now: Date,
): ReconciliationException[] {
  const exceptions: ReconciliationException[] = [];
  const localByCharge = new Map(facts.localCharges.map((charge) => [charge.chargeId, charge]));
  const gatewayByCharge = new Map(facts.gatewayCharges.map((charge) => [charge.chargeId, charge]));

  for (const charge of facts.gatewayCharges) {
    if (!charge.approved || !within(charge.createdAt, window)) continue;
    const local = localByCharge.get(charge.chargeId);
    if (local === undefined) {
      exceptions.push({
        check: 'charge_not_recorded',
        reference: charge.chargeId,
        message:
          charge.orderNumber === null
            ? 'Cargo aprobado en Culqi sin pago en la tienda'
            : `Cargo aprobado en Culqi del pedido #${charge.orderNumber} sin registrar: sincronizar el pago`,
        amountCents: charge.amountCents,
        paymentId: charge.paymentId,
        chargeId: charge.chargeId,
      });
      continue;
    }
    if (!COLLECTED.has(local.status)) {
      exceptions.push({
        check: 'charge_not_applied',
        reference: orderRef(local.orderNumber),
        message: `Culqi aprobó el cargo pero el pago figura «${local.status}»: sincronizar el pago`,
        amountCents: charge.amountCents,
        paymentId: local.paymentId,
        chargeId: charge.chargeId,
      });
    }
    if (local.amountCents !== charge.amountCents) {
      exceptions.push({
        check: 'charge_amount_mismatch',
        reference: orderRef(local.orderNumber),
        message: `Culqi cobró ${soles(charge.amountCents)} y la tienda registró ${soles(local.amountCents)}`,
        amountCents: charge.amountCents - local.amountCents,
        paymentId: local.paymentId,
        chargeId: charge.chargeId,
      });
    }
  }

  for (const local of facts.localCharges) {
    if (!COLLECTED.has(local.status) || !within(local.paidAt, window)) continue;
    const gateway = gatewayByCharge.get(local.chargeId);
    if (gateway?.approved === true) continue;
    exceptions.push({
      check: 'charge_missing_in_gateway',
      reference: orderRef(local.orderNumber),
      message:
        gateway === undefined
          ? 'Pago cobrado en la tienda que Culqi no lista ese día'
          : 'Pago cobrado en la tienda que Culqi informa como no aprobado',
      amountCents: local.amountCents,
      paymentId: local.paymentId,
      chargeId: local.chargeId,
    });
  }

  const localByProviderRefund = new Map(
    facts.localRefunds
      .filter((refund) => refund.providerRefundId !== null)
      .map((refund) => [refund.providerRefundId!, refund]),
  );
  const activeGatewayRefunds = new Map(
    facts.gatewayRefunds
      .filter((refund) => refund.status !== 'rejected')
      .map((refund) => [refund.refundId, refund]),
  );

  for (const refund of activeGatewayRefunds.values()) {
    if (!within(refund.createdAt, window)) continue;
    const local = localByProviderRefund.get(refund.refundId);
    const owner = localByCharge.get(refund.chargeId);
    if (local === undefined) {
      exceptions.push({
        check: 'refund_not_recorded',
        reference: refund.refundId,
        message:
          owner === undefined
            ? `Devolución en Culqi del cargo ${refund.chargeId} sin registrar en la tienda`
            : `Devolución en Culqi del pedido #${owner.orderNumber} sin registrar en la tienda`,
        amountCents: refund.amountCents,
        paymentId: owner?.paymentId ?? null,
        chargeId: refund.chargeId,
      });
      continue;
    }
    if (local.amountCents !== refund.amountCents) {
      exceptions.push({
        check: 'refund_amount_mismatch',
        reference: orderRef(local.orderNumber),
        message: `Culqi devolvió ${soles(refund.amountCents)} y la tienda registró ${soles(local.amountCents)}`,
        amountCents: refund.amountCents - local.amountCents,
        paymentId: local.paymentId,
        chargeId: refund.chargeId,
      });
    }
    if (refund.status === 'completed' && local.status !== 'succeeded') {
      exceptions.push({
        check: 'refund_status_mismatch',
        reference: orderRef(local.orderNumber),
        message: `Culqi completó la devolución pero la tienda la tiene «${local.status}»: sincronizar el pago`,
        amountCents: refund.amountCents,
        paymentId: local.paymentId,
        chargeId: refund.chargeId,
      });
    }
  }

  const stuckBefore = now.getTime() - RECONCILIATION_LIMITS.stuckRefundMinutes * 60 * 1000;
  for (const local of facts.localRefunds) {
    if (
      local.status === 'succeeded' &&
      local.providerRefundId !== null &&
      within(local.processedAt, window) &&
      !activeGatewayRefunds.has(local.providerRefundId)
    ) {
      exceptions.push({
        check: 'refund_missing_in_gateway',
        reference: orderRef(local.orderNumber),
        message: `Devolución confirmada en la tienda que Culqi no lista ese día (${local.providerRefundId})`,
        amountCents: local.amountCents,
        paymentId: local.paymentId,
        chargeId: local.chargeId,
      });
    }
    if (!within(local.createdAt, window)) continue;
    if (
      (local.status === 'pending' || local.status === 'processing') &&
      local.createdAt.getTime() <= stuckBefore
    ) {
      exceptions.push({
        check: 'refund_stuck',
        reference: orderRef(local.orderNumber),
        message: `Devolución de ${soles(local.amountCents)} sin confirmar: sincronizar el pago`,
        amountCents: local.amountCents,
        paymentId: local.paymentId,
        chargeId: local.chargeId,
      });
    }
    if (local.status === 'failed') {
      exceptions.push({
        check: 'refund_failed',
        reference: orderRef(local.orderNumber),
        message: `Devolución de ${soles(local.amountCents)} fallida${local.failureMessage === null ? '' : `: ${local.failureMessage}`}`,
        amountCents: local.amountCents,
        paymentId: local.paymentId,
        chargeId: local.chargeId,
      });
    }
  }
  return exceptions;
}

function summarize(
  facts: ReconciliationFacts,
  window: DayWindow,
  exceptions: readonly ReconciliationException[],
): ReconciliationSummary {
  const charges = facts.gatewayCharges.filter(
    (charge) => charge.approved && within(charge.createdAt, window),
  );
  const locals = facts.localCharges.filter(
    (charge) => COLLECTED.has(charge.status) && within(charge.paidAt, window),
  );
  const refunds = facts.gatewayRefunds.filter(
    (refund) => refund.status !== 'rejected' && within(refund.createdAt, window),
  );
  const localRefunds = facts.localRefunds.filter(
    (refund) => refund.status === 'succeeded' && within(refund.processedAt, window),
  );
  const sum = (items: readonly { amountCents: number }[]) =>
    items.reduce((total, item) => total + item.amountCents, 0);
  const exceptionsByCheck: Partial<Record<ReconciliationCheck, number>> = {};
  for (const exception of exceptions) {
    exceptionsByCheck[exception.check] = (exceptionsByCheck[exception.check] ?? 0) + 1;
  }
  return {
    gatewayCharges: charges.length,
    gatewayChargesCents: sum(charges),
    localCharges: locals.length,
    localChargesCents: sum(locals),
    gatewayRefunds: refunds.length,
    gatewayRefundsCents: sum(refunds),
    localRefunds: localRefunds.length,
    localRefundsCents: sum(localRefunds),
    exceptionsByCheck,
  };
}

export interface ReviewRef {
  readonly staffId: string;
  readonly notes: string | null;
  readonly at: Date;
}

export interface PaymentReconciliationProps {
  readonly date: IsoDate;
  readonly status: ReconciliationStatus;
  readonly summary: ReconciliationSummary;
  readonly exceptions: readonly ReconciliationException[];
  readonly runs: number;
  readonly lastRunAt: Date;
  readonly review: ReviewRef | null;
  readonly version: number;
}

/**
 * Un reporte por fecha de Lima. Se recalcula cada vez que corre (lo corregido deja de ser
 * excepción) hasta que el personal lo **revisa**; con excepciones, revisar exige explicar qué se
 * hizo. Revisado, ya no cambia.
 */
export class PaymentReconciliation {
  private constructor(private props: PaymentReconciliationProps) {}

  static rehydrate(props: PaymentReconciliationProps): PaymentReconciliation {
    return new PaymentReconciliation(props);
  }

  static compute(date: IsoDate, facts: ReconciliationFacts, now: Date): PaymentReconciliation {
    const exceptions = evaluateReconciliation(facts, limaDayWindow(date), now);
    return new PaymentReconciliation({
      date,
      status: exceptions.length === 0 ? 'clean' : 'exceptions',
      summary: summarize(facts, limaDayWindow(date), exceptions),
      exceptions,
      runs: 1,
      lastRunAt: now,
      review: null,
      version: 0,
    });
  }

  get date(): IsoDate {
    return this.props.date;
  }

  get version(): number {
    return this.props.version;
  }

  recompute(facts: ReconciliationFacts, now: Date): Result<void, DomainError> {
    if (this.props.status === 'reviewed') {
      return err(
        DomainError.conflict('payments.reconciliation_reviewed', 'La conciliación de ese día ya se revisó'),
      );
    }
    const window = limaDayWindow(this.props.date);
    const exceptions = evaluateReconciliation(facts, window, now);
    this.props = {
      ...this.props,
      status: exceptions.length === 0 ? 'clean' : 'exceptions',
      summary: summarize(facts, window, exceptions),
      exceptions,
      runs: this.props.runs + 1,
      lastRunAt: now,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  review(input: {
    readonly staffId: string;
    readonly notes: string | null;
    readonly now: Date;
  }): Result<void, DomainError> {
    if (this.props.status === 'reviewed') {
      return err(
        DomainError.conflict('payments.reconciliation_reviewed', 'La conciliación de ese día ya se revisó'),
      );
    }
    if (this.props.date >= limaDate(input.now)) {
      return err(
        DomainError.businessRule(
          'payments.reconciliation_day_not_over',
          'Solo se revisan días que ya terminaron',
        ),
      );
    }
    const notes = input.notes?.trim() || null;
    if (notes !== null && notes.length > RECONCILIATION_LIMITS.notes) {
      return err(
        DomainError.validation('payments.invalid_reconciliation_notes', 'La explicación es muy larga'),
      );
    }
    if (
      this.props.exceptions.length > 0 &&
      (notes === null || notes.length < RECONCILIATION_LIMITS.minNotes)
    ) {
      return err(
        DomainError.validation(
          'payments.reconciliation_notes_required',
          'Explica qué se hizo con las diferencias antes de dar el día por revisado',
        ),
      );
    }
    this.props = {
      ...this.props,
      status: 'reviewed',
      review: { staffId: input.staffId, notes, at: input.now },
      version: this.props.version + 1,
    };
    return ok(undefined);
  }

  snapshot(): PaymentReconciliationProps {
    return this.props;
  }
}
