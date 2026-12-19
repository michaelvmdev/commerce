import { Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { dateOf, isoDate } from '../../../payables/infrastructure/persistence/prisma-payables';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import {
  type BatchWriteOutcome,
  type CompanyBankAccounts,
  type PaymentBatchRepository,
  type TreasuryDirectory,
} from '../../application/ports';
import { type CompanyBankAccountProps } from '../../domain/company-bank-account';
import {
  type Allocation,
  type BatchCurrency,
  type BatchStatus,
  type InstallmentCandidate,
  type InstallmentState,
  PaymentBatch,
  type PaymentBatchProps,
  type PaymentMedium,
  type PaymentProps,
  type PaymentStatus,
  type SourceAccount,
  type SourceAccountKind,
} from '../../domain/payment-batch';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Estados de pago que aún tienen tomada su cuota (no se pagó ni se anuló). */
const HOLDING_PAYMENT = Prisma.sql`sp.status IN ('draft', 'approved')`;

const validIds = (ids: readonly string[]) => [...new Set(ids)].filter((id) => UUID.test(id));
const padded = (prefix: string, value: bigint) => `${prefix}-${value.toString().padStart(6, '0')}`;
const decimalOrNull = (value: string | null) => (value === null ? null : new Prisma.Decimal(value));

/** Factura de una cuenta por pagar (las de `payables` siempre tienen una; si no, la cuenta). */
export function invoiceRef(
  invoice: { id: string; series: string; number: string; totalCents: bigint } | null,
  payableId: string,
): { invoiceId: string; invoiceNumber: string; invoiceTotalCents: number } {
  if (invoice === null)
    return { invoiceId: payableId, invoiceNumber: 'Sin comprobante', invoiceTotalCents: 0 };
  return {
    invoiceId: invoice.id,
    invoiceNumber: `${invoice.series}-${invoice.number}`,
    invoiceTotalCents: Number(invoice.totalCents),
  };
}

/** Corta la transacción con un resultado distinto de `saved`. */
class Abort extends Error {
  constructor(readonly outcome: BatchWriteOutcome) {
    super(outcome);
  }
}

async function settle(work: () => Promise<void>): Promise<BatchWriteOutcome> {
  try {
    await work();
    return 'saved';
  } catch (error) {
    if (error instanceof Abort) return error.outcome;
    throw error;
  }
}

type Tx = Prisma.TransactionClient;

/**
 * Bloquea las cuotas y cuenta las asignaciones que ya no caben: cuota inexistente, no pagable o con
 * menos saldo (libre de otros lotes vigentes si `freeOfReserved`) que lo asignado.
 */
async function misfits(tx: Tx, allocations: readonly Allocation[], freeOfReserved: boolean): Promise<number> {
  const ids = allocations.map((a) => a.installmentId);
  const amounts = allocations.map((a) => BigInt(a.amountCents));
  const reserved = freeOfReserved
    ? Prisma.sql`(SELECT COALESCE(SUM(pa.amount_cents), 0) FROM payment_allocations pa
                  JOIN supplier_payments sp ON sp.id = pa.payment_id
                  WHERE pa.payable_installment_id = l.id AND ${HOLDING_PAYMENT})`
    : Prisma.sql`0`;
  const [row] = await tx.$queryRaw<{ bad: number }[]>`
    WITH locked AS (
      SELECT id, status, amount_cents, paid_cents FROM payable_installments
      WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE
    )
    SELECT COUNT(*)::int AS bad
    FROM unnest(${ids}::uuid[], ${amounts}::bigint[]) AS w(id, amount)
    LEFT JOIN locked l ON l.id = w.id
    WHERE l.id IS NULL OR l.status NOT IN ('open', 'partially_paid')
       OR w.amount > l.amount_cents - l.paid_cents - ${reserved}`;
  return row!.bad;
}

// ─── Lotes ───────────────────────────────────────────────────────────────────

const BATCH_INCLUDE = {
  payments: {
    orderBy: { number: 'asc' },
    include: {
      allocations: {
        orderBy: { id: 'asc' },
        include: {
          installment: {
            select: {
              payableId: true,
              payable: {
                select: {
                  supplierInvoice: { select: { id: true, series: true, number: true, totalCents: true } },
                },
              },
            },
          },
        },
      },
    },
  },
} as const satisfies Prisma.PaymentBatchInclude;

type BatchRecord = Prisma.PaymentBatchGetPayload<{ include: typeof BATCH_INCLUDE }>;
type PaymentRecord = BatchRecord['payments'][number];

/** Medio y fecha solo cuentan una vez hecho el pago (antes, la BD guarda los valores por defecto). */
function paymentFrom(row: PaymentRecord): PaymentProps {
  const done = row.status === 'sent' || row.status === 'confirmed';
  return {
    id: row.id,
    number: row.number,
    supplierId: row.supplierId,
    supplierAccountId: row.supplierBankAccountId ?? '',
    medium: done ? (row.medium as PaymentMedium) : null,
    operationNumber: row.operationNumber,
    paymentDate: done ? isoDate(row.paymentDate) : null,
    amountCents: Number(row.amountCents),
    exchangeRate: row.exchangeRate?.toFixed(6) ?? null,
    bankFeeCents: Number(row.bankFeeCents),
    status: row.status as PaymentStatus,
    failureReason: row.failureReason,
    sentAt: row.sentAt,
    allocations: row.allocations.map((allocation) => {
      const invoice = allocation.installment.payable.supplierInvoice;
      return {
        id: allocation.id,
        installmentId: allocation.payableInstallmentId,
        payableId: allocation.installment.payableId,
        ...invoiceRef(invoice, allocation.installment.payableId),
        amountCents: Number(allocation.amountCents),
      };
    }),
  };
}

function batchFrom(row: BatchRecord): PaymentBatch {
  const props: PaymentBatchProps = {
    id: row.id,
    number: row.number,
    status: row.status as BatchStatus,
    statusReason: row.statusReason,
    currency: row.currency as BatchCurrency,
    scheduledDate: isoDate(row.scheduledDate),
    sourceAccountId: row.companyBankAccountId ?? '',
    totalCents: Number(row.totalCents),
    approvalRequestId: row.approvalRequestId,
    preparedBy: row.preparedByUserId,
    approvedAt: row.approvedAt,
    executedAt: row.executedAt,
    cancelledAt: row.cancelledAt,
    notes: row.notes,
    createdAt: row.createdAt,
    version: row.version,
    payments: row.payments.map(paymentFrom),
  };
  return PaymentBatch.restore(props);
}

function paymentColumns(payment: PaymentProps, scheduledDate: IsoDate) {
  return {
    status: payment.status,
    medium: payment.medium ?? 'transfer',
    operationNumber: payment.operationNumber,
    paymentDate: dateOf(payment.paymentDate ?? scheduledDate),
    exchangeRate: decimalOrNull(payment.exchangeRate),
    bankFeeCents: BigInt(payment.bankFeeCents),
    failureReason: payment.failureReason,
    sentAt: payment.sentAt,
  };
}

function batchColumns(props: PaymentBatchProps) {
  return {
    status: props.status,
    statusReason: props.statusReason,
    approvalRequestId: props.approvalRequestId,
    approvedAt: props.approvedAt,
    executedAt: props.executedAt,
    cancelledAt: props.cancelledAt,
    version: props.version,
  };
}

@Injectable()
export class PrismaPaymentBatchRepository implements PaymentBatchRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<PaymentBatch | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.paymentBatch.findUnique({ where: { id }, include: BATCH_INCLUDE });
    return row === null ? null : batchFrom(row);
  }

  create(batch: PaymentBatch): Promise<BatchWriteOutcome> {
    const props = batch.toProps();
    const allocations = props.payments.flatMap((payment) => payment.allocations);
    return settle(() =>
      this.prisma.$transaction(async (tx) => {
        if ((await misfits(tx, allocations, true)) > 0) throw new Abort('installment_changed');
        await tx.paymentBatch.create({
          data: {
            id: props.id,
            number: props.number,
            scheduledDate: dateOf(props.scheduledDate),
            currency: props.currency,
            totalCents: BigInt(props.totalCents),
            companyBankAccountId: props.sourceAccountId,
            preparedByUserId: props.preparedBy,
            notes: props.notes,
            createdAt: props.createdAt,
            ...batchColumns(props),
          },
        });
        for (const payment of props.payments) {
          await tx.supplierPayment.create({
            data: {
              id: payment.id,
              number: payment.number,
              batchId: props.id,
              supplierId: payment.supplierId,
              companyBankAccountId: props.sourceAccountId,
              supplierBankAccountId: payment.supplierAccountId,
              currency: props.currency,
              amountCents: BigInt(payment.amountCents),
              createdByUserId: props.preparedBy,
              createdAt: props.createdAt,
              ...paymentColumns(payment, props.scheduledDate),
              allocations: {
                create: payment.allocations.map((allocation) => ({
                  id: allocation.id,
                  payableInstallmentId: allocation.installmentId,
                  amountCents: BigInt(allocation.amountCents),
                })),
              },
            },
          });
        }
      }),
    );
  }

  save(
    batch: PaymentBatch,
    expectedVersion: number,
    sentPaymentId: string | null,
  ): Promise<BatchWriteOutcome> {
    const props = batch.toProps();
    return settle(() =>
      this.prisma.$transaction(async (tx) => {
        const updated = await tx.paymentBatch.updateMany({
          where: { id: props.id, version: expectedVersion },
          data: batchColumns(props),
        });
        if (updated.count === 0) throw new Abort('version_mismatch');
        for (const payment of props.payments) {
          await tx.supplierPayment.update({
            where: { id: payment.id },
            data: paymentColumns(payment, props.scheduledDate),
          });
        }
        const sent = props.payments.find((payment) => payment.id === sentPaymentId);
        if (sent !== undefined) await this.applyPayment(tx, sent);
      }),
    );
  }

  /**
   * Baja las cuotas y las cuentas por pagar con el pago hecho (mismas reglas que `paymentStatusOf`
   * de `payables`, sin retención: una cuota retenida no llega aquí); sube la versión de la cuenta y
   * de la factura para que una edición en `payables` hecha con datos de antes no pise lo pagado.
   */
  private async applyPayment(tx: Tx, payment: PaymentProps): Promise<void> {
    if ((await misfits(tx, payment.allocations, false)) > 0) throw new Abort('installment_changed');
    const ids = payment.allocations.map((a) => a.installmentId);
    const amounts = payment.allocations.map((a) => BigInt(a.amountCents));
    const payableIds = [...new Set(payment.allocations.map((a) => a.payableId))];
    await tx.$executeRaw`
      UPDATE payable_installments i
         SET paid_cents = i.paid_cents + w.amount,
             status = (CASE WHEN i.paid_cents + w.amount >= i.amount_cents THEN 'paid' ELSE 'partially_paid' END)::payable_status
        FROM unnest(${ids}::uuid[], ${amounts}::bigint[]) AS w(id, amount)
       WHERE i.id = w.id`;
    await tx.$executeRaw`
      UPDATE payables p
         SET paid_cents = t.paid,
             status = (CASE WHEN t.paid >= p.net_to_pay_cents THEN 'paid' ELSE 'partially_paid' END)::payable_status,
             version = p.version + 1
        FROM (SELECT payable_id, SUM(paid_cents) AS paid FROM payable_installments
               WHERE payable_id = ANY(${payableIds}::uuid[]) GROUP BY payable_id) t
       WHERE p.id = t.payable_id`;
    await tx.supplierInvoice.updateMany({
      where: { payable: { id: { in: payableIds } } },
      data: { version: { increment: 1 } },
    });
  }
}

// ─── Cuentas de la empresa ───────────────────────────────────────────────────

@Injectable()
export class PrismaCompanyBankAccounts implements CompanyBankAccounts {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<CompanyBankAccountProps | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.companyBankAccount.findUnique({ where: { id } });
    return row === null
      ? null
      : {
          id: row.id,
          bankName: row.bankName,
          kind: row.kind,
          currency: row.currency as 'PEN' | 'USD',
          accountNumber: row.accountNumber,
          cci: row.cci,
          accountingAccount: row.accountingAccount,
          isActive: row.isActive,
        };
  }

  async create(account: CompanyBankAccountProps): Promise<'created' | 'duplicate'> {
    try {
      await this.prisma.companyBankAccount.create({ data: account });
      return 'created';
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'duplicate';
      throw error;
    }
  }

  async update(account: CompanyBankAccountProps): Promise<void> {
    await this.prisma.companyBankAccount.update({
      where: { id: account.id },
      data: {
        bankName: account.bankName,
        cci: account.cci,
        accountingAccount: account.accountingAccount,
        isActive: account.isActive,
      },
    });
  }
}

// ─── Datos de otros módulos ──────────────────────────────────────────────────

interface CandidateRow {
  installment_id: string;
  payable_id: string;
  status: string;
  amount_cents: bigint;
  paid_cents: bigint;
  reserved: bigint;
  currency: string;
  supplier_id: string;
  legal_name: string;
  supplier_status: string;
  invoice_id: string;
  invoice_number: string;
  invoice_total: bigint;
  account_id: string | null;
}

@Injectable()
export class PrismaTreasuryDirectory implements TreasuryDirectory {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queryBus: QueryBus,
  ) {}

  async sourceAccount(id: string): Promise<SourceAccount | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.companyBankAccount.findUnique({
      where: { id },
      select: { id: true, currency: true, kind: true, isActive: true },
    });
    return row === null ? null : { ...row, kind: row.kind as SourceAccountKind };
  }

  async candidates(
    installmentIds: readonly string[],
    currency: string,
  ): Promise<Map<string, InstallmentCandidate>> {
    const ids = validIds(installmentIds);
    const rows = await this.prisma.$queryRaw<CandidateRow[]>`
      SELECT i.id AS installment_id, i.payable_id, i.status::text AS status, i.amount_cents, i.paid_cents,
             COALESCE((SELECT SUM(pa.amount_cents) FROM payment_allocations pa
                       JOIN supplier_payments sp ON sp.id = pa.payment_id
                       WHERE pa.payable_installment_id = i.id AND ${HOLDING_PAYMENT}), 0)::bigint AS reserved,
             p.currency, p.supplier_id, s.legal_name, s.status::text AS supplier_status,
             COALESCE(si.id, p.id) AS invoice_id, COALESCE(si.series || '-' || si.number, 'Sin comprobante') AS invoice_number,
             COALESCE(si.total_cents, i.amount_cents) AS invoice_total,
             (SELECT a.id FROM supplier_bank_accounts a
              WHERE a.supplier_id = p.supplier_id AND a.is_active AND a.kind = 'regular'
                AND a.verification_status = 'verified' AND a.currency = ${currency}
              ORDER BY a.verified_at DESC NULLS LAST LIMIT 1) AS account_id
      FROM payable_installments i
      JOIN payables p ON p.id = i.payable_id
      JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN supplier_invoices si ON si.id = p.supplier_invoice_id
      WHERE i.id = ANY(${ids}::uuid[])`;
    return new Map(
      rows.map((row): [string, InstallmentCandidate] => [
        row.installment_id,
        {
          installmentId: row.installment_id,
          payableId: row.payable_id,
          invoiceId: row.invoice_id,
          invoiceNumber: row.invoice_number,
          invoiceTotalCents: Number(row.invoice_total),
          supplierId: row.supplier_id,
          supplierName: row.legal_name,
          supplierActive: row.supplier_status === 'active',
          currency: row.currency.trim(),
          status: row.status,
          balanceCents: Number(row.amount_cents - row.paid_cents),
          reservedCents: Number(row.reserved),
          supplierAccountId: row.account_id,
        },
      ]),
    );
  }

  async installmentStates(installmentIds: readonly string[]): Promise<Map<string, InstallmentState>> {
    const rows = await this.prisma.payableInstallment.findMany({
      where: { id: { in: validIds(installmentIds) } },
      select: { id: true, status: true, amountCents: true, paidCents: true },
    });
    return new Map(
      rows.map((row) => [
        row.id,
        { status: row.status, balanceCents: Number(row.amountCents - row.paidCents) },
      ]),
    );
  }

  async supplierNames(supplierIds: readonly string[]): Promise<Map<string, string>> {
    const rows = await this.prisma.supplier.findMany({
      where: { id: { in: validIds(supplierIds) } },
      select: { id: true, legalName: true },
    });
    return new Map(rows.map((row) => [row.id, row.legalName]));
  }

  async nextBatchNumber(): Promise<string> {
    const [row] = await this.prisma.$queryRaw<
      { value: bigint }[]
    >`SELECT nextval('payment_batch_number_seq') AS value`;
    return padded('LP', row!.value);
  }

  async nextPaymentNumbers(count: number): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ value: bigint }[]>`
      SELECT nextval('supplier_payment_number_seq') AS value FROM generate_series(1, ${count}::int)`;
    return rows.map((row) => padded('PG', row.value)).sort();
  }

  async bancarizationThresholdCents(currency: string, on: IsoDate): Promise<number | null> {
    const key = currency === 'USD' ? 'bancarizacion_usd' : 'bancarizacion_pen';
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('tax_parameter', key, on),
    );
    const amount = setting.ok ? Number(setting.value.decimalValue) : Number.NaN;
    return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : null;
  }

  async exchangeRate(on: IsoDate): Promise<string | null> {
    const row = await this.prisma.exchangeRate.findFirst({
      where: { currency: 'USD', source: 'sunat', date: { lte: dateOf(on) } },
      orderBy: { date: 'desc' },
    });
    return row?.sell.toFixed(6) ?? null;
  }
}
