import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

/** Tipo de documento en el motor de aprobaciones (doc 14 §8.1: control dual siempre). */
export const APPROVAL_DOCUMENT_TYPE = 'payment_batch';
export const MAX_BATCH_INSTALLMENTS = 200;
export const BATCH_LIMITS = { notes: 500, reason: 500, failureReason: 250 } as const;

export type BatchCurrency = 'PEN' | 'USD';
export type BatchStatus = 'draft' | 'pending_approval' | 'approved' | 'executing' | 'completed' | 'cancelled';
/** `confirmed`: el pago hecho ya se vio en el extracto del banco (conciliación). */
export type PaymentStatus = 'draft' | 'approved' | 'sent' | 'confirmed' | 'failed' | 'voided';
/** Medios del sistema financiero (bancarización, doc 14 §9.1) y efectivo solo bajo el umbral. */
export const PAYMENT_MEDIA = ['transfer', 'deposit', 'check', 'cash'] as const;
export type PaymentMedium = (typeof PAYMENT_MEDIA)[number];
export type SourceAccountKind = 'current' | 'savings' | 'detraction';

/** Estados de cuota que se pueden pagar. */
const PAYABLE_STATUSES = new Set(['open', 'partially_paid']);
const OPERATION_NUMBER = /^[A-Za-z0-9-]{1,40}$/;
const MAX_BANK_FEE_CENTS = 100_000_000;

export interface SourceAccount {
  readonly id: string;
  readonly currency: string;
  readonly kind: SourceAccountKind;
  readonly isActive: boolean;
}

/** Cuota pedida para el lote, con su estado al armarlo (la arma la aplicación). */
export interface InstallmentCandidate {
  readonly installmentId: string;
  readonly payableId: string;
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  /** Total de la obligación (factura): decide la bancarización. */
  readonly invoiceTotalCents: number;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly supplierActive: boolean;
  readonly currency: string;
  readonly status: string;
  readonly balanceCents: number;
  /** Lo ya tomado por otros lotes vigentes que aún no se pagó. */
  readonly reservedCents: number;
  /** Cuenta verificada y activa del proveedor en la moneda del lote. */
  readonly supplierAccountId: string | null;
}

export interface BatchLineInput {
  readonly installmentId: string;
  /** null = todo lo disponible de la cuota. */
  readonly amountCents: number | null;
}

export interface Allocation {
  readonly id: string;
  readonly installmentId: string;
  readonly payableId: string;
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  readonly invoiceTotalCents: number;
  readonly amountCents: number;
}

export interface PaymentProps {
  readonly id: string;
  readonly number: string;
  readonly supplierId: string;
  readonly supplierAccountId: string;
  readonly medium: PaymentMedium | null;
  readonly operationNumber: string | null;
  readonly paymentDate: IsoDate | null;
  readonly amountCents: number;
  readonly exchangeRate: string | null;
  readonly bankFeeCents: number;
  readonly status: PaymentStatus;
  readonly failureReason: string | null;
  readonly sentAt: Date | null;
  readonly allocations: readonly Allocation[];
}

export interface PaymentBatchProps {
  readonly id: string;
  readonly number: string;
  readonly status: BatchStatus;
  readonly statusReason: string | null;
  readonly currency: BatchCurrency;
  readonly scheduledDate: IsoDate;
  readonly sourceAccountId: string;
  readonly totalCents: number;
  readonly approvalRequestId: string | null;
  readonly preparedBy: string;
  readonly approvedAt: Date | null;
  readonly executedAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly notes: string | null;
  readonly createdAt: Date;
  readonly version: number;
  readonly payments: readonly PaymentProps[];
}

export interface CreateBatchInput {
  readonly id: string;
  readonly number: string;
  /** Números para los pagos (uno por proveedor), en orden. */
  readonly paymentNumbers: readonly string[];
  readonly newId: () => string;
  readonly sourceAccount: SourceAccount;
  readonly scheduledDate: IsoDate;
  readonly notes: string | null;
  readonly lines: readonly BatchLineInput[];
  readonly candidates: ReadonlyMap<string, InstallmentCandidate>;
  readonly preparedBy: string;
  readonly today: IsoDate;
  readonly now: Date;
}

export interface ExecutionInput {
  readonly paymentDate: IsoDate;
  readonly medium: string;
  readonly operationNumber: string | null;
  readonly bankFeeCents: number;
  /** Tipo de cambio del día en dólares (SUNAT venta); null en soles o si no hay. */
  readonly exchangeRate: string | null;
}

/** Estado actual de las cuotas que paga, leído al registrar la ejecución. */
export interface InstallmentState {
  readonly status: string;
  readonly balanceCents: number;
}

export interface ExecutionContext {
  readonly today: IsoDate;
  readonly installments: ReadonlyMap<string, InstallmentState>;
  /** Umbral de bancarización en la moneda del lote (céntimos); null si no hay parámetro. */
  readonly bancarizationThresholdCents: number | null;
  readonly now: Date;
}

const invalid = (code: string, message: string) => err(DomainError.validation(code, message));
const conflict = (code: string, message: string) => err(DomainError.conflict(code, message));

function validReason(reason: string, max: number): string | null {
  const text = reason.trim();
  return text.length >= 3 && text.length <= max ? text : null;
}

function checkCandidate(
  line: BatchLineInput,
  candidate: InstallmentCandidate | undefined,
  currency: string,
): Result<number, DomainError> {
  if (candidate === undefined) {
    return invalid('treasury.installment_not_found', `La cuota ${line.installmentId} no existe`);
  }
  const label = `La cuota de ${candidate.invoiceNumber}`;
  if (candidate.currency !== currency) {
    return invalid(
      'treasury.currency_mismatch',
      `${label} es en ${candidate.currency}; el lote es en ${currency}`,
    );
  }
  if (!PAYABLE_STATUSES.has(candidate.status)) {
    return invalid('treasury.installment_not_payable', `${label} no se puede pagar (${candidate.status})`);
  }
  if (!candidate.supplierActive) {
    return invalid('treasury.supplier_not_active', `${candidate.supplierName} no está activo`);
  }
  if (candidate.supplierAccountId === null) {
    return invalid(
      'treasury.supplier_account_missing',
      `${candidate.supplierName} no tiene una cuenta verificada en ${currency}`,
    );
  }
  const available = candidate.balanceCents - candidate.reservedCents;
  const amount = line.amountCents ?? available;
  if (!Number.isInteger(amount) || amount < 1 || amount > available) {
    return invalid(
      'treasury.amount_exceeds_balance',
      `${label}: se puede pagar hasta ${Math.max(available, 0)} céntimos (saldo menos lo tomado por otros lotes)`,
    );
  }
  return ok(amount);
}

export class PaymentBatch {
  private constructor(private state: PaymentBatchProps) {}

  /** Arma el lote en borrador: un pago por proveedor con las cuotas que cubre. */
  static create(input: CreateBatchInput): Result<PaymentBatch, DomainError> {
    const account = input.sourceAccount;
    if (!account.isActive || account.kind === 'detraction') {
      return invalid(
        'treasury.invalid_source_account',
        'La cuenta de origen no está activa o es de detracciones',
      );
    }
    if (account.currency !== 'PEN' && account.currency !== 'USD') {
      return invalid('treasury.invalid_source_account', 'La cuenta de origen debe ser en PEN o USD');
    }
    if (input.scheduledDate < input.today) {
      return invalid('treasury.invalid_scheduled_date', 'La fecha programada no puede ser pasada');
    }
    const notes = input.notes?.trim() || null;
    if (notes !== null && notes.length > BATCH_LIMITS.notes) {
      return invalid('treasury.invalid_notes', `Las notas tienen hasta ${BATCH_LIMITS.notes} caracteres`);
    }
    if (input.lines.length === 0 || input.lines.length > MAX_BATCH_INSTALLMENTS) {
      return invalid('treasury.invalid_lines', `El lote lleva de 1 a ${MAX_BATCH_INSTALLMENTS} cuotas`);
    }
    if (new Set(input.lines.map((line) => line.installmentId)).size !== input.lines.length) {
      return invalid('treasury.duplicate_installment', 'Una cuota aparece dos veces en el lote');
    }
    const bySupplier = new Map<string, { accountId: string; allocations: Allocation[] }>();
    for (const line of input.lines) {
      const candidate = input.candidates.get(line.installmentId);
      const amount = checkCandidate(line, candidate, account.currency);
      if (!amount.ok) return amount;
      const c = candidate!;
      const group = bySupplier.get(c.supplierId) ?? { accountId: c.supplierAccountId!, allocations: [] };
      group.allocations.push({
        id: input.newId(),
        installmentId: c.installmentId,
        payableId: c.payableId,
        invoiceId: c.invoiceId,
        invoiceNumber: c.invoiceNumber,
        invoiceTotalCents: c.invoiceTotalCents,
        amountCents: amount.value,
      });
      bySupplier.set(c.supplierId, group);
    }
    if (input.paymentNumbers.length < bySupplier.size) {
      throw new Error('Faltan números de pago para el lote');
    }
    const payments = [...bySupplier.entries()].map(([supplierId, group], index): PaymentProps => ({
      id: input.newId(),
      number: input.paymentNumbers[index]!,
      supplierId,
      supplierAccountId: group.accountId,
      medium: null,
      operationNumber: null,
      paymentDate: null,
      amountCents: group.allocations.reduce((sum, a) => sum + a.amountCents, 0),
      exchangeRate: null,
      bankFeeCents: 0,
      status: 'draft',
      failureReason: null,
      sentAt: null,
      allocations: group.allocations,
    }));
    return ok(
      new PaymentBatch({
        id: input.id,
        number: input.number,
        status: 'draft',
        statusReason: null,
        currency: account.currency,
        scheduledDate: input.scheduledDate,
        sourceAccountId: account.id,
        totalCents: payments.reduce((sum, p) => sum + p.amountCents, 0),
        approvalRequestId: null,
        preparedBy: input.preparedBy,
        approvedAt: null,
        executedAt: null,
        cancelledAt: null,
        notes,
        createdAt: input.now,
        version: 0,
        payments,
      }),
    );
  }

  static restore(props: PaymentBatchProps): PaymentBatch {
    return new PaymentBatch(props);
  }

  get id(): string {
    return this.state.id;
  }

  get version(): number {
    return this.state.version;
  }

  toProps(): PaymentBatchProps {
    return this.state;
  }

  payment(paymentId: string): PaymentProps | undefined {
    return this.state.payments.find((payment) => payment.id === paymentId);
  }

  /** Borrador → por aprobar (la aplicación pide la aprobación y la vincula). */
  submit(): Result<void, DomainError> {
    if (this.state.status !== 'draft') return this.statusError('enviar a aprobación');
    this.state = { ...this.state, status: 'pending_approval', statusReason: null };
    this.touch();
    return ok(undefined);
  }

  linkApproval(requestId: string): void {
    this.state = { ...this.state, approvalRequestId: requestId };
  }

  /** Aplica el cierre de la solicitud; false si no corresponde a este lote. */
  approvalClosed(
    requestId: string,
    outcome: 'approved' | 'rejected' | 'cancelled',
    comment: string | null,
    now: Date,
  ): boolean {
    if (this.state.status !== 'pending_approval' || this.state.approvalRequestId !== requestId) return false;
    if (outcome === 'approved') {
      this.state = {
        ...this.state,
        status: 'approved',
        approvedAt: now,
        payments: this.state.payments.map((payment) => ({ ...payment, status: 'approved' })),
      };
    } else {
      const reason =
        outcome === 'rejected' ? `Rechazado: ${comment ?? 'sin comentario'}` : 'Solicitud retirada';
      this.state = { ...this.state, status: 'draft', statusReason: reason.slice(0, BATCH_LIMITS.reason) };
    }
    this.touch();
    return true;
  }

  /** Anula un lote sin pagos hechos; libera sus cuotas. */
  cancel(reason: string, now: Date): Result<void, DomainError> {
    const text = validReason(reason, BATCH_LIMITS.reason);
    if (text === null) return invalid('treasury.invalid_reason', 'El motivo tiene de 3 a 500 caracteres');
    if (this.state.status === 'pending_approval') {
      return conflict('treasury.approval_pending', 'Retira primero la solicitud de aprobación');
    }
    if (this.state.status !== 'draft' && this.state.status !== 'approved') return this.statusError('anular');
    this.state = {
      ...this.state,
      status: 'cancelled',
      statusReason: text,
      cancelledAt: now,
      payments: this.state.payments.map((payment) => ({ ...payment, status: 'voided' })),
    };
    this.touch();
    return ok(undefined);
  }

  /** Registra el pago hecho en la banca por internet (doc 14 §8.1 paso 5). */
  registerExecution(
    paymentId: string,
    input: ExecutionInput,
    context: ExecutionContext,
  ): Result<void, DomainError> {
    const payment = this.executablePayment(paymentId);
    if (!payment.ok) return payment;
    const approvedOn = limaDate(this.state.approvedAt!);
    if (input.paymentDate > context.today || input.paymentDate < approvedOn) {
      return invalid(
        'treasury.invalid_payment_date',
        'La fecha del pago va desde la aprobación del lote hasta hoy',
      );
    }
    if (!(PAYMENT_MEDIA as readonly string[]).includes(input.medium)) {
      return invalid('treasury.invalid_medium', 'Medio de pago: transferencia, depósito, cheque o efectivo');
    }
    const medium = input.medium as PaymentMedium;
    const operationNumber = input.operationNumber?.trim() || null;
    if (medium !== 'cash' && (operationNumber === null || !OPERATION_NUMBER.test(operationNumber))) {
      return invalid('treasury.operation_number_required', 'Indica el número de operación (o de cheque)');
    }
    const threshold = context.bancarizationThresholdCents;
    if (
      medium === 'cash' &&
      payment.value.allocations.some((a) => threshold === null || a.invoiceTotalCents >= threshold)
    ) {
      return invalid(
        'treasury.bancarizacion_required',
        'Desde el umbral de bancarización se paga con un medio del sistema financiero',
      );
    }
    if (
      !Number.isInteger(input.bankFeeCents) ||
      input.bankFeeCents < 0 ||
      input.bankFeeCents > MAX_BANK_FEE_CENTS
    ) {
      return invalid('treasury.invalid_bank_fee', 'La comisión bancaria no es válida');
    }
    for (const allocation of payment.value.allocations) {
      const current = context.installments.get(allocation.installmentId);
      if (current === undefined || !PAYABLE_STATUSES.has(current.status)) {
        return conflict(
          'treasury.installment_not_payable',
          `La cuota de ${allocation.invoiceNumber} ya no se puede pagar (${current?.status ?? 'no existe'}); registra el pago como fallido`,
        );
      }
      if (current.balanceCents < allocation.amountCents) {
        return conflict(
          'treasury.amount_exceeds_balance',
          `La cuota de ${allocation.invoiceNumber} ya tiene otro pago`,
        );
      }
    }
    this.replacePayment({
      ...payment.value,
      status: 'sent',
      medium,
      operationNumber,
      paymentDate: input.paymentDate,
      bankFeeCents: input.bankFeeCents,
      exchangeRate: this.state.currency === 'USD' ? input.exchangeRate : null,
      sentAt: context.now,
    });
    this.afterResult(context.now);
    return ok(undefined);
  }

  /** El banco lo rechazó o no se hizo: las cuotas quedan libres para otro lote. */
  registerFailure(paymentId: string, reason: string, now: Date): Result<void, DomainError> {
    const payment = this.executablePayment(paymentId);
    if (!payment.ok) return payment;
    const text = validReason(reason, BATCH_LIMITS.failureReason);
    if (text === null) return invalid('treasury.invalid_reason', 'El motivo tiene de 3 a 250 caracteres');
    this.replacePayment({ ...payment.value, status: 'failed', failureReason: text });
    this.afterResult(now);
    return ok(undefined);
  }

  private executablePayment(paymentId: string): Result<PaymentProps, DomainError> {
    if (this.state.status !== 'approved' && this.state.status !== 'executing') {
      return this.statusError('registrar pagos');
    }
    const payment = this.payment(paymentId);
    if (payment === undefined)
      return err(DomainError.notFound('treasury.payment_not_found', 'El pago no existe'));
    if (payment.status !== 'approved') {
      return conflict(
        'treasury.payment_closed',
        `El pago ${payment.number} ya se registró (${payment.status})`,
      );
    }
    return ok(payment);
  }

  private replacePayment(next: PaymentProps): void {
    this.state = {
      ...this.state,
      payments: this.state.payments.map((payment) => (payment.id === next.id ? next : payment)),
    };
  }

  private afterResult(now: Date): void {
    const done = this.state.payments.every(
      (payment) => payment.status === 'sent' || payment.status === 'confirmed' || payment.status === 'failed',
    );
    this.state = { ...this.state, status: done ? 'completed' : 'executing', executedAt: done ? now : null };
    this.touch();
  }

  private statusError(action: string) {
    return conflict(
      'treasury.invalid_batch_status',
      `No se puede ${action} un lote en estado ${this.state.status}`,
    );
  }

  private touch(): void {
    this.state = { ...this.state, version: this.state.version + 1 };
  }
}
