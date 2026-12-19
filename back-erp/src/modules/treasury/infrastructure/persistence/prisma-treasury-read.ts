import { Injectable } from '@nestjs/common';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { dateOf, isoDate } from '../../../payables/infrastructure/persistence/prisma-payables';
import {
  type BankAccountView,
  type BatchFilter,
  type BatchRow,
  type BatchView,
  type InstallmentFilter,
  type InstallmentToPay,
  type Page,
  type PaymentFilter,
  type PaymentRow,
  type PaymentView,
  type TreasuryQueries,
} from '../../application/ports';
import { type BatchStatus, type PaymentStatus } from '../../domain/payment-batch';
import { invoiceRef } from './prisma-treasury';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const optional = <T>(value: T | null): T | undefined => value ?? undefined;
const idFilter = (value: string | null): string | undefined =>
  value !== null && UUID.test(value) ? value : undefined;
const dateFilter = (value: IsoDate | null): Date | undefined => (value === null ? undefined : dateOf(value));
const paging = (page: number, pageSize: number) => ({ skip: (page - 1) * pageSize, take: pageSize });
/** Solo cuenta lo que se hizo en el banco. */
const doneOn = (status: string, date: Date) =>
  status === 'sent' || status === 'confirmed' ? isoDate(date) : null;
const doneMedium = (status: string, medium: string) =>
  status === 'sent' || status === 'confirmed' ? medium : null;

const ROW_INCLUDE = {
  companyBankAccount: { select: { id: true, bankName: true, accountNumber: true } },
  _count: { select: { payments: true } },
} as const satisfies Prisma.PaymentBatchInclude;

type RowRecord = Prisma.PaymentBatchGetPayload<{ include: typeof ROW_INCLUDE }>;

interface InstallmentRecord {
  installment_id: string;
  installment_number: number;
  due_date: Date;
  currency: string;
  amount_cents: bigint;
  paid_cents: bigint;
  reserved: bigint;
  invoice_id: string;
  invoice_number: string;
  invoice_total: bigint;
  supplier_id: string;
  legal_name: string;
  supplier_status: string;
  has_account: boolean;
  total: bigint;
}

@Injectable()
export class PrismaTreasuryQueries implements TreasuryQueries {
  constructor(private readonly prisma: PrismaService) {}

  async bankAccounts(): Promise<BankAccountView[]> {
    const rows = await this.prisma.companyBankAccount.findMany({
      orderBy: [{ isActive: 'desc' }, { bankName: 'asc' }, { accountNumber: 'asc' }],
      include: { _count: { select: { batches: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      bankName: row.bankName,
      kind: row.kind,
      currency: row.currency as 'PEN' | 'USD',
      accountNumber: row.accountNumber,
      cci: row.cci,
      accountingAccount: row.accountingAccount,
      isActive: row.isActive,
      sourceOfBatches: row._count.batches,
    }));
  }

  /** Cuotas que se pueden pagar: no retenidas, con saldo libre (descontando otros lotes vigentes). */
  async installmentsToPay(filter: InstallmentFilter, today: IsoDate): Promise<Page<InstallmentToPay>> {
    const currency =
      filter.currency === null ? Prisma.empty : Prisma.sql`AND p.currency = ${filter.currency}`;
    const supplierId = idFilter(filter.supplierId);
    const supplier =
      supplierId === undefined ? Prisma.empty : Prisma.sql`AND p.supplier_id = ${supplierId}::uuid`;
    const due = filter.dueTo === null ? Prisma.empty : Prisma.sql`AND i.due_date <= ${filter.dueTo}::date`;
    const rows = await this.prisma.$queryRaw<InstallmentRecord[]>`
      WITH base AS (
        SELECT i.id AS installment_id, i.installment_number, i.due_date, p.currency, i.amount_cents, i.paid_cents,
               COALESCE((SELECT SUM(pa.amount_cents) FROM payment_allocations pa
                         JOIN supplier_payments sp ON sp.id = pa.payment_id
                         WHERE pa.payable_installment_id = i.id AND sp.status IN ('draft', 'approved')), 0)::bigint
                 AS reserved,
               COALESCE(si.id, p.id) AS invoice_id,
               COALESCE(si.series || '-' || si.number, 'Sin comprobante') AS invoice_number,
               COALESCE(si.total_cents, i.amount_cents) AS invoice_total,
               s.id AS supplier_id, s.legal_name, s.status::text AS supplier_status,
               EXISTS (SELECT 1 FROM supplier_bank_accounts a
                       WHERE a.supplier_id = s.id AND a.is_active AND a.kind = 'regular'
                         AND a.verification_status = 'verified' AND a.currency = p.currency) AS has_account
        FROM payable_installments i
        JOIN payables p ON p.id = i.payable_id
        JOIN suppliers s ON s.id = p.supplier_id
        LEFT JOIN supplier_invoices si ON si.id = p.supplier_invoice_id
        WHERE i.status IN ('open', 'partially_paid') ${currency} ${supplier} ${due}
      )
      SELECT *, COUNT(*) OVER ()::bigint AS total FROM base
      WHERE amount_cents - paid_cents - reserved > 0
      ORDER BY due_date, installment_id
      LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`;
    return {
      total: Number(rows[0]?.total ?? 0n),
      items: rows.map((row) => {
        const dueDate = isoDate(row.due_date);
        const available = Number(row.amount_cents - row.paid_cents - row.reserved);
        return {
          installmentId: row.installment_id,
          number: row.installment_number,
          dueDate,
          overdue: dueDate < today,
          currency: row.currency.trim(),
          amountCents: Number(row.amount_cents),
          paidCents: Number(row.paid_cents),
          reservedCents: Number(row.reserved),
          availableCents: available,
          invoice: {
            id: row.invoice_id,
            number: row.invoice_number,
            totalCents: Number(row.invoice_total),
          },
          supplier: { id: row.supplier_id, legalName: row.legal_name, status: row.supplier_status },
          payableToAccount: row.has_account,
        };
      }),
    };
  }

  async batches(filter: BatchFilter): Promise<Page<BatchRow>> {
    const where: Prisma.PaymentBatchWhereInput = { status: optional(filter.status) };
    const [rows, total] = await Promise.all([
      this.prisma.paymentBatch.findMany({
        where,
        include: ROW_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...paging(filter.page, filter.pageSize),
      }),
      this.prisma.paymentBatch.count({ where }),
    ]);
    const users = await this.users(rows.map((row) => row.preparedByUserId));
    return { items: rows.map((row) => this.rowOf(row, users)), total };
  }

  async batch(id: string): Promise<BatchView | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.paymentBatch.findUnique({
      where: { id },
      include: {
        ...ROW_INCLUDE,
        payments: {
          orderBy: { number: 'asc' },
          include: {
            supplier: { select: { id: true, legalName: true, documentNumber: true } },
            supplierBankAccount: {
              select: { id: true, bankName: true, accountNumber: true, cci: true, holderName: true },
            },
            allocations: {
              orderBy: { id: 'asc' },
              include: {
                installment: {
                  select: {
                    installmentNumber: true,
                    dueDate: true,
                    payable: {
                      select: {
                        supplierInvoice: {
                          select: { id: true, series: true, number: true, totalCents: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (row === null) return null;
    const users = await this.users([row.preparedByUserId]);
    const paymentList: PaymentView[] = row.payments.map((payment) => ({
      id: payment.id,
      number: payment.number,
      status: payment.status as PaymentStatus,
      supplier: payment.supplier,
      supplierAccount: payment.supplierBankAccount,
      amountCents: Number(payment.amountCents),
      currency: payment.currency,
      medium: doneMedium(payment.status, payment.medium),
      operationNumber: payment.operationNumber,
      paymentDate: doneOn(payment.status, payment.paymentDate),
      exchangeRate: payment.exchangeRate?.toFixed(6) ?? null,
      bankFeeCents: Number(payment.bankFeeCents),
      failureReason: payment.failureReason,
      allocations: payment.allocations.map((allocation) => {
        const invoice = invoiceRef(
          allocation.installment.payable.supplierInvoice,
          allocation.payableInstallmentId,
        );
        return {
          installmentId: allocation.payableInstallmentId,
          installmentNumber: allocation.installment.installmentNumber,
          dueDate: isoDate(allocation.installment.dueDate),
          invoice: { id: invoice.invoiceId, number: invoice.invoiceNumber },
          amountCents: Number(allocation.amountCents),
        };
      }),
    }));
    return {
      ...this.rowOf(row, users),
      statusReason: row.statusReason,
      notes: row.notes,
      approvalRequestId: row.approvalRequestId,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      executedAt: row.executedAt?.toISOString() ?? null,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      paymentList,
    };
  }

  async payments(filter: PaymentFilter): Promise<Page<PaymentRow>> {
    const where: Prisma.SupplierPaymentWhereInput = {
      supplierId: idFilter(filter.supplierId),
      status: optional(filter.status),
      paymentDate: { gte: dateFilter(filter.from), lte: dateFilter(filter.to) },
    };
    const [rows, total] = await Promise.all([
      this.prisma.supplierPayment.findMany({
        where,
        include: {
          batch: { select: { id: true, number: true } },
          supplier: { select: { id: true, legalName: true } },
        },
        orderBy: [{ paymentDate: 'desc' }, { number: 'desc' }],
        ...paging(filter.page, filter.pageSize),
      }),
      this.prisma.supplierPayment.count({ where }),
    ]);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        number: row.number,
        status: row.status as PaymentStatus,
        batch: row.batch,
        supplier: row.supplier,
        currency: row.currency,
        amountCents: Number(row.amountCents),
        medium: doneMedium(row.status, row.medium),
        operationNumber: row.operationNumber,
        paymentDate: doneOn(row.status, row.paymentDate),
      })),
    };
  }

  private async users(ids: readonly string[]): Promise<Map<string, string>> {
    const rows = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, fullName: true },
    });
    return new Map(rows.map((row) => [row.id, row.fullName]));
  }

  private rowOf(row: RowRecord, users: Map<string, string>): BatchRow {
    const preparedBy = users.get(row.preparedByUserId);
    return {
      id: row.id,
      number: row.number,
      status: row.status as BatchStatus,
      currency: row.currency,
      scheduledDate: isoDate(row.scheduledDate),
      totalCents: Number(row.totalCents),
      payments: row._count.payments,
      sourceAccount: row.companyBankAccount,
      preparedBy: preparedBy === undefined ? null : { id: row.preparedByUserId, name: preparedBy },
      createdAt: row.createdAt.toISOString(),
      version: row.version,
    };
  }
}
