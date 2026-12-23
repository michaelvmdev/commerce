import { Injectable } from '@nestjs/common';
import { type DomainError, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { dateOf, isoDate } from '../../../payables/infrastructure/persistence/prisma-payables';
import {
  type ClosingFactsPart,
  type ClosingFactsSource,
  type FxLedger,
  type ManualEntries,
  type ManualEntryFilters,
  type ManualEntryView,
  type Page,
} from '../../application/ports';
import { type FxBalance, type FxRate, type RevaluationLine } from '../../domain/fx-revaluation';
import {
  entryDraftOf,
  type ManualEntryContent,
  type ManualEntryKind,
  type ManualEntryRecord,
  type ManualEntryStatus,
} from '../../domain/manual-entry';
import { type EntryDraft, type EntryLineDraft } from '../../domain/posting';
import { writeEntry } from './prisma-accounting';

const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

const addDays = (date: IsoDate, days: number): IsoDate =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10) as IsoDate;

const limaStart = (date: IsoDate) => Prisma.sql`(${date}::date::timestamp AT TIME ZONE 'America/Lima')`;

// ─── Asientos manuales ────────────────────────────────────────────────────

const manualInclude = {
  createdBy: { select: { fullName: true } },
  journalEntry: { select: { cuo: true } },
} as const;
type ManualRow = Prisma.ManualJournalEntryGetPayload<{ include: typeof manualInclude }>;

const viewOf = (row: ManualRow): ManualEntryView => ({
  id: row.id,
  number: row.number,
  kind: row.kind as ManualEntryKind,
  journalCode: row.journalCode,
  date: isoDate(row.entryDate),
  description: row.description,
  totalCents: Number(row.totalCents),
  lines: row.lines as unknown as EntryLineDraft[],
  status: row.status as ManualEntryStatus,
  statusReason: row.statusReason,
  approvalRequestId: row.approvalRequestId,
  journalEntryId: row.journalEntryId,
  createdByUserId: row.createdByUserId,
  version: row.version,
  createdByName: row.createdBy.fullName,
  createdAt: row.createdAt,
  postedAt: row.postedAt,
  cuo: row.journalEntry?.cuo ?? null,
});

const contentData = (content: ManualEntryContent) => ({
  kind: content.kind,
  journalCode: content.journalCode,
  entryDate: dateOf(content.date),
  description: content.description,
  totalCents: BigInt(content.totalCents),
  lines: json(content.lines),
});

@Injectable()
export class PrismaManualEntries implements ManualEntries {
  constructor(private readonly prisma: PrismaService) {}

  async catalog() {
    const [accounts, journals, centers] = await Promise.all([
      this.prisma.account.findMany({
        select: {
          code: true,
          name: true,
          isPostable: true,
          isActive: true,
          requiresThirdParty: true,
          requiresCostCenter: true,
          requiresDocument: true,
        },
      }),
      this.prisma.journal.findMany({ where: { isActive: true }, select: { code: true } }),
      this.prisma.costCenter.findMany({ where: { isActive: true }, select: { id: true, code: true } }),
    ]);
    return {
      accounts: new Map(accounts.map((account) => [account.code, account])),
      journals: new Set(journals.map((journal) => journal.code)),
      costCenters: new Set(centers.map((center) => center.id)),
      costCenterCodes: new Map(centers.map((center) => [center.code.toUpperCase(), center.id])),
    };
  }

  async create(id: string, content: ManualEntryContent, createdBy: string): Promise<ManualEntryView> {
    const row = await this.prisma.manualJournalEntry.create({
      data: { id, ...contentData(content), createdByUserId: createdBy },
      include: manualInclude,
    });
    return viewOf(row);
  }

  async find(id: string): Promise<ManualEntryView | null> {
    const row = await this.prisma.manualJournalEntry.findUnique({ where: { id }, include: manualInclude });
    return row === null ? null : viewOf(row);
  }

  async save(entry: ManualEntryRecord, expectedVersion: number): Promise<'saved' | 'changed'> {
    const { count } = await this.prisma.manualJournalEntry.updateMany({
      where: { id: entry.id, version: expectedVersion },
      data: {
        ...contentData(entry),
        status: entry.status,
        statusReason: entry.statusReason,
        approvalRequestId: entry.approvalRequestId,
        cancelledAt: entry.status === 'cancelled' ? new Date() : null,
        version: { increment: 1 },
      },
    });
    return count === 1 ? 'saved' : 'changed';
  }

  post(
    entry: ManualEntryRecord,
    by: string,
  ): Promise<Result<{ id: string; cuo: string }, DomainError> | 'changed'> {
    return this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string; version: number }[]>`
        SELECT status, version FROM manual_journal_entries WHERE id = ${entry.id}::uuid FOR UPDATE`;
      if (locked?.status !== 'approved' || locked.version !== entry.version) return 'changed';
      const written = await writeEntry(tx, entryDraftOf(entry), by, false, null, entry.createdByUserId);
      if (!written.ok) return written;
      await tx.manualJournalEntry.update({
        where: { id: entry.id },
        data: {
          status: 'posted',
          statusReason: null,
          journalEntryId: written.value.id,
          postedAt: new Date(),
          version: { increment: 1 },
        },
      });
      return written;
    });
  }

  async list(filters: ManualEntryFilters, page: number, pageSize: number): Promise<Page<ManualEntryView>> {
    const where: Prisma.ManualJournalEntryWhereInput = {
      ...(filters.status === null ? {} : { status: filters.status }),
      ...(filters.kind === null ? {} : { kind: filters.kind }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.manualJournalEntry.findMany({
        where,
        include: manualInclude,
        orderBy: { number: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.manualJournalEntry.count({ where }),
    ]);
    return { items: rows.map(viewOf), total };
  }
}

// ─── Diferencia de cambio ─────────────────────────────────────────────────

interface BalanceRecord {
  account_code: string;
  account_type: string;
  doc_type: string | null;
  doc_number: string | null;
  party_name: string | null;
  foreign_cents: bigint;
  pen_cents: bigint;
}

@Injectable()
export class PrismaFxLedger implements FxLedger {
  constructor(private readonly prisma: PrismaService) {}

  async balances(to: IsoDate): Promise<FxBalance[]> {
    const rows = await this.prisma.$queryRaw<BalanceRecord[]>`
      SELECT l.account_code, a.type::text AS account_type, l.third_party_doc_number AS doc_number,
             MAX(l.third_party_doc_type) AS doc_type, MAX(l.third_party_name) AS party_name,
             SUM(CASE WHEN l.debit_cents > 0 THEN COALESCE(l.foreign_amount_cents, 0)
                      ELSE -COALESCE(l.foreign_amount_cents, 0) END)::bigint AS foreign_cents,
             SUM(l.debit_cents - l.credit_cents)::bigint AS pen_cents
        FROM journal_entry_lines l
        JOIN journal_entries e ON e.id = l.entry_id AND e.status IN ('posted', 'reversed')
        JOIN accounts a ON a.code = l.account_code AND a.is_monetary
       WHERE l.currency = 'USD' AND e.entry_date <= ${to}::date
       GROUP BY l.account_code, a.type, l.third_party_doc_number
      HAVING SUM(CASE WHEN l.debit_cents > 0 THEN COALESCE(l.foreign_amount_cents, 0)
                      ELSE -COALESCE(l.foreign_amount_cents, 0) END) <> 0
          OR SUM(l.debit_cents - l.credit_cents) <> 0
       ORDER BY l.account_code, l.third_party_doc_number NULLS FIRST`;
    return rows.map((row) => ({
      accountCode: row.account_code,
      accountType: row.account_type,
      party:
        row.doc_number === null
          ? null
          : { docType: row.doc_type ?? '0', docNumber: row.doc_number, name: row.party_name ?? '' },
      foreignCents: Number(row.foreign_cents),
      penCents: Number(row.pen_cents),
    }));
  }

  async rate(on: IsoDate): Promise<FxRate | null> {
    const [row] = await this.prisma.$queryRaw<{ date: Date; source: string; buy: string; sell: string }[]>`
      SELECT date, source, buy::text AS buy, sell::text AS sell FROM exchange_rates
       WHERE currency = 'USD' AND date <= ${on}::date AND date > ${addDays(on, -10)}::date
       ORDER BY (source = 'sbs') DESC, date DESC
       LIMIT 1`;
    return row === undefined
      ? null
      : { date: isoDate(row.date), source: row.source, buy: row.buy, sell: row.sell };
  }

  record(
    draft: EntryDraft,
    lines: readonly RevaluationLine[],
    by: string,
  ): Promise<Result<{ id: string; cuo: string }, DomainError>> {
    return this.prisma.$transaction(async (tx) => {
      const written = await writeEntry(tx, draft, by, false, null);
      if (!written.ok) return written;
      const { periodId } = await tx.journalEntry.findUniqueOrThrow({
        where: { id: written.value.id },
        select: { periodId: true },
      });
      await tx.fxRevaluation.createMany({
        data: lines.map((line) => ({
          periodId,
          accountCode: line.accountCode,
          thirdPartyDocNumber: line.party?.docNumber ?? null,
          currency: 'USD',
          foreignBalanceCents: BigInt(line.foreignCents),
          rate: new Prisma.Decimal(line.rate),
          previousPenCents: BigInt(line.previousPenCents),
          newPenCents: BigInt(line.newPenCents),
          differenceCents: BigInt(line.differenceCents),
          journalEntryId: written.value.id,
        })),
      });
      return written;
    });
  }
}

// ─── Hechos del cierre ────────────────────────────────────────────────────

@Injectable()
export class PrismaClosingFacts implements ClosingFactsSource {
  constructor(private readonly prisma: PrismaService) {}

  async facts(from: IsoDate, to: IsoDate): Promise<ClosingFactsPart> {
    const end = limaStart(addDays(to, 1));
    const [manual, sales, banks, inventory, bridges] = await Promise.all([
      this.prisma.manualJournalEntry.count({
        where: {
          status: { in: ['draft', 'pending_approval', 'approved'] },
          entryDate: { gte: dateOf(from), lte: dateOf(to) },
        },
      }),
      this.prisma.$queryRaw<{ day: Date; closed: boolean; has_sales: boolean }[]>`
        WITH days AS (
          SELECT (o.placed_at AT TIME ZONE 'America/Lima')::date AS day, true AS has_sales
            FROM sales_orders o
           WHERE o.placed_at >= ${limaStart(from)} AND o.placed_at < ${end} AND o.status NOT IN ('draft', 'cancelled')
          UNION
          SELECT c.date AS day, false AS has_sales FROM daily_sales_closings c
           WHERE c.date BETWEEN ${from}::date AND ${to}::date
        )
        SELECT d.day, bool_or(d.has_sales) AS has_sales,
               EXISTS (SELECT 1 FROM daily_sales_closings c WHERE c.date = d.day AND c.status = 'closed') AS closed
          FROM days d GROUP BY d.day ORDER BY d.day`,
      this.prisma.$queryRaw<{ label: string; covered_to: Date | null; unreconciled: number }[]>`
        SELECT a.bank_name || ' ' || a.account_number AS label,
               (SELECT MAX(s.period_to) FROM bank_statements s WHERE s.company_bank_account_id = a.id) AS covered_to,
               (SELECT COUNT(*) FROM bank_statement_lines l JOIN bank_statements s ON s.id = l.statement_id
                 WHERE s.company_bank_account_id = a.id AND l.status = 'unreconciled'
                   AND l.line_date BETWEEN ${from}::date AND ${to}::date)::int AS unreconciled
          FROM company_bank_accounts a
         WHERE a.is_active
         ORDER BY a.bank_name, a.account_number`,
      this.prisma.$queryRaw<{ ledger: bigint; valuation: bigint }[]>`
        SELECT (SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0)
                  FROM journal_entry_lines l
                  JOIN journal_entries e ON e.id = l.entry_id AND e.status IN ('posted', 'reversed')
                 WHERE l.account_code LIKE '20%' AND e.entry_date <= ${to}::date)::bigint AS ledger,
               (SELECT COALESCE(SUM(ROUND(latest.units * latest.cost * 100)), 0)
                  FROM (SELECT DISTINCT ON (m.variant_id) m.balance_quantity_after AS units,
                               m.average_cost_after AS cost
                          FROM stock_movements m
                         WHERE m.occurred_at < ${end} AND m.balance_quantity_after IS NOT NULL
                         ORDER BY m.variant_id, m.occurred_at DESC, m.id DESC) latest)::bigint AS valuation`,
      this.prisma.$queryRaw<{ code: string; balance: bigint }[]>`
        SELECT a.code,
               COALESCE((SELECT SUM(l.debit_cents - l.credit_cents)
                           FROM journal_entry_lines l
                           JOIN journal_entries e ON e.id = l.entry_id AND e.status IN ('posted', 'reversed')
                          WHERE l.account_code = a.code AND e.entry_date <= ${to}::date), 0)::bigint AS balance
          FROM accounts a WHERE a.is_bridge ORDER BY a.code`,
    ]);
    return {
      periodEnd: to,
      manualEntries: manual,
      salesDays: sales.filter((day) => day.has_sales).length,
      openSalesDays: sales.filter((day) => !day.closed).map((day) => isoDate(day.day)),
      bankAccounts: banks.map((bank) => ({
        label: bank.label,
        coveredTo: bank.covered_to === null ? null : isoDate(bank.covered_to),
        unreconciledLines: bank.unreconciled,
      })),
      inventory: {
        ledgerCents: Number(inventory[0]!.ledger),
        valuationCents: Number(inventory[0]!.valuation),
      },
      bridgeAccounts: bridges.map((bridge) => ({ code: bridge.code, balanceCents: Number(bridge.balance) })),
    };
  }
}
