import { Injectable } from '@nestjs/common';
import { type IsoDate } from '@commerce/peru';

import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type ClosingFactsSource,
  type ClosingFilter,
  type ClosingPolicy,
  type Page,
  type ReceivableDetail,
  type ReceivableFilter,
  type ReceivableRow,
  type ReceivablesReadModel,
  type SettlementFilter,
  type SettlementRow,
} from '../../application/ports';
import { type ClosingFacts, type DailySalesClosingProps } from '../../domain/daily-closing';
import { type CreditKind, type ReceivableStatus } from '../../domain/psp-receivable';
import { type PspSettlementProps, type SettlementStatus } from '../../domain/psp-settlement';
import { toClosing, toSettlement } from './prisma-receivables';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const day = (value: IsoDate): Date => new Date(`${value}T00:00:00.000Z`);
const isoDay = (value: Date): IsoDate => value.toISOString().slice(0, 10);
/** Inicio del día de Lima (UTC−5) como instante. */
const limaStart = (date: IsoDate): Date => new Date(`${date}T00:00:00-05:00`);
const plusDays = (date: IsoDate, days: number): IsoDate =>
  isoDay(new Date(day(date).getTime() + days * 86_400_000));
const num = (value: bigint | number | null): number => (value === null ? 0 : Number(value));
const formatInvoice = (series: string, number: number) => `${series}-${number}`;

/** Hechos del cierre diario con SQL de solo lectura (doc 15 §10). */
@Injectable()
export class PrismaClosingFacts implements ClosingFactsSource {
  constructor(private readonly prisma: PrismaService) {}

  async factsFor(date: IsoDate, policy: ClosingPolicy): Promise<ClosingFacts> {
    const start = limaStart(date);
    const end = limaStart(plusDays(date, 1));
    // Cobrado hasta el fin del día `fecha − plazo` sin liquidar del todo.
    const settleBefore = limaStart(plusDays(date, 1 - policy.settlementDays));
    const depositBy = plusDays(date, -policy.depositDays);
    const [orders, invoices, refunds, unsettled, unmatched, undeposited, fees, totals] = await Promise.all([
      this.prisma.$queryRaw<
        { number: string; total_cents: bigint; has_charge: boolean; has_invoice: boolean }[]
      >`
        SELECT so.number, so.total_cents,
          EXISTS (SELECT 1 FROM receivables r
                  WHERE r.sales_order_id = so.id
                     OR (r.debtor_kind = 'psp' AND r.external_charge_id = so.payment->>'chargeId')) AS has_charge,
          EXISTS (SELECT 1 FROM invoices i
                  WHERE i.sales_order_id = so.id AND i.doc_type IN ('boleta', 'factura')
                    AND i.status <> 'rejected') AS has_invoice
        FROM sales_orders so
        WHERE so.channel = 'ecommerce' AND so.approved_at >= ${start} AND so.approved_at < ${end}
        ORDER BY so.number`,
      // Rechazado cuenta solo si no hay otro vigente que lo reemplace (mismo pedido, tipo y referencia).
      this.prisma.$queryRaw<{ series: string; number: number; status: string; total_cents: bigint }[]>`
        SELECT i.series, i.number, i.status::text AS status, i.total_cents
        FROM invoices i
        WHERE i.issue_date = ${date}::date
          AND (i.status IN ('draft', 'queued', 'sent', 'observed')
               OR (i.status = 'rejected' AND NOT EXISTS (
                     SELECT 1 FROM invoices o
                     WHERE o.id <> i.id AND o.doc_type = i.doc_type AND o.status <> 'rejected'
                       AND o.sales_order_id IS NOT DISTINCT FROM i.sales_order_id
                       AND o.reference_invoice_id IS NOT DISTINCT FROM i.reference_invoice_id
                       AND o.external_reference IS NOT DISTINCT FROM i.external_reference)))
        ORDER BY i.series, i.number`,
      // Nota del reembolso (por ítem si viene de una devolución, por monto si es manual) o, si el
      // reembolso canceló el pedido, su anulación: la 01 o, si ya había notas, la del saldo.
      this.prisma.$queryRaw<
        { order_number: string | null; charge_id: string; amount_cents: bigint; has_note: boolean }[]
      >`
        SELECT so.number AS order_number, r.external_charge_id AS charge_id, c.amount_cents,
          (EXISTS (SELECT 1 FROM invoices n WHERE n.external_reference = c.external_id AND n.status <> 'rejected')
           OR (c.return_external_id IS NULL AND EXISTS (
                SELECT 1 FROM invoices n JOIN invoices ref ON ref.id = n.reference_invoice_id
                WHERE n.doc_type = 'nota_credito' AND n.note_reason_code = '01' AND n.status <> 'rejected'
                  AND ref.sales_order_id = r.sales_order_id))
           OR (c.return_external_id IS NULL AND EXISTS (
                SELECT 1 FROM invoices n
                WHERE n.external_reference = 'cancel:' || so.external_reference AND n.status <> 'rejected'))
          ) AS has_note
        FROM receivable_credits c
        JOIN receivables r ON r.id = c.receivable_id
        LEFT JOIN sales_orders so ON so.id = r.sales_order_id
        WHERE c.kind = 'refund' AND c.occurred_at >= ${start} AND c.occurred_at < ${end}
          -- Las devoluciones en caja llevan su nota por la devolución (doc 19 §4), no por el reembolso.
          AND (so.channel IS NULL OR so.channel <> 'pos')
        ORDER BY c.occurred_at, c.id`,
      this.prisma.$queryRaw<
        { charge_id: string; order_number: string | null; balance_cents: bigint; charged_at: Date }[]
      >`
        SELECT r.external_charge_id AS charge_id, so.number AS order_number, r.balance_cents, r.charged_at
        FROM receivables r
        LEFT JOIN sales_orders so ON so.id = r.sales_order_id
        WHERE r.debtor_kind = 'psp' AND r.balance_cents <> 0 AND r.charged_at < ${settleBefore}
        ORDER BY r.charged_at, r.id
        LIMIT 500`,
      this.prisma.$queryRaw<
        { external_id: string; charge_id: string; kind: string; amount_cents: bigint; exception: string }[]
      >`
        SELECT s.external_id, i.external_charge_id AS charge_id, i.kind, i.amount_cents, i.exception
        FROM psp_settlement_items i
        JOIN psp_settlements s ON s.id = i.settlement_id
        WHERE NOT i.matched AND s.settlement_date <= ${date}::date
        ORDER BY s.settlement_date, i.id
        LIMIT 500`,
      this.prisma.$queryRaw<{ external_id: string; settlement_date: Date; net_cents: bigint }[]>`
        SELECT external_id, settlement_date, net_cents
        FROM psp_settlements
        WHERE status = 'matched' AND settlement_date <= ${depositBy}::date
        ORDER BY settlement_date, id`,
      // `estimated_fee_cents` es el `total_fee` de Culqi (sin IGV): se compara con la comisión sin IGV.
      this.prisma.$queryRaw<{ charge_id: string; estimated: bigint; settled: bigint }[]>`
        SELECT i.external_charge_id AS charge_id, r.estimated_fee_cents AS estimated, i.fee_cents AS settled
        FROM psp_settlement_items i
        JOIN psp_settlements s ON s.id = i.settlement_id
        JOIN receivables r ON r.id = i.receivable_id
        WHERE i.kind = 'charge' AND i.matched AND s.settlement_date = ${date}::date
          AND r.estimated_fee_cents IS NOT NULL AND r.estimated_fee_cents <> i.fee_cents
        ORDER BY i.id`,
      this.prisma.$queryRaw<
        {
          charges: bigint | null;
          refunds: bigint | null;
          invoices: bigint;
          credit_notes: bigint;
          settlements: bigint | null;
        }[]
      >`
        SELECT
          (SELECT sum(total_cents) FROM receivables
            WHERE debtor_kind = 'psp' AND charged_at >= ${start} AND charged_at < ${end}) AS charges,
          (SELECT sum(amount_cents) FROM receivable_credits
            WHERE kind = 'refund' AND occurred_at >= ${start} AND occurred_at < ${end}) AS refunds,
          (SELECT count(*) FROM invoices WHERE issue_date = ${date}::date
            AND doc_type IN ('boleta', 'factura')) AS invoices,
          (SELECT count(*) FROM invoices WHERE issue_date = ${date}::date
            AND doc_type = 'nota_credito') AS credit_notes,
          (SELECT sum(net_cents) FROM psp_settlements WHERE settlement_date = ${date}::date) AS settlements`,
    ]);
    const total = totals[0];
    return {
      paidOrders: orders.map((row) => ({
        number: row.number,
        totalCents: num(row.total_cents),
        hasCharge: row.has_charge,
        hasInvoice: row.has_invoice,
      })),
      invoicesNotAccepted: invoices.map((row) => ({
        number: formatInvoice(row.series, row.number),
        status: row.status,
        totalCents: num(row.total_cents),
      })),
      refunds: refunds.map((row) => ({
        orderNumber: row.order_number,
        chargeId: row.charge_id,
        amountCents: num(row.amount_cents),
        hasCreditNote: row.has_note,
      })),
      unsettledCharges: unsettled.map((row) => ({
        chargeId: row.charge_id,
        orderNumber: row.order_number,
        balanceCents: num(row.balance_cents),
        chargedOn: isoDay(new Date(row.charged_at.getTime() - 5 * 3_600_000)),
      })),
      unmatchedSettlementItems: unmatched.map((row) => ({
        settlementExternalId: row.external_id,
        chargeId: row.charge_id,
        kind: row.kind,
        amountCents: num(row.amount_cents),
        exception: row.exception,
      })),
      undepositedSettlements: undeposited.map((row) => ({
        externalId: row.external_id,
        settlementDate: isoDay(row.settlement_date),
        netCents: num(row.net_cents),
      })),
      feeMismatches: fees.map((row) => ({
        chargeId: row.charge_id,
        estimatedFeeCents: num(row.estimated),
        settledFeeCents: num(row.settled),
      })),
      totals: {
        chargesCents: num(total?.charges ?? null),
        refundsCents: num(total?.refunds ?? null),
        invoicesIssued: num(total?.invoices ?? null),
        creditNotesIssued: num(total?.credit_notes ?? null),
        settlementsNetCents: num(total?.settlements ?? null),
      },
    };
  }
}

const RECEIVABLE_ROW_INCLUDE = {
  salesOrder: { select: { number: true, customer: { select: { name: true } } } },
} as const satisfies Prisma.ReceivableInclude;

type ReceivableRowData = Prisma.ReceivableGetPayload<{ include: typeof RECEIVABLE_ROW_INCLUDE }>;

function toRow(row: ReceivableRowData): ReceivableRow {
  return {
    id: row.id,
    provider: row.pspProvider ?? '',
    chargeId: row.externalChargeId ?? '',
    salesOrderId: row.salesOrderId,
    salesOrderNumber: row.salesOrder?.number ?? null,
    customerName: row.salesOrder?.customer?.name ?? null,
    currency: row.currency,
    totalCents: num(row.totalCents),
    creditedCents: num(row.creditedCents),
    paidCents: num(row.paidCents),
    balanceCents: num(row.balanceCents),
    estimatedFeeCents: row.estimatedFeeCents === null ? null : num(row.estimatedFeeCents),
    status: row.status as ReceivableStatus,
    chargedAt: row.chargedAt ?? row.createdAt,
  };
}

/** Consultas de cobros, liquidaciones y cierres para el backoffice. */
@Injectable()
export class PrismaReceivablesReadModel implements ReceivablesReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async listReceivables(filter: ReceivableFilter): Promise<Page<ReceivableRow>> {
    const q = filter.q?.trim() ?? '';
    // Pasarelas y marketplaces (doc 18 §6): las del cliente B2B tienen su propia consulta.
    const where: Prisma.ReceivableWhereInput = {
      debtorKind: { in: ['psp', 'marketplace'] },
      status: filter.status ?? undefined,
      balanceCents: filter.outstanding ? { not: 0 } : undefined,
      OR:
        q === ''
          ? undefined
          : [
              { externalChargeId: q },
              { salesOrder: { number: { equals: q, mode: 'insensitive' } } },
              { salesOrder: { customer: { name: { contains: q, mode: 'insensitive' } } } },
            ],
    };
    const [total, rows] = await Promise.all([
      this.prisma.receivable.count({ where }),
      this.prisma.receivable.findMany({
        where,
        include: RECEIVABLE_ROW_INCLUDE,
        orderBy: [{ chargedAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
    ]);
    return { items: rows.map(toRow), total, page: filter.page, pageSize: filter.pageSize };
  }

  async receivable(id: string): Promise<ReceivableDetail | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.receivable.findFirst({
      where: { id, debtorKind: { in: ['psp', 'marketplace'] } },
      include: {
        ...RECEIVABLE_ROW_INCLUDE,
        credits: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
        settlementItems: {
          where: { matched: true },
          include: { settlement: { select: { id: true, externalId: true, settlementDate: true } } },
          orderBy: { id: 'asc' },
        },
      },
    });
    if (row === null) return null;
    return {
      ...toRow(row),
      credits: row.credits.map((credit) => ({
        id: credit.id,
        kind: credit.kind as CreditKind,
        externalId: credit.externalId,
        returnExternalId: credit.returnExternalId,
        amountCents: num(credit.amountCents),
        occurredAt: credit.occurredAt,
      })),
      settlements: row.settlementItems.map((item) => ({
        settlementId: item.settlement.id,
        externalId: item.settlement.externalId,
        settlementDate: isoDay(item.settlement.settlementDate),
        kind: item.kind,
        amountCents: num(item.amountCents),
        feeCents: num(item.feeCents),
        feeTaxCents: num(item.feeTaxCents),
      })),
      version: row.version,
    };
  }

  async listSettlements(filter: SettlementFilter): Promise<Page<SettlementRow>> {
    const where: Prisma.PspSettlementWhereInput = {
      status: filter.status ?? undefined,
      settlementDate: {
        gte: filter.from === null ? undefined : day(filter.from),
        lte: filter.to === null ? undefined : day(filter.to),
      },
    };
    const [total, rows] = await Promise.all([
      this.prisma.pspSettlement.count({ where }),
      this.prisma.pspSettlement.findMany({
        where,
        include: { _count: { select: { items: true } } },
        orderBy: [{ settlementDate: 'desc' }, { createdAt: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
    ]);
    const unmatched = await this.prisma.pspSettlementItem.groupBy({
      by: ['settlementId'],
      where: { settlementId: { in: rows.map((row) => row.id) }, matched: false },
      _count: { _all: true },
    });
    const unmatchedBy = new Map(unmatched.map((group) => [group.settlementId, group._count._all]));
    return {
      items: rows.map((row) => ({
        id: row.id,
        provider: row.provider,
        externalId: row.externalId,
        settlementDate: isoDay(row.settlementDate),
        currency: row.currency,
        grossCents: num(row.grossCents),
        feesCents: num(row.feesCents),
        feesTaxCents: num(row.feesTaxCents),
        refundsCents: num(row.refundsCents),
        chargebacksCents: num(row.chargebacksCents),
        netCents: num(row.netCents),
        status: row.status as SettlementStatus,
        items: row._count.items,
        unmatchedItems: unmatchedBy.get(row.id) ?? 0,
        depositedAt: row.depositedAt,
      })),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async settlement(id: string): Promise<PspSettlementProps | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.pspSettlement.findUnique({
      where: { id },
      include: { items: { orderBy: { id: 'asc' } } },
    });
    if (row === null) return null;
    const user =
      row.createdByUserId === null
        ? null
        : await this.prisma.user.findUnique({
            where: { id: row.createdByUserId },
            select: { fullName: true },
          });
    return toSettlement(row, user?.fullName ?? null).snapshot();
  }

  async listClosings(filter: ClosingFilter): Promise<Page<DailySalesClosingProps>> {
    const where: Prisma.DailySalesClosingWhereInput = {
      date: {
        gte: filter.from === null ? undefined : day(filter.from),
        lte: filter.to === null ? undefined : day(filter.to),
      },
    };
    const [total, rows] = await Promise.all([
      this.prisma.dailySalesClosing.count({ where }),
      this.prisma.dailySalesClosing.findMany({
        where,
        orderBy: { date: 'desc' },
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
    ]);
    return {
      items: rows.map((row) => toClosing(row).snapshot()),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }
}
