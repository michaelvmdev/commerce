import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Pago de un pedido con la pasarela (doc 04 §5). Un pedido tiene **un** pago de Culqi que se
 * reintenta: cada intento queda en `attempts` (con su clave de idempotencia, IP y resultado). El
 * pago nunca guarda datos de tarjeta: solo el id del cargo, la marca, los últimos 4 y el BIN.
 *
 * Estados (doc 04 §5.1): `pending` → `requires_action` (3DS) → `paid` → `partially_refunded` →
 * `refunded`; `pending`/`requires_action` → `failed` (se puede reintentar); un cobro objetado por
 * el banco del cliente queda `disputed` (contracargo) hasta que se resuelve: ganado, vuelve a como
 * estaba; perdido, el monto cuenta como devuelto.
 */

export type PaymentStatus =
  | 'pending'
  | 'requires_action'
  | 'paid'
  | 'partially_refunded'
  | 'refunded'
  | 'failed'
  | 'expired'
  | 'cancelled'
  | 'disputed';
/** Medios de Culqi que se cobran con un token creado en el navegador. */
export type PaymentMethod = 'card' | 'yape';
export type AttemptStatus = 'pending' | 'requires_action' | 'paid' | 'failed' | 'expired';
export type RefundStatus = 'pending' | 'succeeded' | 'failed';
export type DisputeStatus = 'open' | 'evidence_submitted' | 'won' | 'lost';
export type DisputeOutcome = 'won' | 'lost';
export type ActorType = 'customer' | 'staff' | 'system';

export interface Actor {
  readonly type: ActorType;
  readonly id: string | null;
}

/** Un intento sin respuesta bloquea otros durante este tiempo (evita cobrar dos veces). */
export const ATTEMPT_LOCK_MS = 90_000;
export const MAX_ATTEMPTS = 10;
export const REFUND_REASON_MAX = 250;
export const DISPUTE_LIMITS = { reason: 250, providerDisputeId: 80, evidence: 4000 } as const;

/** Lo que la pasarela dice de un cargo aprobado (la fuente de verdad es la pasarela). */
export interface ChargeDetails {
  readonly chargeId: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
  readonly cardBin: string | null;
  readonly installments: number | null;
  readonly feeCents: number | null;
  readonly amountRefundedCents: number;
}

export interface PaymentAttemptProps {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly method: PaymentMethod;
  readonly status: AttemptStatus;
  readonly chargeId: string | null;
  readonly errorCode: string | null;
  readonly message: string | null;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly createdAt: Date;
}

export interface RefundProps {
  readonly id: string;
  readonly amountCents: number;
  readonly reason: string;
  readonly status: RefundStatus;
  readonly providerRefundId: string | null;
  /** Devolución de productos que originó el reembolso (null: atención al cliente o cobro suelto). */
  readonly returnRequestId: string | null;
  readonly requestedBy: Actor;
  readonly processedAt: Date | null;
  readonly failureMessage: string | null;
  readonly createdAt: Date;
}

/** Lo que la tienda presentó para defender el cargo (resumen, documentos fuera del sistema). */
export interface DisputeEvidence {
  readonly notes: string;
  readonly submittedAt: Date;
  readonly submittedById: string | null;
}

/** Contracargo: el banco del cliente objeta el cargo y la pasarela retiene el monto. */
export interface DisputeProps {
  readonly id: string;
  readonly amountCents: number;
  readonly reason: string | null;
  /** Id del contracargo en la pasarela, si lo informa. */
  readonly providerDisputeId: string | null;
  readonly status: DisputeStatus;
  /** Hasta cuándo se puede presentar la defensa. */
  readonly evidenceDueAt: Date | null;
  readonly evidence: DisputeEvidence | null;
  readonly openedAt: Date;
  readonly resolvedAt: Date | null;
}

export interface PaymentProps {
  readonly id: string;
  readonly orderId: string;
  readonly provider: 'culqi';
  /** Cargo suelto (duplicado o tardío) registrado solo para devolverlo y conciliarlo. */
  readonly stray: boolean;
  readonly method: PaymentMethod;
  readonly status: PaymentStatus;
  readonly currency: 'PEN';
  readonly amountCents: number;
  readonly refundedCents: number;
  readonly providerChargeId: string | null;
  readonly cardBrand: string | null;
  readonly cardLast4: string | null;
  readonly cardBin: string | null;
  readonly installments: number | null;
  readonly providerFeeCents: number | null;
  readonly failureCode: string | null;
  readonly failureMessage: string | null;
  readonly paidAt: Date | null;
  readonly failedAt: Date | null;
  readonly attempts: readonly PaymentAttemptProps[];
  readonly refunds: readonly RefundProps[];
  readonly disputes: readonly DisputeProps[];
  readonly createdAt: Date;
  readonly version: number;
}

/** Resultado de aplicar un cargo aprobado. */
export type ChargeApplication =
  /** El pago quedó pagado con este cargo. */
  | 'applied'
  /** Ya estaba registrado (respuesta y webhook del mismo cargo). */
  | 'already_applied'
  /** Otro cargo aprobado para un pago ya pagado, o por otro monto: hay que devolverlo. */
  | 'stray';

export interface Decline {
  readonly chargeId: string | null;
  readonly code: string;
  readonly message: string;
}

const PAID_STATES: readonly PaymentStatus[] = ['paid', 'partially_refunded', 'refunded', 'disputed'];

const businessRule = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.businessRule(code, message, details));

const normalize = (value: string | null): string | null => {
  const text = value?.trim().replace(/\s+/g, ' ') ?? '';
  return text === '' ? null : text;
};

/** `tkn_…` = tarjeta (Culqi Checkout), `ype_…` = Yape. */
export function methodOfSource(sourceId: string): PaymentMethod | null {
  if (/^tkn_(test|live)_[A-Za-z0-9]+$/.test(sourceId)) return 'card';
  if (/^ype_(test|live)_[A-Za-z0-9]+$/.test(sourceId)) return 'yape';
  return null;
}

export class Payment extends AggregateRoot {
  private constructor(private props: PaymentProps) {
    super(props.id);
  }

  static restore(props: PaymentProps): Payment {
    return new Payment(props);
  }

  /** Pago nuevo del pedido por su total (aún sin intentos). */
  static open(input: {
    id: string;
    orderId: string;
    amountCents: number;
    method: PaymentMethod;
    now: Date;
  }): Payment {
    return new Payment({
      id: input.id,
      orderId: input.orderId,
      provider: 'culqi',
      stray: false,
      method: input.method,
      status: 'pending',
      currency: 'PEN',
      amountCents: input.amountCents,
      refundedCents: 0,
      providerChargeId: null,
      cardBrand: null,
      cardLast4: null,
      cardBin: null,
      installments: null,
      providerFeeCents: null,
      failureCode: null,
      failureMessage: null,
      paidAt: null,
      failedAt: null,
      attempts: [],
      refunds: [],
      disputes: [],
      createdAt: input.now,
      version: 0,
    });
  }

  /**
   * Cargo aprobado que **no corresponde** a ningún pago vigente (duplicado, por otro monto o que
   * llegó por webhook para un pago ya pagado): se registra aparte para devolverlo y conciliarlo.
   */
  static stray(input: {
    id: string;
    orderId: string;
    charge: ChargeDetails;
    method: PaymentMethod;
    now: Date;
  }): Payment {
    const payment = Payment.open({
      id: input.id,
      orderId: input.orderId,
      amountCents: input.charge.amountCents,
      method: input.method,
      now: input.now,
    });
    payment.props = { ...payment.props, stray: true };
    payment.markPaid(input.charge, input.now);
    return payment;
  }

  get orderId(): string {
    return this.props.orderId;
  }
  get status(): PaymentStatus {
    return this.props.status;
  }
  get version(): number {
    return this.props.version;
  }
  get amountCents(): number {
    return this.props.amountCents;
  }
  get refundedCents(): number {
    return this.props.refundedCents;
  }
  get providerChargeId(): string | null {
    return this.props.providerChargeId;
  }
  get isStray(): boolean {
    return this.props.stray;
  }
  get isPaid(): boolean {
    return PAID_STATES.includes(this.props.status);
  }

  snapshot(): PaymentProps {
    return this.props;
  }

  /** El repositorio lo llama tras guardar: la próxima escritura espera esta versión. */
  persistedAs(version: number): void {
    this.props = { ...this.props, version };
  }

  /**
   * Lo que aún se puede devolver (descontando las devoluciones en curso y los contracargos
   * perdidos). Con un contracargo abierto, nada: el monto lo retiene la pasarela.
   */
  refundableCents(): number {
    if (!this.isPaid || this.activeDispute() !== null) return 0;
    const pending = this.props.refunds
      .filter((refund) => refund.status === 'pending')
      .reduce((sum, refund) => sum + refund.amountCents, 0);
    return Math.max(this.props.amountCents - this.props.refundedCents - this.lostDisputeCents() - pending, 0);
  }

  /** Contracargos perdidos: dinero que el cliente recuperó por su banco. */
  lostDisputeCents(): number {
    return this.props.disputes
      .filter((dispute) => dispute.status === 'lost')
      .reduce((sum, dispute) => sum + dispute.amountCents, 0);
  }

  /** Lo que salió del cobro: devoluciones confirmadas más contracargos perdidos. */
  returnedCents(): number {
    return this.props.refundedCents + this.lostDisputeCents();
  }

  /** El contracargo en curso (abierto o con la defensa presentada), si hay. */
  activeDispute(): DisputeProps | null {
    return (
      this.props.disputes.find(
        (dispute) => dispute.status === 'open' || dispute.status === 'evidence_submitted',
      ) ?? null
    );
  }

  /** ¿Hay un intento esperando la respuesta de la pasarela? */
  hasAttemptInFlight(now: Date): boolean {
    return this.props.attempts.some(
      (attempt) =>
        attempt.status === 'pending' && now.getTime() - attempt.createdAt.getTime() < ATTEMPT_LOCK_MS,
    );
  }

  // ─── Intentos de cobro ─────────────────────────────────────────────────────

  /**
   * Registra un intento antes de llamar a la pasarela (se guarda primero: si dos pestañas pagan a
   * la vez, la segunda choca con la versión o con el intento en curso y no cobra).
   */
  startAttempt(input: {
    attemptId: string;
    idempotencyKey: string;
    method: PaymentMethod;
    ip: string | null;
    userAgent: string | null;
    now: Date;
  }): Result<void, DomainError> {
    if (this.isPaid) {
      return err(DomainError.conflict('payments.already_paid', 'Este pedido ya está pagado'));
    }
    if (this.hasAttemptInFlight(input.now)) {
      return err(
        DomainError.conflict(
          'payments.attempt_in_progress',
          'Estamos procesando otro intento de pago de este pedido; espera un momento',
        ),
      );
    }
    if (this.props.attempts.some((attempt) => attempt.idempotencyKey === input.idempotencyKey)) {
      return err(
        DomainError.conflict(
          'payments.idempotency_key_used',
          'Esa Idempotency-Key ya se usó en otro intento: genera una nueva para cada intento de pago',
        ),
      );
    }
    if (this.props.attempts.length >= MAX_ATTEMPTS) {
      return businessRule(
        'payments.too_many_attempts',
        'Superaste el número de intentos de pago de este pedido; crea uno nuevo o contáctanos',
      );
    }
    // Un intento viejo sin respuesta ya no bloquea; su cargo, si existió, lo traerá el webhook.
    const attempts = this.props.attempts.map((attempt) =>
      attempt.status === 'pending' ? { ...attempt, status: 'expired' as const } : attempt,
    );
    this.props = {
      ...this.props,
      method: input.method,
      status: 'pending',
      failureCode: null,
      failureMessage: null,
      attempts: [
        ...attempts,
        {
          id: input.attemptId,
          idempotencyKey: input.idempotencyKey,
          method: input.method,
          status: 'pending',
          chargeId: null,
          errorCode: null,
          message: null,
          ip: input.ip,
          userAgent: input.userAgent,
          createdAt: input.now,
        },
      ],
    };
    return ok(undefined);
  }

  /**
   * Cargo aprobado (respuesta de la pasarela o webhook). Idempotente: el mismo cargo dos veces no
   * cambia nada; otro cargo aprobado para un pago ya pagado, o por otro monto, es `stray`.
   */
  applyCharge(charge: ChargeDetails, attemptId: string | null, now: Date): ChargeApplication {
    if (this.isPaid) {
      return this.props.providerChargeId === charge.chargeId ? 'already_applied' : 'stray';
    }
    if (charge.amountCents !== this.props.amountCents || charge.currency !== this.props.currency) {
      return 'stray';
    }
    this.markPaid(charge, now);
    this.updateAttempt(attemptId, charge.chargeId, (attempt) => ({
      ...attempt,
      status: 'paid',
      chargeId: charge.chargeId,
      errorCode: null,
      message: null,
    }));
    return 'applied';
  }

  /** El banco pide autenticación 3DS: el front la completa y reintenta con sus parámetros. */
  requireAuthentication(attemptId: string, message: string | null): void {
    if (this.isPaid) return;
    this.props = { ...this.props, status: 'requires_action' };
    this.updateAttempt(attemptId, null, (attempt) => ({ ...attempt, status: 'requires_action', message }));
  }

  /** Rechazado (por el banco, el antifraude o por un token inválido): se puede reintentar. */
  decline(attemptId: string | null, decline: Decline, now: Date): void {
    if (this.isPaid) return;
    this.props = {
      ...this.props,
      status: 'failed',
      failureCode: decline.code,
      failureMessage: decline.message,
      failedAt: now,
    };
    this.updateAttempt(attemptId, decline.chargeId, (attempt) => ({
      ...attempt,
      status: 'failed',
      chargeId: decline.chargeId ?? attempt.chargeId,
      errorCode: decline.code,
      message: decline.message,
    }));
  }

  /**
   * La pasarela no respondió (caída, tiempo agotado): el resultado es **desconocido**. El intento
   * sigue en curso y bloquea otros un momento; lo resuelve el webhook o la conciliación.
   */
  markOutcomeUnknown(attemptId: string, message: string): void {
    this.updateAttempt(attemptId, null, (attempt) => ({
      ...attempt,
      errorCode: 'gateway_unavailable',
      message,
    }));
  }

  // ─── Devoluciones ──────────────────────────────────────────────────────────

  requestRefund(input: {
    refundId: string;
    amountCents: number;
    reason: string;
    actor: Actor;
    now: Date;
    returnRequestId?: string | null;
  }): Result<void, DomainError> {
    if (!this.isPaid || this.props.providerChargeId === null) {
      return businessRule('payments.not_refundable', 'El pago no está cobrado: no hay nada que devolver');
    }
    if (this.props.refunds.some((refund) => refund.status === 'pending')) {
      return err(
        DomainError.conflict(
          'payments.refund_in_progress',
          'Hay una devolución pendiente de confirmar: concilia el pago antes de pedir otra',
        ),
      );
    }
    if (this.activeDispute() !== null) {
      return err(
        DomainError.conflict(
          'payments.dispute_open',
          'El cobro tiene un contracargo abierto: no se puede devolver hasta que se resuelva',
        ),
      );
    }
    const refundable = this.refundableCents();
    if (
      !Number.isSafeInteger(input.amountCents) ||
      input.amountCents <= 0 ||
      input.amountCents > refundable
    ) {
      return err(
        DomainError.validation('payments.invalid_refund_amount', 'El monto a devolver no es válido', {
          refundableCents: refundable,
        }),
      );
    }
    const reason = input.reason.trim().replace(/\s+/g, ' ');
    if (reason.length === 0 || reason.length > REFUND_REASON_MAX) {
      return err(
        DomainError.validation('payments.invalid_refund_reason', 'Indica el motivo (hasta 250 caracteres)'),
      );
    }
    this.props = {
      ...this.props,
      refunds: [
        ...this.props.refunds,
        {
          id: input.refundId,
          amountCents: input.amountCents,
          reason,
          status: 'pending',
          providerRefundId: null,
          returnRequestId: input.returnRequestId ?? null,
          requestedBy: input.actor,
          processedAt: null,
          failureMessage: null,
          createdAt: input.now,
        },
      ],
    };
    return ok(undefined);
  }

  completeRefund(refundId: string, providerRefundId: string | null, now: Date): void {
    const refund = this.pendingRefund(refundId);
    if (refund === undefined) return;
    const refundedCents = this.props.refundedCents + refund.amountCents;
    this.props = {
      ...this.props,
      refundedCents,
      refunds: this.props.refunds.map((r) =>
        r.id === refundId ? { ...r, status: 'succeeded' as const, providerRefundId, processedAt: now } : r,
      ),
    };
    this.props = { ...this.props, status: this.settledStatus() };
  }

  failRefund(refundId: string, message: string, now: Date): void {
    if (this.pendingRefund(refundId) === undefined) return;
    this.props = {
      ...this.props,
      refunds: this.props.refunds.map((r) =>
        r.id === refundId
          ? { ...r, status: 'failed' as const, failureMessage: message, processedAt: now }
          : r,
      ),
    };
  }

  /** Devolución pendiente (la pasarela no confirmó). */
  pendingRefundId(): string | null {
    return this.props.refunds.find((refund) => refund.status === 'pending')?.id ?? null;
  }

  /**
   * Concilia con lo que la pasarela dice del cargo: un cargo aprobado que no teníamos se aplica, y
   * una devolución pendiente se da por hecha si el monto devuelto en la pasarela ya la incluye.
   */
  reconcileRefunds(charge: ChargeDetails, now: Date): void {
    const refundId = this.pendingRefundId();
    if (refundId === null) return;
    const refund = this.pendingRefund(refundId)!;
    if (charge.amountRefundedCents >= this.props.refundedCents + refund.amountCents) {
      this.completeRefund(refundId, null, now);
    } else {
      this.failRefund(refundId, 'La pasarela no registró la devolución', now);
    }
  }

  // ─── Contracargos ──────────────────────────────────────────────────────────

  /**
   * Registra un contracargo que informó la pasarela (doc 04 §5.1). Solo sobre el cobro principal,
   * uno a la vez, sin devoluciones en curso y nunca por más de lo que queda del cargo.
   */
  openDispute(input: {
    disputeId: string;
    amountCents: number;
    reason: string | null;
    providerDisputeId: string | null;
    evidenceDueAt: Date | null;
    now: Date;
  }): Result<void, DomainError> {
    if (!this.isPaid || this.props.providerChargeId === null || this.props.stray) {
      return businessRule(
        'payments.not_disputable',
        'Solo se registra un contracargo sobre el cobro principal de un pedido pagado',
      );
    }
    if (this.activeDispute() !== null) {
      return err(DomainError.conflict('payments.dispute_open', 'El cobro ya tiene un contracargo abierto'));
    }
    if (this.props.refunds.some((refund) => refund.status === 'pending')) {
      return err(
        DomainError.conflict(
          'payments.refund_in_progress',
          'Hay una devolución pendiente de confirmar: concilia el pago antes de registrar el contracargo',
        ),
      );
    }
    const disputable = this.props.amountCents - this.returnedCents();
    if (
      !Number.isSafeInteger(input.amountCents) ||
      input.amountCents <= 0 ||
      input.amountCents > disputable
    ) {
      return err(
        DomainError.validation('payments.invalid_dispute_amount', 'El monto del contracargo no es válido', {
          disputableCents: disputable,
        }),
      );
    }
    const reason = normalize(input.reason);
    if (reason !== null && reason.length > DISPUTE_LIMITS.reason) {
      return err(DomainError.validation('payments.invalid_dispute', 'El motivo admite hasta 250 caracteres'));
    }
    const providerDisputeId = normalize(input.providerDisputeId);
    if (providerDisputeId !== null && providerDisputeId.length > DISPUTE_LIMITS.providerDisputeId) {
      return err(
        DomainError.validation(
          'payments.invalid_dispute',
          'El id del contracargo admite hasta 80 caracteres',
        ),
      );
    }
    if (
      this.props.disputes.some((d) => providerDisputeId !== null && d.providerDisputeId === providerDisputeId)
    ) {
      return err(DomainError.conflict('payments.dispute_exists', 'Ese contracargo ya está registrado'));
    }
    this.props = {
      ...this.props,
      status: 'disputed',
      disputes: [
        ...this.props.disputes,
        {
          id: input.disputeId,
          amountCents: input.amountCents,
          reason,
          providerDisputeId,
          status: 'open',
          evidenceDueAt: input.evidenceDueAt,
          evidence: null,
          openedAt: input.now,
          resolvedAt: null,
        },
      ],
    };
    return ok(undefined);
  }

  /** Anota la defensa presentada a la pasarela (se puede corregir mientras siga en curso). */
  submitDisputeEvidence(input: {
    disputeId: string;
    notes: string;
    staffId: string | null;
    now: Date;
  }): Result<void, DomainError> {
    const dispute = this.disputeInProgress(input.disputeId);
    if (!dispute.ok) return dispute;
    const notes = input.notes.trim();
    if (notes.length < 3 || notes.length > DISPUTE_LIMITS.evidence) {
      return err(
        DomainError.validation(
          'payments.invalid_dispute_evidence',
          'Describe la defensa (de 3 a 4000 caracteres)',
        ),
      );
    }
    this.replaceDispute(input.disputeId, {
      status: 'evidence_submitted',
      evidence: { notes, submittedAt: input.now, submittedById: input.staffId },
    });
    return ok(undefined);
  }

  /** La pasarela informó el resultado: ganado (vuelve el dinero) o perdido (cuenta como devuelto). */
  resolveDispute(input: {
    disputeId: string;
    outcome: DisputeOutcome;
    now: Date;
  }): Result<DisputeProps, DomainError> {
    const dispute = this.disputeInProgress(input.disputeId);
    if (!dispute.ok) return dispute;
    this.replaceDispute(input.disputeId, { status: input.outcome, resolvedAt: input.now });
    this.props = { ...this.props, status: this.settledStatus() };
    return ok(this.props.disputes.find((d) => d.id === input.disputeId)!);
  }

  hasDispute(disputeId: string): boolean {
    return this.props.disputes.some((dispute) => dispute.id === disputeId);
  }

  private disputeInProgress(disputeId: string): Result<DisputeProps, DomainError> {
    const dispute = this.props.disputes.find((d) => d.id === disputeId);
    if (dispute === undefined) {
      return err(DomainError.notFound('payments.dispute_not_found', 'No encontramos ese contracargo'));
    }
    if (dispute.status === 'won' || dispute.status === 'lost') {
      return err(DomainError.conflict('payments.dispute_closed', 'El contracargo ya se resolvió'));
    }
    return ok(dispute);
  }

  private replaceDispute(disputeId: string, change: Partial<DisputeProps>): void {
    this.props = {
      ...this.props,
      disputes: this.props.disputes.map((d) => (d.id === disputeId ? { ...d, ...change } : d)),
    };
  }

  /** Estado de un cobro ya pagado según lo que salió de él y si hay un contracargo en curso. */
  private settledStatus(): PaymentStatus {
    if (this.activeDispute() !== null) return 'disputed';
    const returned = this.returnedCents();
    if (returned >= this.props.amountCents) return 'refunded';
    return returned > 0 ? 'partially_refunded' : 'paid';
  }

  private pendingRefund(refundId: string): RefundProps | undefined {
    return this.props.refunds.find((refund) => refund.id === refundId && refund.status === 'pending');
  }

  private markPaid(charge: ChargeDetails, now: Date): void {
    this.props = {
      ...this.props,
      status: 'paid',
      providerChargeId: charge.chargeId,
      cardBrand: charge.cardBrand,
      cardLast4: charge.cardLast4,
      cardBin: charge.cardBin,
      installments: charge.installments,
      providerFeeCents: charge.feeCents,
      failureCode: null,
      failureMessage: null,
      paidAt: now,
    };
  }

  /** Actualiza el intento indicado o, si no se sabe cuál, el que tenga ese cargo o el que esté en curso. */
  private updateAttempt(
    attemptId: string | null,
    chargeId: string | null,
    change: (attempt: PaymentAttemptProps) => PaymentAttemptProps,
  ): void {
    const target =
      this.props.attempts.find((a) => a.id === attemptId) ??
      (chargeId === null ? undefined : this.props.attempts.find((a) => a.chargeId === chargeId)) ??
      this.props.attempts.findLast((a) => a.status === 'pending' || a.status === 'requires_action');
    if (target === undefined) return;
    this.props = {
      ...this.props,
      attempts: this.props.attempts.map((attempt) => (attempt.id === target.id ? change(attempt) : attempt)),
    };
  }
}
