import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { formatDecimal, parseDecimal, roundDiv } from '../../purchasing/domain/amounts';
import { type LineMatch } from './matching';
import { type UblInvoice, type UblInvoiceLine } from './ubl-invoice';

/**
 * Factura de proveedor registrada desde su XML (doc 14 §6–§7, §9.2) con su cuenta por pagar, sus
 * cuotas y la detracción. Se paga solo cuando no está retenida: una factura **sin OC** (gasto) o
 * con **excepciones** en el match de 3 vías necesita aprobación (motor `approvals`, tipo
 * `supplier_invoice`), y una **disconformidad** (factura negociable, Ley 29623) también la retiene.
 */
export type InvoiceStatus = 'validated' | 'on_hold' | 'cancelled';
export type InvoiceMatchStatus = 'matched' | 'exception' | 'approved_exception' | 'not_required';
export type ApprovalState = 'pending' | 'approved' | 'rejected';
export type PayableStatus = 'open' | 'scheduled' | 'partially_paid' | 'paid' | 'on_hold' | 'cancelled';
export type DetractionStatus = 'pending' | 'deposited';

export const APPROVAL_DOCUMENT_TYPE = 'supplier_invoice';
/** Plazo para la disconformidad de una factura negociable (Ley 29623, art. 7). */
export const DISCONFORMITY_BUSINESS_DAYS = 8;

export interface InvoiceLineProps extends UblInvoiceLine {
  readonly id: string;
  readonly match: LineMatch | null;
}

export interface InstallmentProps {
  readonly id: string;
  readonly number: number;
  readonly dueDate: IsoDate;
  readonly amountCents: number;
  readonly paidCents: number;
  readonly status: PayableStatus;
}

export interface PayableProps {
  readonly id: string;
  readonly totalCents: number;
  readonly netToPayCents: number;
  readonly paidCents: number;
  readonly status: PayableStatus;
  readonly holdReason: string | null;
  readonly installments: readonly InstallmentProps[];
}

export interface DetractionProps {
  readonly id: string;
  readonly typeId: string;
  readonly code: string;
  /** Porcentaje con 4 decimales, como texto ("12.0000"). */
  readonly ratePercent: string;
  readonly baseAmountCents: number;
  readonly amountCents: number;
  readonly dueDate: IsoDate;
  readonly status: DetractionStatus;
  readonly depositedAt: IsoDate | null;
  readonly certificateNumber: string | null;
  readonly depositAccount: string | null;
}

export interface SupplierInvoiceProps {
  readonly id: string;
  readonly supplierId: string;
  readonly purchaseOrderId: string | null;
  readonly sunatDocCode: '01' | '91';
  readonly series: string;
  readonly number: string;
  readonly issueDate: IsoDate;
  readonly dueDate: IsoDate | null;
  readonly receivedAt: Date;
  /** Periodo del registro de compras (mes de recepción en Lima), "YYYY-MM". */
  readonly taxPeriod: string;
  readonly currency: 'PEN' | 'USD';
  /** Tipo de cambio venta SUNAT de la fecha de emisión (6 decimales), solo en USD si existe. */
  readonly exchangeRate: string | null;
  readonly taxableBaseCents: number;
  readonly igvCents: number;
  readonly nonTaxableCents: number;
  readonly iscCents: number;
  readonly icbperCents: number;
  readonly otherTaxesCents: number;
  readonly totalCents: number;
  readonly paymentForm: 'contado' | 'credito';
  readonly netPendingCents: number | null;
  readonly isNegotiable: boolean;
  readonly conformityStatus: 'pending' | 'disconformity' | null;
  readonly conformityDeadline: IsoDate | null;
  readonly disconformityAt: Date | null;
  readonly disconformityReason: string | null;
  readonly matchStatus: InvoiceMatchStatus;
  readonly approval: ApprovalState | null;
  /** Solicitud abierta en `approvals` para la aprobación pendiente. */
  readonly approvalRequestId: string | null;
  readonly status: InvoiceStatus;
  /** Motivo de la última decisión (rechazo de la aprobación, anulación). */
  readonly statusReason: string | null;
  readonly notes: string | null;
  /** Categoría de gasto (su cuenta contable; p. ej., los costos vinculados de una importación). */
  readonly expenseCategoryId: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly cancelledAt: Date | null;
  readonly lines: readonly InvoiceLineProps[];
  readonly payable: PayableProps;
  readonly detraction: DetractionProps | null;
  readonly version: number;
}

export interface DetractionRule {
  readonly id: string;
  readonly code: string;
  readonly ratePercent: string;
  readonly minimumAmountCents: number;
}

export interface RegisterInput {
  readonly ubl: UblInvoice;
  readonly supplierId: string;
  readonly purchaseOrderId: string | null;
  /** Resultado del match por número de línea (null = sin OC). */
  readonly matches: ReadonlyMap<number, LineMatch> | null;
  readonly exchangeRate: string | null;
  readonly detractionRule: DetractionRule | null;
  readonly detractionDueDate: IsoDate | null;
  readonly conformityDeadline: IsoDate | null;
  readonly notes: string | null;
  readonly expenseCategoryId?: string | null;
  readonly createdBy: string;
  readonly now: Date;
  readonly newId: () => string;
}

/** La detracción se deposita sin decimales (SUNAT): se tolera ±S/ 1 frente a la calculada. */
const DETRACTION_TOLERANCE_CENTS = 100;

const rule = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.businessRule(code, message, details));

function readDetraction(
  input: RegisterInput,
  newId: () => string,
): Result<DetractionProps | null, DomainError> {
  const declared = input.ubl.detraction;
  if (declared === null) return ok(null);
  const detractionRule = input.detractionRule;
  if (detractionRule === null || input.detractionDueDate === null) {
    return rule('payables.detraction_type_unknown', 'El código de detracción no está configurado', {
      code: declared.code,
    });
  }
  if (input.ubl.currency !== 'PEN') {
    return rule(
      'payables.detraction_usd_unsupported',
      'Las facturas en dólares con detracción aún no se registran: hacerlo a mano con el contador',
    );
  }
  const rate = parseDecimal(detractionRule.ratePercent, 4, 3) ?? 0n;
  const expected = Number(roundDiv(BigInt(input.ubl.payableCents) * rate, 1_000_000n));
  if (Math.abs(expected - declared.amountCents) > DETRACTION_TOLERANCE_CENTS) {
    return rule(
      'payables.detraction_amount_mismatch',
      'La detracción del XML no coincide con la tasa vigente',
      {
        expectedCents: expected,
        declaredCents: declared.amountCents,
        ratePercent: detractionRule.ratePercent,
      },
    );
  }
  return ok({
    id: newId(),
    typeId: detractionRule.id,
    code: detractionRule.code,
    ratePercent: formatDecimal(rate, 4),
    baseAmountCents: input.ubl.payableCents,
    amountCents: declared.amountCents,
    dueDate: input.detractionDueDate,
    status: 'pending',
    depositedAt: null,
    certificateNumber: null,
    depositAccount: declared.account,
  });
}

function buildInstallments(
  ubl: UblInvoice,
  netToPay: number,
  newId: () => string,
): Result<InstallmentProps[], DomainError> {
  if (ubl.paymentForm === 'contado') {
    return ok([
      {
        id: newId(),
        number: 1,
        dueDate: ubl.dueDate ?? ubl.issueDate,
        amountCents: netToPay,
        paidCents: 0,
        status: 'open',
      },
    ]);
  }
  if (ubl.netPendingCents !== netToPay) {
    return rule(
      'payables.net_pending_mismatch',
      'El monto pendiente del XML no es el total menos la detracción',
      {
        netPendingCents: ubl.netPendingCents,
        netToPayCents: netToPay,
      },
    );
  }
  return ok(
    ubl.installments.map((installment) => ({
      id: newId(),
      number: installment.number,
      dueDate: installment.dueDate,
      amountCents: installment.amountCents,
      paidCents: 0,
      status: 'open' as const,
    })),
  );
}

export class SupplierInvoice {
  private constructor(private state: SupplierInvoiceProps) {}

  static restore(props: SupplierInvoiceProps): SupplierInvoice {
    return new SupplierInvoice(props);
  }

  static register(input: RegisterInput): Result<SupplierInvoice, DomainError> {
    const { ubl, newId } = input;
    const detraction = readDetraction(input, newId);
    if (!detraction.ok) return detraction;
    const netToPay = ubl.payableCents - (detraction.value?.amountCents ?? 0);
    const installments = buildInstallments(ubl, netToPay, newId);
    if (!installments.ok) return installments;

    const lines: InvoiceLineProps[] = ubl.lines.map((line) => ({
      ...line,
      id: newId(),
      match: input.matches?.get(line.lineNumber) ?? null,
    }));
    const hasException = lines.some((line) => line.match !== null && line.match.result !== 'match');
    const matchStatus: InvoiceMatchStatus =
      input.matches === null ? 'not_required' : hasException ? 'exception' : 'matched';
    // Factura negociable (Ley 29623): solo la factura electrónica peruana al crédito.
    const negotiable = ubl.docCode === '01' && ubl.paymentForm === 'credito';

    const invoice = new SupplierInvoice({
      id: newId(),
      supplierId: input.supplierId,
      purchaseOrderId: input.purchaseOrderId,
      sunatDocCode: ubl.docCode,
      series: ubl.series,
      number: ubl.number,
      issueDate: ubl.issueDate,
      dueDate: ubl.dueDate,
      receivedAt: input.now,
      taxPeriod: limaDate(input.now).slice(0, 7),
      currency: ubl.currency,
      exchangeRate: ubl.currency === 'USD' ? input.exchangeRate : null,
      taxableBaseCents: ubl.taxableCents,
      igvCents: ubl.igvCents,
      nonTaxableCents: ubl.exoneratedCents + ubl.unaffectedCents,
      iscCents: ubl.iscCents,
      icbperCents: ubl.icbperCents,
      otherTaxesCents: ubl.otherTaxesCents,
      totalCents: ubl.payableCents,
      paymentForm: ubl.paymentForm,
      netPendingCents: ubl.netPendingCents,
      isNegotiable: negotiable,
      conformityStatus: negotiable ? 'pending' : null,
      conformityDeadline: negotiable ? input.conformityDeadline : null,
      disconformityAt: null,
      disconformityReason: null,
      matchStatus,
      approval: matchStatus === 'matched' ? null : 'pending',
      approvalRequestId: null,
      status: 'validated',
      statusReason: null,
      notes: input.notes,
      expenseCategoryId: input.expenseCategoryId ?? null,
      createdBy: input.createdBy,
      createdAt: input.now,
      cancelledAt: null,
      lines,
      payable: {
        id: newId(),
        totalCents: ubl.payableCents,
        netToPayCents: netToPay,
        paidCents: 0,
        status: 'open',
        holdReason: null,
        installments: installments.value,
      },
      detraction: detraction.value,
      version: 0,
    });
    invoice.refreshHold();
    return ok(invoice);
  }

  get id(): string {
    return this.state.id;
  }

  get version(): number {
    return this.state.version;
  }

  get number(): string {
    return `${this.state.series}-${this.state.number}`;
  }

  get needsApproval(): boolean {
    return this.state.approval === 'pending';
  }

  /** Motivo por el que pide aprobación (para quien decide). */
  get approvalReason(): string {
    return this.state.matchStatus === 'not_required'
      ? 'Gasto sin orden de compra'
      : 'Excepción en el match de 3 vías (precio, cantidad u OC)';
  }

  toProps(): SupplierInvoiceProps {
    return this.state;
  }

  /**
   * Volver a pedir la aprobación tras un rechazo (p. ej. el proveedor aclaró la diferencia) o si no
   * se pudo abrir la solicitud al registrarla.
   */
  requestApprovalAgain(): Result<void, DomainError> {
    if (this.state.status === 'cancelled') return this.cancelledError();
    const orphan = this.state.approval === 'pending' && this.state.approvalRequestId === null;
    if (this.state.approval !== 'rejected' && !orphan) {
      return rule(
        'payables.approval_not_rejected',
        'Solo se vuelve a pedir la aprobación de una factura rechazada',
      );
    }
    this.state = { ...this.state, approval: 'pending', approvalRequestId: null, statusReason: null };
    this.refreshHold();
    this.touch();
    return ok(undefined);
  }

  /** Anota la solicitud abierta en `approvals` (no cambia la versión). */
  linkApproval(requestId: string): void {
    this.state = { ...this.state, approvalRequestId: requestId };
  }

  /**
   * Resultado de la aprobación (`ApprovalRequestClosed`, o la automática al pedirla). Devuelve false
   * si ya no aplica (anulada, sin aprobación pendiente o de otra solicitud).
   */
  approvalClosed(
    requestId: string,
    outcome: 'approved' | 'rejected' | 'cancelled',
    comment: string | null,
  ): boolean {
    if (this.state.status === 'cancelled' || this.state.approval !== 'pending') return false;
    if (this.state.approvalRequestId !== requestId) return false;
    if (outcome === 'approved') {
      this.state = {
        ...this.state,
        approval: 'approved',
        matchStatus: this.state.matchStatus === 'exception' ? 'approved_exception' : this.state.matchStatus,
      };
    } else {
      const label = outcome === 'rejected' ? 'Rechazada' : 'Solicitud retirada';
      this.state = {
        ...this.state,
        approval: 'rejected',
        statusReason: comment === null || comment === '' ? label : `${label}: ${comment}`.slice(0, 500),
      };
    }
    this.refreshHold();
    this.touch();
    return true;
  }

  /** Disconformidad de una factura negociable dentro de los 8 días hábiles desde su recepción. */
  registerDisconformity(reason: string, now: Date): Result<void, DomainError> {
    if (this.state.status === 'cancelled') return this.cancelledError();
    const text = reason.trim();
    if (text.length < 10 || text.length > 500) {
      return err(
        DomainError.validation('payables.reason_required', 'Indica el motivo (10 a 500 caracteres)'),
      );
    }
    if (!this.state.isNegotiable || this.state.conformityDeadline === null) {
      return rule('payables.not_negotiable', 'Solo una factura al crédito admite disconformidad');
    }
    if (this.state.conformityStatus === 'disconformity') {
      return err(
        DomainError.conflict('payables.disconformity_exists', 'La disconformidad ya está registrada'),
      );
    }
    if (limaDate(now) > this.state.conformityDeadline) {
      return rule(
        'payables.conformity_deadline_passed',
        'Venció el plazo de 8 días hábiles: la conformidad se presume',
        {
          deadline: this.state.conformityDeadline,
        },
      );
    }
    this.state = {
      ...this.state,
      conformityStatus: 'disconformity',
      disconformityAt: now,
      disconformityReason: text,
    };
    this.refreshHold();
    this.touch();
    return ok(undefined);
  }

  /** Anula una factura registrada por error (sin pagos ni detracción depositada). */
  cancel(reason: string, now: Date): Result<void, DomainError> {
    if (this.state.status === 'cancelled') return this.cancelledError();
    const text = reason.trim();
    if (text.length < 3 || text.length > 500) {
      return err(DomainError.validation('payables.reason_required', 'Indica el motivo (3 a 500 caracteres)'));
    }
    if (this.state.approval === 'pending') {
      return err(
        DomainError.conflict(
          'payables.approval_pending',
          'Primero retira la solicitud de aprobación en /approvals',
        ),
      );
    }
    if (this.state.payable.paidCents > 0 || this.state.detraction?.status === 'deposited') {
      return rule('payables.invoice_has_payments', 'La factura ya tiene pagos o la detracción depositada');
    }
    this.state = {
      ...this.state,
      status: 'cancelled',
      statusReason: text,
      cancelledAt: now,
      payable: {
        ...this.state.payable,
        status: 'cancelled',
        holdReason: null,
        installments: this.state.payable.installments.map((installment) => ({
          ...installment,
          status: 'cancelled',
        })),
      },
    };
    this.touch();
    return ok(undefined);
  }

  /** Constancia del depósito de la detracción en el Banco de la Nación. */
  depositDetraction(
    input: {
      readonly depositedAt: IsoDate;
      readonly certificateNumber: string;
      readonly depositAccount: string | null;
    },
    now: Date,
  ): Result<void, DomainError> {
    const detraction = this.state.detraction;
    if (detraction === null)
      return err(DomainError.notFound('payables.detraction_not_found', 'La factura no tiene detracción'));
    if (this.state.status === 'cancelled') return this.cancelledError();
    if (detraction.status === 'deposited') {
      return err(DomainError.conflict('payables.detraction_deposited', 'La detracción ya está depositada'));
    }
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(input.depositedAt) ||
      input.depositedAt > limaDate(now) ||
      input.depositedAt < this.state.issueDate
    ) {
      return err(
        DomainError.validation(
          'payables.invalid_deposit_date',
          'La fecha del depósito no puede ser futura ni anterior a la emisión',
        ),
      );
    }
    const certificate = input.certificateNumber.trim();
    if (!/^\d{1,30}$/.test(certificate)) {
      return err(
        DomainError.validation(
          'payables.invalid_certificate',
          'Número de constancia inválido (solo dígitos)',
        ),
      );
    }
    this.state = {
      ...this.state,
      detraction: {
        ...detraction,
        status: 'deposited',
        depositedAt: input.depositedAt,
        certificateNumber: certificate,
        depositAccount: input.depositAccount ?? detraction.depositAccount,
      },
    };
    this.touch();
    return ok(undefined);
  }

  private refreshHold(): void {
    if (this.state.status === 'cancelled') return;
    const reasons: string[] = [];
    if (this.state.approval === 'pending') reasons.push(`Por aprobar: ${this.approvalReason}`);
    if (this.state.approval === 'rejected') reasons.push(this.state.statusReason ?? 'Rechazada');
    if (this.state.conformityStatus === 'disconformity') reasons.push('Disconformidad registrada');
    const held = reasons.length > 0;
    const payable = this.state.payable;
    this.state = {
      ...this.state,
      status: held ? 'on_hold' : 'validated',
      payable: {
        ...payable,
        status: paymentStatusOf(payable.netToPayCents, payable.paidCents, held),
        holdReason: held ? reasons.join(' · ').slice(0, 250) : null,
        installments: payable.installments.map((installment) => ({
          ...installment,
          status: paymentStatusOf(installment.amountCents, installment.paidCents, held),
        })),
      },
    };
  }

  private cancelledError() {
    return err(DomainError.conflict('payables.invoice_cancelled', 'La factura está anulada'));
  }

  private touch(): void {
    this.state = { ...this.state, version: this.state.version + 1 };
  }
}

/**
 * Estado de una cuota o de la cuenta por pagar según lo pagado: lo pagado por completo sigue
 * `paid` aunque la factura se retenga; lo demás queda `on_hold` mientras haya un motivo.
 */
export function paymentStatusOf(amountCents: number, paidCents: number, held: boolean): PayableStatus {
  if (paidCents >= amountCents) return 'paid';
  if (held) return 'on_hold';
  return paidCents > 0 ? 'partially_paid' : 'open';
}

/**
 * Plazo del depósito de la detracción (comprador): el quinto día hábil (configurable) del mes
 * siguiente al de la anotación en el registro de compras (mes de recepción). Se cuenta desde el
 * último día de ese mes con `addBusinessDays`.
 */
export function lastDayOfMonth(date: IsoDate): IsoDate {
  const [year, month] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}
