import { Injectable } from '@nestjs/common';
import { type IsoDate } from '@commerce/peru';
import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { type Actor } from '../../application/ports';
import {
  type AnalysisRow,
  type FinancialReports,
  type LedgerMovement,
  type LedgerView,
  type ReportAccount,
} from '../../application/reporting';
import {
  type AccountBalance,
  type Sign,
  type StatementKind,
  type StatementLineInput,
} from '../../domain/financial-statements';
import { type PleRow } from '../../domain/ple';

const isoDate = (value: Date): IsoDate => value.toISOString().slice(0, 10);
const isoOrNull = (value: Date | null): IsoDate | null => (value === null ? null : isoDate(value));
const sign = (value: number): Sign => (value < 0 ? -1 : 1);
const POSTED = Prisma.sql`e.status IN ('posted', 'reversed')`;

/** Libros, estados financieros y su definición (doc 16 §10–11), solo lectura salvo la definición. */
@Injectable()
export class PrismaFinancialReports implements FinancialReports {
  constructor(private readonly prisma: PrismaService) {}

  async accountCodes(): Promise<Set<string>> {
    const rows = await this.prisma.account.findMany({ select: { code: true } });
    return new Set(rows.map((row) => row.code));
  }

  async account(code: string): Promise<ReportAccount | null> {
    const row = await this.prisma.account.findUnique({ where: { code } });
    return row === null ? null : { code: row.code, name: row.name, nature: row.nature };
  }

  async definition(statement: StatementKind): Promise<StatementLineInput[]> {
    return this.definitionIn(this.prisma, statement);
  }

  private async definitionIn(
    db: Prisma.TransactionClient,
    statement: StatementKind,
  ): Promise<StatementLineInput[]> {
    const lines = await db.financialStatementLine.findMany({
      where: { statement },
      include: { parent: { select: { code: true } }, mappings: { orderBy: { accountCode: 'asc' } } },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
    return lines.map((line) => ({
      code: line.code,
      name: line.name,
      parentCode: line.parent?.code ?? null,
      sortOrder: line.sortOrder,
      sign: sign(line.sign),
      isHidden: line.isHidden,
      accounts: line.mappings.map((m) => ({ accountCode: m.accountCode, sign: sign(m.sign) })),
    }));
  }

  async replaceDefinition(
    statement: StatementKind,
    lines: readonly StatementLineInput[],
    actor: Actor,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`financial_statement:${statement}`}))`;
      const before = await this.definitionIn(tx, statement);
      await tx.financialStatementLine.deleteMany({ where: { statement } });
      const ids = new Map<string, string>();
      for (const line of lines) {
        const created = await tx.financialStatementLine.create({
          data: {
            statement,
            code: line.code,
            name: line.name,
            sortOrder: line.sortOrder,
            sign: line.sign,
            isHidden: line.isHidden,
            mappings: { create: line.accounts.map((a) => ({ accountCode: a.accountCode, sign: a.sign })) },
          },
        });
        ids.set(line.code, created.id);
      }
      for (const line of lines) {
        if (line.parentCode === null) continue;
        await tx.financialStatementLine.update({
          where: { id: ids.get(line.code)! },
          data: { parentId: ids.get(line.parentCode)! },
        });
      }
      await tx.auditLog.create({
        data: {
          actorType: 'user',
          actorId: actor.userId,
          action: 'accounting.statement_replaced',
          entityType: 'financial_statement',
          entityId: statement,
          before: before as unknown as Prisma.InputJsonValue,
          after: lines as unknown as Prisma.InputJsonValue,
          occurredAt: actor.at,
        },
      });
    });
  }

  async balances(year: number, month: number): Promise<AccountBalance[]> {
    const rows = await this.prisma.$queryRaw<
      { code: string; name: string; element: number; balance: bigint }[]
    >`
      SELECT l.account_code AS code, a.name, a.element::int AS element,
             SUM(l.debit_cents - l.credit_cents)::bigint AS balance
        FROM journal_entry_lines l
        JOIN journal_entries e ON e.id = l.entry_id AND ${POSTED}
        JOIN accounting_periods p ON p.id = e.period_id AND p.fiscal_year = ${year} AND p.month <= ${month}
        JOIN accounts a ON a.code = l.account_code
       GROUP BY l.account_code, a.name, a.element
       ORDER BY l.account_code`;
    return rows.map((row) => ({
      code: row.code,
      name: row.name,
      element: row.element,
      balanceCents: Number(row.balance),
    }));
  }

  async ledger(
    account: ReportAccount,
    year: number,
    month: number,
    page: number,
    pageSize: number,
  ): Promise<LedgerView> {
    const prefix = `${account.code}%`;
    const [totals] = await this.prisma.$queryRaw<
      { opening: bigint; debit: bigint; credit: bigint; lines: bigint }[]
    >`
      SELECT COALESCE(SUM(l.debit_cents - l.credit_cents) FILTER (WHERE p.month < ${month}), 0)::bigint AS opening,
             COALESCE(SUM(l.debit_cents) FILTER (WHERE p.month = ${month}), 0)::bigint AS debit,
             COALESCE(SUM(l.credit_cents) FILTER (WHERE p.month = ${month}), 0)::bigint AS credit,
             COUNT(*) FILTER (WHERE p.month = ${month})::bigint AS lines
        FROM journal_entry_lines l
        JOIN journal_entries e ON e.id = l.entry_id AND ${POSTED}
        JOIN accounting_periods p ON p.id = e.period_id AND p.fiscal_year = ${year} AND p.month <= ${month}
       WHERE l.account_code LIKE ${prefix}`;
    const opening = Number(totals!.opening);
    const rows = await this.prisma.$queryRaw<
      {
        entry_id: string;
        entry_date: Date;
        journal_code: string;
        entry_number: number;
        cuo: string;
        line_number: number;
        account_code: string;
        description: string;
        third_party_doc_type: string | null;
        third_party_doc_number: string | null;
        third_party_name: string | null;
        document_type_code: string | null;
        document_series: string | null;
        document_number: string | null;
        debit_cents: bigint;
        credit_cents: bigint;
        running: bigint;
      }[]
    >`
      SELECT * FROM (
        SELECT e.id AS entry_id, e.entry_date, e.journal_code, e.entry_number, e.cuo,
               l.line_number::int AS line_number, l.account_code, COALESCE(l.description, e.description) AS description,
               l.third_party_doc_type, l.third_party_doc_number, l.third_party_name,
               l.document_type_code, l.document_series, l.document_number, l.debit_cents, l.credit_cents,
               SUM(l.debit_cents - l.credit_cents) OVER (
                 ORDER BY e.entry_date, e.journal_code, e.entry_number, l.line_number
                 ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)::bigint AS running
          FROM journal_entry_lines l
          JOIN journal_entries e ON e.id = l.entry_id AND ${POSTED}
          JOIN accounting_periods p ON p.id = e.period_id AND p.fiscal_year = ${year} AND p.month = ${month}
         WHERE l.account_code LIKE ${prefix}) movements
       ORDER BY entry_date, journal_code, entry_number, line_number
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
    const items: LedgerMovement[] = rows.map((row) => ({
      entryId: row.entry_id,
      date: isoDate(row.entry_date),
      journalCode: row.journal_code,
      entryNumber: row.entry_number,
      cuo: row.cuo,
      lineNumber: row.line_number,
      accountCode: row.account_code,
      description: row.description,
      thirdParty:
        row.third_party_doc_number === null
          ? null
          : {
              docType: row.third_party_doc_type,
              docNumber: row.third_party_doc_number,
              name: row.third_party_name,
            },
      document:
        row.document_type_code === null
          ? null
          : { typeCode: row.document_type_code, series: row.document_series, number: row.document_number },
      debitCents: Number(row.debit_cents),
      creditCents: Number(row.credit_cents),
      balanceCents: opening + Number(row.running),
    }));
    const debit = Number(totals!.debit);
    const credit = Number(totals!.credit);
    return {
      account,
      period: `${year}-${String(month).padStart(2, '0')}`,
      openingCents: opening,
      debitCents: debit,
      creditCents: credit,
      closingCents: opening + debit - credit,
      movements: { items, total: Number(totals!.lines), page, pageSize },
    };
  }

  async analysis(accountCode: string, date: IsoDate): Promise<AnalysisRow[]> {
    const rows = await this.prisma.$queryRaw<
      {
        doc_type: string | null;
        doc_number: string | null;
        name: string | null;
        type_code: string | null;
        series: string | null;
        number: string | null;
        document_date: Date | null;
        due_date: Date | null;
        debit: bigint;
        credit: bigint;
      }[]
    >`
      SELECT l.third_party_doc_type AS doc_type, l.third_party_doc_number AS doc_number,
             max(l.third_party_name) AS name, l.document_type_code AS type_code, l.document_series AS series,
             l.document_number AS number, min(l.document_date) AS document_date, max(l.due_date) AS due_date,
             SUM(l.debit_cents)::bigint AS debit, SUM(l.credit_cents)::bigint AS credit
        FROM journal_entry_lines l
        JOIN journal_entries e ON e.id = l.entry_id AND ${POSTED} AND e.entry_date <= ${date}::date
        JOIN accounting_periods p ON p.id = e.period_id
                                 AND p.fiscal_year = ${Number(date.slice(0, 4))} AND p.month <= 12
       WHERE l.account_code LIKE ${`${accountCode}%`}
       GROUP BY l.third_party_doc_type, l.third_party_doc_number, l.document_type_code, l.document_series,
                l.document_number
       ORDER BY l.third_party_doc_number NULLS LAST, l.document_series, l.document_number
       LIMIT 5000`;
    return rows.map((row) => ({
      docType: row.doc_type,
      docNumber: row.doc_number,
      name: row.name,
      typeCode: row.type_code,
      series: row.series,
      number: row.number,
      documentDate: isoOrNull(row.document_date),
      dueDate: isoOrNull(row.due_date),
      debitCents: Number(row.debit),
      creditCents: Number(row.credit),
    }));
  }

  async pleRows(year: number, month: number): Promise<PleRow[]> {
    const months = [month, ...(month === 1 ? [0] : []), ...(month === 12 ? [13] : [])];
    const rows = await this.prisma.$queryRaw<
      {
        month: number;
        journal_code: string;
        cuo: string;
        entry_date: Date;
        entry_description: string;
        line_number: number;
        line_description: string | null;
        account_code: string;
        cost_center: string | null;
        currency: string;
        third_party_doc_type: string | null;
        third_party_doc_number: string | null;
        document_type_code: string | null;
        document_series: string | null;
        document_number: string | null;
        document_date: Date | null;
        due_date: Date | null;
        debit_cents: bigint;
        credit_cents: bigint;
      }[]
    >`
      SELECT p.month::int AS month, e.journal_code, e.cuo, e.entry_date, e.description AS entry_description,
             l.line_number::int AS line_number, l.description AS line_description, l.account_code,
             cc.code AS cost_center, l.currency, l.third_party_doc_type, l.third_party_doc_number,
             l.document_type_code, l.document_series, l.document_number, l.document_date, l.due_date,
             l.debit_cents, l.credit_cents
        FROM journal_entries e
        JOIN accounting_periods p ON p.id = e.period_id AND p.fiscal_year = ${year} AND p.month = ANY(${months}::int[])
        JOIN journal_entry_lines l ON l.entry_id = e.id
        LEFT JOIN cost_centers cc ON cc.id = l.cost_center_id
       WHERE ${POSTED}
       ORDER BY p.month = 0 DESC, p.month, e.journal_code, e.entry_number, l.line_number`;
    return rows.map((row) => ({
      month: row.month,
      journalCode: row.journal_code,
      cuo: row.cuo,
      entryDate: isoDate(row.entry_date),
      entryDescription: row.entry_description,
      lineNumber: row.line_number,
      lineDescription: row.line_description,
      accountCode: row.account_code,
      costCenter: row.cost_center,
      currency: row.currency,
      thirdPartyDocType: row.third_party_doc_type,
      thirdPartyDocNumber: row.third_party_doc_number,
      documentTypeCode: row.document_type_code,
      documentSeries: row.document_series,
      documentNumber: row.document_number,
      documentDate: isoOrNull(row.document_date),
      dueDate: isoOrNull(row.due_date),
      debitCents: Number(row.debit_cents),
      creditCents: Number(row.credit_cents),
    }));
  }

  async companyRuc(): Promise<string | null> {
    const company = await this.prisma.company.findUnique({ where: { id: 1 }, select: { ruc: true } });
    return company?.ruc ?? null;
  }
}
