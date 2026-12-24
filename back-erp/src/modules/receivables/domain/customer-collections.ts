import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

/**
 * Cobranza de los clientes B2B (doc 15 §6.2, §8.2 y §8.4). La cuenta por cobrar al cliente nace
 * con la factura (en la misma transacción, con las **mismas cuotas**: una sola fuente, §5.2) y la
 * bajan los cobros aplicados a sus cuotas. Aquí viven las reglas puras: el cobro, a qué cuotas se
 * aplica y qué paso de la secuencia de cobranza toca.
 */

export const RECEIPT_MEDIUMS = ['transfer', 'deposit', 'check', 'cash'] as const;
export type ReceiptMedium = (typeof RECEIPT_MEDIUMS)[number];

export type ReceiptStatus = 'unidentified' | 'identified' | 'partially_applied' | 'applied';

export const RECEIPT_LIMITS = {
  maxCents: 100_000_000_00,
  notes: 500,
  maxAgeDays: 366,
} as const;

const OPERATION_NUMBER = /^[A-Za-z0-9-]{1,40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

function addDays(date: IsoDate, days: number): IsoDate {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10) as IsoDate;
}

/** Días entre dos fechas de Lima (`to` − `from`). */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// ─── Cobro ─────────────────────────────────────────────────────────────────

export interface CustomerReceiptProps {
  readonly id: string;
  /** `COB-000001`. */
  readonly number: string;
  /** null: partida por identificar (nunca se pierde, §8.2). */
  readonly customerId: string | null;
  readonly companyBankAccountId: string | null;
  readonly medium: ReceiptMedium;
  readonly operationNumber: string | null;
  readonly receiptDate: IsoDate;
  readonly amountCents: number;
  readonly appliedCents: number;
  readonly notes: string | null;
  readonly createdByUserId: string;
  readonly version: number;
}

export interface ReceiptInput {
  readonly customerId: string | null;
  readonly companyBankAccountId: string | null;
  readonly medium: string;
  readonly operationNumber: string | null;
  readonly receiptDate: IsoDate;
  readonly amountCents: number;
  readonly notes: string | null;
}

export class CustomerReceipt {
  private constructor(private props: CustomerReceiptProps) {}

  static restore(props: CustomerReceiptProps): CustomerReceipt {
    return new CustomerReceipt(props);
  }

  /** Cobro recibido (en PEN). Sin cliente queda por identificar; el número de operación es obligatorio salvo en efectivo. */
  static register(input: {
    readonly id: string;
    readonly number: string;
    readonly receipt: ReceiptInput;
    readonly createdByUserId: string;
    readonly today: IsoDate;
  }): Result<CustomerReceipt, DomainError> {
    const r = input.receipt;
    if (!(RECEIPT_MEDIUMS as readonly string[]).includes(r.medium)) {
      return invalid('receivables.invalid_medium', 'Medio de cobro: transfer, deposit, check o cash');
    }
    const medium = r.medium as ReceiptMedium;
    if (!Number.isInteger(r.amountCents) || r.amountCents <= 0 || r.amountCents > RECEIPT_LIMITS.maxCents) {
      return invalid('receivables.invalid_amount', 'El monto debe ser un entero de céntimos mayor que 0');
    }
    if (
      !ISO.test(r.receiptDate) ||
      r.receiptDate > input.today ||
      r.receiptDate < addDays(input.today, -RECEIPT_LIMITS.maxAgeDays)
    ) {
      return invalid(
        'receivables.invalid_receipt_date',
        'La fecha del cobro no puede ser futura ni de hace más de un año',
      );
    }
    const operation = r.operationNumber?.trim() ?? '';
    if (operation !== '' && !OPERATION_NUMBER.test(operation)) {
      return invalid(
        'receivables.invalid_operation_number',
        'El número de operación admite letras, dígitos y guiones (hasta 40)',
      );
    }
    if (operation === '' && medium !== 'cash') {
      return invalid('receivables.operation_number_required', 'Indica el número de operación del banco');
    }
    const notes = r.notes?.trim() ?? '';
    if (notes.length > RECEIPT_LIMITS.notes) {
      return invalid('receivables.invalid_notes', 'Las notas admiten hasta 500 caracteres');
    }
    return ok(
      new CustomerReceipt({
        id: input.id,
        number: input.number,
        customerId: r.customerId,
        companyBankAccountId: r.companyBankAccountId,
        medium,
        operationNumber: operation === '' ? null : operation,
        receiptDate: r.receiptDate,
        amountCents: r.amountCents,
        appliedCents: 0,
        notes: notes === '' ? null : notes,
        createdByUserId: input.createdByUserId,
        version: 0,
      }),
    );
  }

  get id(): string {
    return this.props.id;
  }
  get customerId(): string | null {
    return this.props.customerId;
  }
  get version(): number {
    return this.props.version;
  }
  get availableCents(): number {
    return this.props.amountCents - this.props.appliedCents;
  }
  get status(): ReceiptStatus {
    const p = this.props;
    if (p.customerId === null) return 'unidentified';
    if (p.appliedCents === 0) return 'identified';
    return p.appliedCents === p.amountCents ? 'applied' : 'partially_applied';
  }

  snapshot(): CustomerReceiptProps {
    return this.props;
  }

  /** Identifica a quién pertenece una partida por identificar. */
  identify(customerId: string): Result<void, DomainError> {
    if (this.props.customerId === customerId) return ok(undefined);
    if (this.props.customerId !== null) {
      return err(
        DomainError.conflict(
          'receivables.receipt_identified',
          'El cobro ya está identificado con otro cliente',
        ),
      );
    }
    this.props = { ...this.props, customerId, version: this.props.version + 1 };
    return ok(undefined);
  }

  /** Aplica a cuotas lo que planeó `allocateReceipt` (nunca más de lo disponible). */
  apply(allocations: readonly Allocation[]): Result<void, DomainError> {
    if (this.props.customerId === null) {
      return err(
        DomainError.businessRule('receivables.receipt_unidentified', 'Identifica primero al cliente'),
      );
    }
    const total = allocations.reduce((sum, allocation) => sum + allocation.amountCents, 0);
    if (total > this.availableCents) {
      return err(
        DomainError.validation(
          'receivables.amount_exceeds_receipt',
          'Se aplica más de lo que queda del cobro',
          {
            availableCents: this.availableCents,
          },
        ),
      );
    }
    if (total === 0) return ok(undefined);
    this.props = {
      ...this.props,
      appliedCents: this.props.appliedCents + total,
      version: this.props.version + 1,
    };
    return ok(undefined);
  }
}

// ─── Aplicación a cuotas (§8.2) ────────────────────────────────────────────

/** Cuota con saldo de una cuenta por cobrar del cliente. */
export interface OpenInstallment {
  readonly installmentId: string;
  readonly receivableId: string;
  readonly invoiceNumber: string;
  readonly installmentNumber: number;
  readonly dueDate: IsoDate;
  readonly balanceCents: number;
  /** Total de la factura (bancarización, §9.3). */
  readonly invoiceTotalCents: number;
}

export interface Allocation {
  readonly installmentId: string;
  readonly receivableId: string;
  readonly amountCents: number;
}

export interface RequestedAllocation {
  readonly installmentId: string;
  readonly amountCents: number;
}

/**
 * A las cuotas que indicó el cliente; si no indicó, **a la más antigua primero** (decisión 5 del
 * doc 15). Lo que sobra queda en el cobro como saldo a favor; nada abierto = nada que aplicar.
 */
export function allocateReceipt(
  availableCents: number,
  open: readonly OpenInstallment[],
  requested: readonly RequestedAllocation[] | null,
): Result<Allocation[], DomainError> {
  if (requested === null) {
    const ordered = [...open].sort(
      (a, b) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.invoiceNumber.localeCompare(b.invoiceNumber) ||
        a.installmentNumber - b.installmentNumber,
    );
    const allocations: Allocation[] = [];
    let left = availableCents;
    for (const installment of ordered) {
      if (left === 0) break;
      const amount = Math.min(left, installment.balanceCents);
      if (amount <= 0) continue;
      allocations.push({
        installmentId: installment.installmentId,
        receivableId: installment.receivableId,
        amountCents: amount,
      });
      left -= amount;
    }
    return ok(allocations);
  }
  const byId = new Map(open.map((installment) => [installment.installmentId, installment]));
  const seen = new Set<string>();
  const allocations: Allocation[] = [];
  let total = 0;
  for (const [index, item] of requested.entries()) {
    const installment = byId.get(item.installmentId);
    if (installment === undefined || seen.has(item.installmentId)) {
      return invalid(
        'receivables.installment_not_open',
        'La cuota no es del cliente, ya está pagada o se repite',
        {
          index,
        },
      );
    }
    seen.add(item.installmentId);
    if (
      !Number.isInteger(item.amountCents) ||
      item.amountCents <= 0 ||
      item.amountCents > installment.balanceCents
    ) {
      return invalid(
        'receivables.amount_exceeds_balance',
        'El monto debe ser mayor que 0 y no superar el saldo de la cuota',
        {
          index,
          balanceCents: installment.balanceCents,
        },
      );
    }
    total += item.amountCents;
    allocations.push({
      installmentId: installment.installmentId,
      receivableId: installment.receivableId,
      amountCents: item.amountCents,
    });
  }
  if (total > availableCents) {
    return invalid('receivables.amount_exceeds_receipt', 'Se aplica más de lo que queda del cobro', {
      availableCents,
    });
  }
  return ok(allocations);
}

/**
 * Bancarización (§9.3): desde el umbral, la operación se paga por el sistema financiero. Un cobro
 * en efectivo se rechaza si él o alguna factura a la que se aplica llega al umbral (sin umbral
 * vigente, también: no se puede comprobar).
 */
export function checkBancarizacion(
  medium: ReceiptMedium,
  amountCents: number,
  invoiceTotalsCents: readonly number[],
  thresholdCents: number | null,
): Result<void, DomainError> {
  if (medium !== 'cash') return ok(undefined);
  if (
    thresholdCents === null ||
    amountCents >= thresholdCents ||
    invoiceTotalsCents.some((total) => total >= thresholdCents)
  ) {
    return err(
      DomainError.businessRule(
        'receivables.bancarizacion_required',
        'Desde el umbral de bancarización el cobro debe ser por el sistema financiero, no en efectivo',
        { thresholdCents },
      ),
    );
  }
  return ok(undefined);
}

/** Estado de una cuota o cuenta según lo pagado. */
export function paidStatus(amountCents: number, paidCents: number): 'open' | 'partially_paid' | 'paid' {
  if (paidCents >= amountCents) return 'paid';
  return paidCents > 0 ? 'partially_paid' : 'open';
}

// ─── Secuencia de cobranza (§8.4, decisión 6) ──────────────────────────────

export interface DunningStep {
  readonly id: string;
  /** Días respecto del vencimiento (−3 antes, +7 después). */
  readonly offsetDays: number;
  readonly action: string;
  readonly channel: string;
  readonly blocksCredit: boolean;
}

export interface DunningCandidate {
  readonly receivableId: string;
  readonly customerId: string;
  /** Vencimiento de la cuota impaga más antigua. */
  readonly oldestDueDate: IsoDate;
}

export interface DunningAction {
  readonly receivableId: string;
  readonly customerId: string;
  readonly step: DunningStep;
  readonly daysFromDue: number;
}

/**
 * Para cada cuenta con saldo, los pasos del **último tramo que ya corresponde** (offset ≤ días
 * desde el vencimiento) que aún no se hicieron; los tramos anteriores que no se hicieron ya no se
 * mandan (no se recuerda «vence en 3 días» a quien debe hace 10). El Cron solo hace los pasos por
 * **correo**; los demás (llamada, visita) quedan como siguiente gestión para el personal. Los
 * clientes con algún paso que bloquea el crédito quedan en `holds`.
 */
export function planDunning(
  steps: readonly DunningStep[],
  candidates: readonly DunningCandidate[],
  done: ReadonlySet<string>,
  today: IsoDate,
): { actions: DunningAction[]; holds: string[] } {
  const actions: DunningAction[] = [];
  const holds = new Set<string>();
  for (const candidate of candidates) {
    const days = daysBetween(candidate.oldestDueDate, today);
    const applicable = steps.filter((step) => step.offsetDays <= days);
    if (applicable.length === 0) continue;
    if (applicable.some((step) => step.blocksCredit)) holds.add(candidate.customerId);
    const latest = Math.max(...applicable.map((step) => step.offsetDays));
    for (const step of applicable) {
      if (step.offsetDays !== latest || step.channel !== 'email') continue;
      if (done.has(dunningKey(candidate.receivableId, step.id))) continue;
      actions.push({
        receivableId: candidate.receivableId,
        customerId: candidate.customerId,
        step,
        daysFromDue: days,
      });
    }
  }
  return { actions, holds: [...holds].sort() };
}

/** Desde cuántos días de vencida bloquea el crédito la secuencia (null si ningún paso bloquea). */
export function blockingOffset(steps: readonly DunningStep[]): number | null {
  const offsets = steps.filter((step) => step.blocksCredit).map((step) => step.offsetDays);
  return offsets.length === 0 ? null : Math.min(...offsets);
}

export interface DunningLetter {
  readonly customerName: string;
  readonly invoiceNumber: string;
  readonly dueDate: IsoDate;
  readonly balanceCents: number;
  readonly daysFromDue: number;
  readonly action: string;
}

const soles = (cents: number): string =>
  `S/ ${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Asunto y cuerpo del correo de cada paso (−3 recordatorio, 0 vence hoy, + vencida, bloqueo, carta). */
export function dunningMessage(letter: DunningLetter): { subject: string; text: string; html: string } {
  const amount = soles(letter.balanceCents);
  const doc = letter.invoiceNumber;
  const days = letter.daysFromDue;
  const subject =
    days < 0
      ? `Recordatorio: la factura ${doc} vence el ${letter.dueDate}`
      : days === 0
        ? `Hoy vence la factura ${doc}`
        : letter.action === 'formal_letter'
          ? `Carta de cobranza: factura ${doc} vencida hace ${days} días`
          : `La factura ${doc} está vencida hace ${days} días`;
  const lines = [
    `Estimados ${letter.customerName}:`,
    days < 0
      ? `Les recordamos que la factura ${doc} vence el ${letter.dueDate} con un saldo de ${amount}.`
      : `La factura ${doc} venció el ${letter.dueDate} y tiene un saldo pendiente de ${amount}.`,
    ...(letter.action === 'block_credit' || letter.action === 'formal_letter'
      ? [
          'Mientras tenga saldos vencidos, su línea de crédito queda suspendida y los nuevos pedidos se retienen.',
        ]
      : []),
    'Si ya realizaron el pago, por favor envíennos la constancia para aplicarlo.',
  ];
  return {
    subject,
    text: lines.join('\n\n'),
    html: lines.map((line) => `<p>${escapeHtml(line)}</p>`).join(''),
  };
}

export const dunningKey = (receivableId: string, stepId: string) => `${receivableId}:${stepId}`;

// ─── Gestiones de cobranza registradas a mano (§8.4) ───────────────────────

export const COLLECTION_ACTIONS = ['call', 'email', 'whatsapp', 'visit', 'letter', 'note'] as const;
export type CollectionActionKind = (typeof COLLECTION_ACTIONS)[number];

export interface CollectionActionInput {
  readonly action: string;
  readonly contactName: string | null;
  readonly result: string;
  readonly promiseDate: IsoDate | null;
  readonly promiseAmountCents: number | null;
}

export interface ValidCollectionAction {
  readonly action: CollectionActionKind;
  readonly channel: string;
  readonly contactName: string | null;
  readonly result: string;
  readonly promiseDate: IsoDate | null;
  readonly promiseAmountCents: number | null;
}

const CHANNEL_OF: Readonly<Record<CollectionActionKind, string>> = {
  call: 'phone',
  email: 'email',
  whatsapp: 'whatsapp',
  visit: 'visit',
  letter: 'letter',
  note: 'internal',
};

/** Una gestión documentada (también sustenta la cobranza dudosa, §8.5); la promesa de pago va con fecha y monto. */
export function validateCollectionAction(
  input: CollectionActionInput,
  balanceCents: number,
  today: IsoDate,
): Result<ValidCollectionAction, DomainError> {
  if (!(COLLECTION_ACTIONS as readonly string[]).includes(input.action)) {
    return invalid('receivables.invalid_collection_action', `Gestión: ${COLLECTION_ACTIONS.join(', ')}`);
  }
  const action = input.action as CollectionActionKind;
  const result = input.result.trim();
  if (result.length < 3 || result.length > 1_000) {
    return invalid(
      'receivables.invalid_collection_action',
      'Describe el resultado (de 3 a 1 000 caracteres)',
      {
        field: 'result',
      },
    );
  }
  const contact = input.contactName?.trim() ?? '';
  if (contact.length > 160) {
    return invalid('receivables.invalid_collection_action', 'El contacto admite hasta 160 caracteres', {
      field: 'contactName',
    });
  }
  if ((input.promiseDate === null) !== (input.promiseAmountCents === null)) {
    return invalid('receivables.invalid_promise', 'La promesa de pago lleva fecha y monto');
  }
  if (input.promiseDate !== null && input.promiseAmountCents !== null) {
    if (
      !ISO.test(input.promiseDate) ||
      input.promiseDate < today ||
      input.promiseDate > addDays(today, 180)
    ) {
      return invalid('receivables.invalid_promise', 'La fecha prometida va de hoy a 180 días');
    }
    if (
      !Number.isInteger(input.promiseAmountCents) ||
      input.promiseAmountCents <= 0 ||
      input.promiseAmountCents > balanceCents
    ) {
      return invalid(
        'receivables.invalid_promise',
        'El monto prometido debe ser mayor que 0 y no superar el saldo',
        {
          balanceCents,
        },
      );
    }
  }
  return ok({
    action,
    channel: CHANNEL_OF[action],
    contactName: contact === '' ? null : contact,
    result,
    promiseDate: input.promiseDate,
    promiseAmountCents: input.promiseAmountCents,
  });
}

// ─── Antigüedad de saldos ──────────────────────────────────────────────────

export const AGING_BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'over_90'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

export function agingBucket(dueDate: IsoDate, today: IsoDate): AgingBucket {
  const days = daysBetween(dueDate, today);
  if (days <= 0) return 'current';
  if (days <= 30) return 'd1_30';
  if (days <= 60) return 'd31_60';
  return days <= 90 ? 'd61_90' : 'over_90';
}
