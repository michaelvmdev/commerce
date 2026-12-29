import { Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';
import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import {
  type AgingReport,
  type AgingRow,
  type AppliedReceipt,
  type BancarizacionThreshold,
  type CollectionsReadModel,
  type CustomerCollections,
  type CustomerReceivableDetail,
  type CustomerReceivableFilter,
  type CustomerReceivableRow,
  type DunningTarget,
  type ReceiptDetail,
  type ReceiptFilter,
  type ReceiptRow,
} from '../../application/collections-ports';
import { type Page } from '../../application/ports';
import {
  agingBucket,
  type Allocation,
  CustomerReceipt,
  daysBetween,
  dunningKey,
  type DunningStep,
  type OpenInstallment,
  paidStatus,
  type ReceiptMedium,
  type ValidCollectionAction,
} from '../../domain/customer-collections';

const isoDate = (value: Date): IsoDate => value.toISOString().slice(0, 10);
const dateOf = (value: IsoDate): Date => new Date(`${value}T00:00:00.000Z`);
const num = (value: bigint | number | null): number => (value === null ? 0 : Number(value));

class Rollback extends Error {
  constructor(readonly error: DomainError) {
    super(error.message);
  }
}

const notB2b = () =>
  DomainError.validation('receivables.customer_not_found', 'El cliente no existe o no es un cliente B2B');

type ReceiptRecord = Prisma.CustomerReceiptGetPayload<object>;

function toReceipt(row: ReceiptRecord): CustomerReceipt {
  return CustomerReceipt.restore({
    id: row.id,
    number: row.number,
    customerId: row.customerId,
    companyBankAccountId: row.companyBankAccountId,
    medium: row.medium as ReceiptMedium,
    operationNumber: row.operationNumber,
    receiptDate: isoDate(row.receiptDate),
    amountCents: Number(row.amountCents),
    appliedCents: Number(row.appliedCents),
    notes: row.notes,
    createdByUserId: row.createdByUserId ?? '',
    version: row.version,
  });
}

/** Cobros, aplicación a cuotas y cobranza de clientes B2B. */
@Injectable()
export class PrismaCustomerCollections implements CustomerCollections {
  constructor(private readonly prisma: PrismaService) {}

  async nextReceiptNumber(): Promise<string> {
    const [row] = await this.prisma.$queryRaw<
      [{ n: bigint }]
    >`SELECT nextval('customer_receipt_number_seq') AS n`;
    return `COB-${String(row.n).padStart(6, '0')}`;
  }

  async createReceipt(receipt: CustomerReceipt): Promise<Result<void, DomainError>> {
    const s = receipt.snapshot();
    if (s.customerId !== null && !(await this.isB2b(this.prisma, s.customerId))) return err(notB2b());
    if (s.companyBankAccountId !== null) {
      const account = await this.prisma.companyBankAccount.findUnique({
        where: { id: s.companyBankAccountId },
      });
      if (
        account === null ||
        !account.isActive ||
        account.currency !== 'PEN' ||
        account.kind === 'detraction'
      ) {
        return err(
          DomainError.validation(
            'receivables.invalid_bank_account',
            'La cuenta de destino debe ser una cuenta activa de la empresa en soles (no de detracciones)',
          ),
        );
      }
    }
    await this.prisma.customerReceipt.create({
      data: {
        id: s.id,
        number: s.number,
        customerId: s.customerId,
        companyBankAccountId: s.companyBankAccountId,
        medium: s.medium,
        operationNumber: s.operationNumber,
        receiptDate: dateOf(s.receiptDate),
        currency: 'PEN',
        amountCents: s.amountCents,
        status: receipt.status,
        notes: s.notes,
        createdByUserId: s.createdByUserId,
      },
    });
    return ok(undefined);
  }

  async findReceipt(id: string): Promise<CustomerReceipt | null> {
    const row = await this.prisma.customerReceipt.findUnique({ where: { id } });
    return row === null ? null : toReceipt(row);
  }

  async applyReceipt(
    input: Parameters<CustomerCollections['applyReceipt']>[0],
  ): Promise<Result<AppliedReceipt, DomainError>> {
    try {
      return ok(
        await this.prisma.$transaction(async (tx) => {
          const [locked] = await tx.$queryRaw<{ version: number }[]>`
            SELECT version FROM customer_receipts WHERE id = ${input.receiptId}::uuid FOR UPDATE`;
          if (locked === undefined) {
            throw new Rollback(DomainError.notFound('receivables.receipt_not_found', 'No existe el cobro'));
          }
          if (locked.version !== input.expectedVersion) {
            throw new Rollback(
              DomainError.conflict(
                'receivables.version_mismatch',
                'Otra persona cambió el cobro: vuelve a cargarlo',
                {
                  version: locked.version,
                },
              ),
            );
          }
          const receipt = toReceipt(
            await tx.customerReceipt.findUniqueOrThrow({ where: { id: input.receiptId } }),
          );
          if (input.customerId !== null) {
            if (!(await this.isB2b(tx, input.customerId))) throw new Rollback(notB2b());
            const identified = receipt.identify(input.customerId);
            if (!identified.ok) throw new Rollback(identified.error);
          }
          const open = receipt.customerId === null ? [] : await this.lockOpen(tx, receipt.customerId);
          const allocations = input.plan(receipt, open);
          if (!allocations.ok) throw new Rollback(allocations.error);
          const applied = receipt.apply(allocations.value);
          if (!applied.ok) throw new Rollback(applied.error);
          await this.writeApplications(tx, receipt, allocations.value, open);
          const s = receipt.snapshot();
          await tx.customerReceipt.update({
            where: { id: s.id },
            data: {
              customerId: s.customerId,
              appliedCents: s.appliedCents,
              status: receipt.status,
              version: s.version,
            },
          });
          return { receipt: s, status: receipt.status, allocations: allocations.value };
        }),
      );
    } catch (error) {
      if (error instanceof Rollback) return err(error.error);
      throw error;
    }
  }

  private async isB2b(db: Prisma.TransactionClient | PrismaService, customerId: string): Promise<boolean> {
    const customer = await db.customer.findUnique({ where: { id: customerId }, select: { kind: true } });
    return customer?.kind === 'b2b';
  }

  /** Cuotas con saldo del cliente, bloqueadas en orden de id. */
  private async lockOpen(tx: Prisma.TransactionClient, customerId: string): Promise<OpenInstallment[]> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        receivable_id: string;
        invoice: string;
        installment_number: number;
        due_date: Date;
        balance: bigint;
        invoice_total: bigint;
      }[]
    >`
      SELECT ri.id, ri.receivable_id, i.series || '-' || i.number AS invoice, ri.installment_number,
             ri.due_date, ri.amount_cents - ri.paid_cents AS balance, i.total_cents AS invoice_total
        FROM receivable_installments ri
        JOIN receivables r ON r.id = ri.receivable_id
        JOIN invoices i ON i.id = r.invoice_id
       WHERE r.debtor_kind = 'customer' AND r.customer_id = ${customerId}::uuid
         AND ri.paid_cents < ri.amount_cents
       ORDER BY ri.id
       FOR UPDATE OF ri, r`;
    return rows.map((row) => ({
      installmentId: row.id,
      receivableId: row.receivable_id,
      invoiceNumber: row.invoice,
      installmentNumber: row.installment_number,
      dueDate: isoDate(row.due_date),
      balanceCents: Number(row.balance),
      invoiceTotalCents: Number(row.invoice_total),
    }));
  }

  private async writeApplications(
    tx: Prisma.TransactionClient,
    receipt: CustomerReceipt,
    allocations: readonly Allocation[],
    open: readonly OpenInstallment[],
  ): Promise<void> {
    if (allocations.length === 0) return;
    // Primero el cliente (identificado, aún sin aplicar): el trigger de las aplicaciones lo exige. Solo
    // si estaba por identificar: uno aplicado en parte ya tiene cliente y no vuelve a `identified`.
    await tx.customerReceipt.updateMany({
      where: { id: receipt.id, status: 'unidentified' },
      data: { customerId: receipt.customerId, status: 'identified' },
    });
    const byId = new Map(open.map((installment) => [installment.installmentId, installment]));
    const receivables = new Map<string, number>();
    for (const allocation of allocations) {
      await tx.receiptApplication.create({
        data: {
          receiptId: receipt.id,
          receivableInstallmentId: allocation.installmentId,
          amountCents: allocation.amountCents,
        },
      });
      const installment = await tx.receivableInstallment.update({
        where: { id: allocation.installmentId },
        data: { paidCents: { increment: allocation.amountCents } },
      });
      await tx.receivableInstallment.update({
        where: { id: installment.id },
        data: { status: paidStatus(Number(installment.amountCents), Number(installment.paidCents)) },
      });
      const receivableId = byId.get(allocation.installmentId)!.receivableId;
      receivables.set(receivableId, (receivables.get(receivableId) ?? 0) + allocation.amountCents);
    }
    for (const [id, amount] of receivables) {
      const receivable = await tx.receivable.update({
        where: { id },
        data: {
          paidCents: { increment: amount },
          balanceCents: { decrement: amount },
          version: { increment: 1 },
        },
      });
      const owed = Number(receivable.totalCents - receivable.withheldCents - receivable.creditedCents);
      await tx.receivable.update({
        where: { id },
        data: { status: paidStatus(owed, Number(receivable.paidCents)) },
      });
    }
  }

  async hasDebtOverdueBy(customerId: string, today: IsoDate, offsetDays: number): Promise<boolean> {
    const [row] = await this.prisma.$queryRaw<[{ found: boolean }]>`
      SELECT EXISTS (
        SELECT 1 FROM receivable_installments ri JOIN receivables r ON r.id = ri.receivable_id
         WHERE r.debtor_kind = 'customer' AND r.customer_id = ${customerId}::uuid
           AND ri.paid_cents < ri.amount_cents
           AND ri.due_date <= ${today}::date - ${offsetDays}::int) AS found`;
    return row.found;
  }

  async customerReceivable(id: string): Promise<{ customerId: string; balanceCents: number } | null> {
    const row = await this.prisma.receivable.findFirst({
      where: { id, debtorKind: 'customer' },
      select: { customerId: true, balanceCents: true },
    });
    return row === null ? null : { customerId: row.customerId!, balanceCents: Number(row.balanceCents) };
  }

  async recordAction(input: Parameters<CustomerCollections['recordAction']>[0]): Promise<void> {
    const a: ValidCollectionAction = input.action;
    await this.prisma.collectionAction.create({
      data: {
        id: input.id,
        receivableId: input.receivableId,
        customerId: input.customerId,
        action: a.action,
        channel: a.channel,
        contactName: a.contactName,
        result: a.result,
        promiseDate: a.promiseDate === null ? null : dateOf(a.promiseDate),
        promiseAmountCents: a.promiseAmountCents,
        performedByUserId: input.performedByUserId,
        performedAt: input.performedAt,
      },
    });
  }

  async dunningSteps(): Promise<DunningStep[]> {
    const policy = await this.prisma.dunningPolicy.findFirst({
      where: { isDefault: true, isActive: true },
      include: { steps: { orderBy: [{ offsetDays: 'asc' }, { action: 'asc' }] } },
    });
    return (policy?.steps ?? []).map((step) => ({
      id: step.id,
      offsetDays: step.offsetDays,
      action: step.action,
      channel: step.channel,
      blocksCredit: step.blocksCredit,
    }));
  }

  async dunningTargets(limit: number): Promise<DunningTarget[]> {
    const rows = await this.prisma.$queryRaw<
      {
        receivable_id: string;
        customer_id: string;
        oldest: Date;
        invoice: string;
        name: string;
        email: string | null;
        balance: bigint;
      }[]
    >`
      SELECT r.id AS receivable_id, r.customer_id, oldest.due_date AS oldest,
             i.series || '-' || i.number AS invoice, c.name, c.email, r.balance_cents AS balance
        FROM receivables r
        JOIN invoices i ON i.id = r.invoice_id
        JOIN customers c ON c.id = r.customer_id
        JOIN LATERAL (SELECT min(ri.due_date) AS due_date FROM receivable_installments ri
                       WHERE ri.receivable_id = r.id AND ri.paid_cents < ri.amount_cents) oldest ON true
       WHERE r.debtor_kind = 'customer' AND r.balance_cents > 0 AND oldest.due_date IS NOT NULL
       ORDER BY oldest.due_date, r.id
       LIMIT ${limit}`;
    return rows.map((row) => ({
      receivableId: row.receivable_id,
      customerId: row.customer_id,
      oldestDueDate: isoDate(row.oldest),
      invoiceNumber: row.invoice,
      customerName: row.name,
      email: row.email,
      balanceCents: Number(row.balance),
    }));
  }

  async doneDunning(receivableIds: readonly string[]): Promise<Set<string>> {
    const rows = await this.prisma.collectionAction.findMany({
      where: { receivableId: { in: [...receivableIds] }, dunningStepId: { not: null } },
      select: { receivableId: true, dunningStepId: true },
    });
    return new Set(rows.map((row) => dunningKey(row.receivableId, row.dunningStepId!)));
  }

  async recordDunning(input: Parameters<CustomerCollections['recordDunning']>[0]): Promise<boolean> {
    const inserted = await this.prisma.$executeRaw`
      INSERT INTO collection_actions (id, receivable_id, customer_id, action, channel, result, performed_at,
                                      dunning_step_id)
      VALUES (${input.id}::uuid, ${input.receivableId}::uuid, ${input.customerId}::uuid, ${input.step.action},
              ${input.step.channel}, ${input.result}, ${input.performedAt}, ${input.step.id}::uuid)
      ON CONFLICT (receivable_id, dunning_step_id) WHERE dunning_step_id IS NOT NULL DO NOTHING`;
    return inserted === 1;
  }

  async customersOnHold(): Promise<string[]> {
    const rows = await this.prisma.customer.findMany({
      where: { kind: 'b2b', status: 'credit_hold' },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }
}

/** Umbral de bancarización en soles (`tax_parameter` `bancarizacion_pen`). */
@Injectable()
export class SettingsBancarizacionThreshold implements BancarizacionThreshold {
  constructor(private readonly queryBus: QueryBus) {}

  async penCents(on: IsoDate): Promise<number | null> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('tax_parameter', 'bancarizacion_pen', on),
    );
    const amount = setting.ok ? Number(setting.value.decimalValue) : Number.NaN;
    return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : null;
  }
}

// ─── Lectura ────────────────────────────────────────────────────────────────

type ReceivableSqlRow = {
  id: string;
  invoice_id: string;
  invoice: string;
  order_number: string | null;
  customer_id: string;
  customer_name: string;
  customer_document: string;
  issue_date: Date;
  due_date: Date;
  currency: string;
  total_cents: bigint;
  withheld_cents: bigint;
  paid_cents: bigint;
  balance_cents: bigint;
  status: string;
  oldest_open: Date | null;
};

function toReceivableRow(row: ReceivableSqlRow, today: IsoDate): CustomerReceivableRow {
  const overdue = row.oldest_open === null ? 0 : Math.max(0, daysBetween(isoDate(row.oldest_open), today));
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice,
    salesOrderNumber: row.order_number,
    customer: { id: row.customer_id, name: row.customer_name, documentNumber: row.customer_document },
    issueDate: isoDate(row.issue_date),
    dueDate: isoDate(row.due_date),
    currency: row.currency,
    totalCents: Number(row.total_cents),
    withheldCents: Number(row.withheld_cents),
    paidCents: Number(row.paid_cents),
    balanceCents: Number(row.balance_cents),
    status: row.status !== 'paid' && overdue > 0 ? 'overdue' : row.status,
    daysOverdue: overdue,
  };
}

const RECEIVABLE_SELECT = Prisma.sql`
  SELECT r.id, r.invoice_id, i.series || '-' || i.number AS invoice, so.number AS order_number,
         c.id AS customer_id, c.name AS customer_name, c.document_number AS customer_document,
         i.issue_date, r.due_date, r.currency, r.total_cents, r.withheld_cents, r.paid_cents,
         r.balance_cents, r.status::text AS status,
         (SELECT min(ri.due_date) FROM receivable_installments ri
           WHERE ri.receivable_id = r.id AND ri.paid_cents < ri.amount_cents) AS oldest_open
    FROM receivables r
    JOIN invoices i ON i.id = r.invoice_id
    JOIN customers c ON c.id = r.customer_id
    LEFT JOIN sales_orders so ON so.id = r.sales_order_id`;

@Injectable()
export class PrismaCollectionsReadModel implements CollectionsReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async listReceivables(filter: CustomerReceivableFilter): Promise<Page<CustomerReceivableRow>> {
    const conditions: Prisma.Sql[] = [Prisma.sql`r.debtor_kind = 'customer'`];
    if (filter.customerId !== null) conditions.push(Prisma.sql`r.customer_id = ${filter.customerId}::uuid`);
    if (filter.q !== null) {
      const like = `%${filter.q}%`;
      conditions.push(
        Prisma.sql`(i.series || '-' || i.number ILIKE ${like} OR c.name ILIKE ${like}
                    OR c.document_number LIKE ${like} OR so.number ILIKE ${like})`,
      );
    }
    const overdueSql = Prisma.sql`EXISTS (SELECT 1 FROM receivable_installments ri
      WHERE ri.receivable_id = r.id AND ri.paid_cents < ri.amount_cents AND ri.due_date < ${filter.today}::date)`;
    if (filter.overdue || filter.status === 'overdue') conditions.push(overdueSql);
    else if (filter.status !== null) conditions.push(Prisma.sql`r.status::text = ${filter.status}`);
    const where = Prisma.join(conditions, ' AND ');
    const [rows, [count]] = await Promise.all([
      this.prisma.$queryRaw<ReceivableSqlRow[]>`
        ${RECEIVABLE_SELECT} WHERE ${where}
        ORDER BY (r.balance_cents > 0) DESC, r.due_date, r.id
        LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`,
      this.prisma.$queryRaw<[{ n: bigint }]>`
        SELECT count(*) AS n FROM receivables r JOIN invoices i ON i.id = r.invoice_id
          JOIN customers c ON c.id = r.customer_id LEFT JOIN sales_orders so ON so.id = r.sales_order_id
         WHERE ${where}`,
    ]);
    return {
      items: rows.map((row) => toReceivableRow(row, filter.today)),
      total: Number(count.n),
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async getReceivable(id: string, today: IsoDate): Promise<CustomerReceivableDetail | null> {
    const [row] = await this.prisma.$queryRaw<ReceivableSqlRow[]>`
      ${RECEIVABLE_SELECT} WHERE r.id = ${id}::uuid AND r.debtor_kind = 'customer'`;
    if (row === undefined) return null;
    const [installments, actions] = await Promise.all([
      this.prisma.receivableInstallment.findMany({
        where: { receivableId: id },
        orderBy: { installmentNumber: 'asc' },
        include: {
          applications: {
            orderBy: { appliedAt: 'asc' },
            include: { receipt: { select: { id: true, number: true } } },
          },
        },
      }),
      this.prisma.collectionAction.findMany({
        where: { receivableId: id },
        orderBy: [{ performedAt: 'asc' }, { id: 'asc' }],
        include: { dunningStep: { select: { offsetDays: true } } },
      }),
    ]);
    const userIds = [
      ...new Set(actions.flatMap((a) => (a.performedByUserId === null ? [] : [a.performedByUserId]))),
    ];
    const users = new Map(
      (
        await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, fullName: true },
        })
      ).map((u) => [u.id, u.fullName]),
    );
    return {
      ...toReceivableRow(row, today),
      installments: installments.map((installment) => ({
        id: installment.id,
        number: installment.installmentNumber,
        dueDate: isoDate(installment.dueDate),
        amountCents: Number(installment.amountCents),
        paidCents: Number(installment.paidCents),
        balanceCents: Number(installment.amountCents - installment.paidCents),
        status: installment.status,
        applications: installment.applications.map((application) => ({
          receiptId: application.receipt.id,
          receiptNumber: application.receipt.number,
          amountCents: Number(application.amountCents),
          appliedAt: application.appliedAt,
        })),
      })),
      actions: actions.map((action) => ({
        id: action.id,
        action: action.action,
        channel: action.channel,
        contactName: action.contactName,
        result: action.result,
        promiseDate: action.promiseDate === null ? null : isoDate(action.promiseDate),
        promiseAmountCents: action.promiseAmountCents === null ? null : Number(action.promiseAmountCents),
        performedBy:
          action.performedByUserId === null
            ? null
            : { id: action.performedByUserId, name: users.get(action.performedByUserId) ?? '' },
        dunningOffsetDays: action.dunningStep?.offsetDays ?? null,
        performedAt: action.performedAt,
      })),
    };
  }

  async aging(today: IsoDate): Promise<AgingReport> {
    const rows = await this.prisma.$queryRaw<
      { customer_id: string; name: string; document: string; due_date: Date; balance: bigint }[]
    >`
      SELECT c.id AS customer_id, c.name, c.document_number AS document, ri.due_date,
             ri.amount_cents - ri.paid_cents AS balance
        FROM receivable_installments ri
        JOIN receivables r ON r.id = ri.receivable_id
        JOIN customers c ON c.id = r.customer_id
       WHERE r.debtor_kind = 'customer' AND ri.paid_cents < ri.amount_cents
       ORDER BY c.name, c.id`;
    const customers = new Map<string, AgingRow>();
    const empty = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over_90: 0, totalCents: 0 };
    const totals = { ...empty };
    for (const row of rows) {
      const current = customers.get(row.customer_id) ?? {
        customerId: row.customer_id,
        customerName: row.name,
        documentNumber: row.document,
        ...empty,
      };
      const bucket = agingBucket(isoDate(row.due_date), today);
      const amount = Number(row.balance);
      customers.set(row.customer_id, {
        ...current,
        [bucket]: current[bucket] + amount,
        totalCents: current.totalCents + amount,
      });
      totals[bucket] += amount;
      totals.totalCents += amount;
    }
    return { date: today, customers: [...customers.values()], totals };
  }

  async listReceipts(filter: ReceiptFilter): Promise<Page<ReceiptRow>> {
    const where: Prisma.CustomerReceiptWhereInput = {
      ...(filter.status === null ? {} : { status: filter.status as ReceiptRecord['status'] }),
      ...(filter.customerId === null ? {} : { customerId: filter.customerId }),
      ...(filter.q === null
        ? {}
        : {
            OR: [
              { number: { contains: filter.q, mode: 'insensitive' } },
              { operationNumber: { contains: filter.q, mode: 'insensitive' } },
              { customer: { name: { contains: filter.q, mode: 'insensitive' } } },
            ],
          }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.customerReceipt.findMany({
        where,
        include: receiptInclude,
        orderBy: [{ receiptDate: 'desc' }, { number: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.customerReceipt.count({ where }),
    ]);
    return { items: rows.map(toReceiptRow), total, page: filter.page, pageSize: filter.pageSize };
  }

  async getReceipt(id: string): Promise<ReceiptDetail | null> {
    const row = await this.prisma.customerReceipt.findUnique({
      where: { id },
      include: {
        ...receiptInclude,
        applications: {
          orderBy: { appliedAt: 'asc' },
          include: {
            installment: {
              select: {
                id: true,
                installmentNumber: true,
                receivableId: true,
                receivable: { select: { invoice: { select: { series: true, number: true } } } },
              },
            },
          },
        },
      },
    });
    if (row === null) return null;
    const creator =
      row.createdByUserId === null
        ? null
        : await this.prisma.user.findUnique({
            where: { id: row.createdByUserId },
            select: { id: true, fullName: true },
          });
    return {
      ...toReceiptRow(row),
      notes: row.notes,
      createdBy: creator === null ? null : { id: creator.id, name: creator.fullName },
      createdAt: row.createdAt,
      applications: row.applications.map((application) => {
        const invoice = application.installment.receivable.invoice;
        return {
          installmentId: application.installment.id,
          receivableId: application.installment.receivableId,
          invoiceNumber: invoice === null ? '' : `${invoice.series}-${invoice.number}`,
          installmentNumber: application.installment.installmentNumber,
          amountCents: Number(application.amountCents),
          appliedAt: application.appliedAt,
        };
      }),
    };
  }
}

const receiptInclude = {
  customer: { select: { id: true, name: true, documentNumber: true } },
  companyBankAccount: { select: { id: true, bankName: true, accountNumber: true } },
} satisfies Prisma.CustomerReceiptInclude;

function toReceiptRow(row: Prisma.CustomerReceiptGetPayload<{ include: typeof receiptInclude }>): ReceiptRow {
  return {
    id: row.id,
    number: row.number,
    customer: row.customer,
    bankAccount: row.companyBankAccount,
    medium: row.medium,
    operationNumber: row.operationNumber,
    receiptDate: isoDate(row.receiptDate),
    amountCents: num(row.amountCents),
    appliedCents: num(row.appliedCents),
    availableCents: num(row.amountCents) - num(row.appliedCents),
    status: row.status,
    version: row.version,
  };
}
