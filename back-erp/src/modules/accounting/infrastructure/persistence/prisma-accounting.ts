import { Injectable } from '@nestjs/common';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { dateOf, isoDate, isoDateOrNull } from '../../../payables/infrastructure/persistence/prisma-payables';
import { type ChecklistItem } from '../../domain/closing-checklist';
import {
  type AccountRecord,
  type PeriodState,
  type PostedEntry,
  cuoOf,
  periodLabel,
  periodOf,
} from '../../domain/ledger';
import {
  type AccountDetermination,
  type Conditions,
  type EntryDraft,
  type LedgerAccount,
  type PostingEventType,
  type PostingRule,
} from '../../domain/posting';
import {
  type AccountingConfig,
  type AccountingPeriods,
  type AccountingQueries,
  type AccountRow,
  type Actor,
  type EntryDetail,
  type EntryFilters,
  type EntryRow,
  type IssueRow,
  type JournalBook,
  type JournalExportRow,
  type Page,
  type PeriodRow,
  type PostingIssue,
  type PostingIssues,
  type TrialBalanceRow,
} from '../../application/ports';

export type Tx = Prisma.TransactionClient;

export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const json = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

export async function audit(
  tx: Tx,
  actor: Actor,
  action: string,
  entityType: string,
  entityId: string,
  before: unknown,
  after: unknown,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorType: 'user',
      actorId: actor.userId,
      action,
      entityType,
      entityId,
      ...(before === null ? {} : { before: json(before) }),
      ...(after === null ? {} : { after: json(after) }),
      occurredAt: actor.at,
    },
  });
}

// ─── Configuración: plan de cuentas, reglas y determinaciones ─────────────

type AccountRowDb = Prisma.AccountGetPayload<object>;

const accountRecord = (row: AccountRowDb): AccountRecord => ({
  code: row.code,
  name: row.name,
  parentCode: row.parentCode,
  level: row.level,
  element: row.element,
  nature: row.nature,
  type: row.type,
  isPostable: row.isPostable,
  requiresThirdParty: row.requiresThirdParty,
  requiresDocument: row.requiresDocument,
  requiresCostCenter: row.requiresCostCenter,
  isMonetary: row.isMonetary,
  currency: row.currency,
  isActive: row.isActive,
});

const ruleInclude = { lines: { orderBy: { lineNumber: 'asc' } } } as const;
type RuleRowDb = Prisma.PostingRuleGetPayload<{ include: typeof ruleInclude }>;

const ruleOf = (row: RuleRowDb): PostingRule => ({
  id: row.id,
  code: row.code,
  name: row.name,
  eventType: row.eventType as PostingEventType,
  conditions: (row.conditions ?? {}) as Conditions,
  journalCode: row.journalCode,
  descriptionTemplate: row.descriptionTemplate,
  priority: row.priority,
  isActive: row.isActive,
  validFrom: isoDate(row.validFrom),
  validTo: isoDateOrNull(row.validTo),
  lines: row.lines.map((line) => ({
    lineNumber: line.lineNumber,
    side: line.side,
    accountCode: line.accountCode,
    determinationKey: line.determinationKey,
    amountSource: line.amountSource,
    conditions: (line.conditions ?? null) as Conditions | null,
    withCostCenter: line.costCenterSource !== null,
    withParty: line.thirdPartySource !== null,
  })),
});

const ruleData = (rule: Omit<PostingRule, 'id'>) => ({
  name: rule.name,
  conditions: json(rule.conditions),
  journalCode: rule.journalCode,
  descriptionTemplate: rule.descriptionTemplate,
  priority: rule.priority,
  isActive: rule.isActive,
  validFrom: dateOf(rule.validFrom),
  validTo: rule.validTo === null ? null : dateOf(rule.validTo),
});

const ruleLinesData = (rule: Omit<PostingRule, 'id'>) =>
  rule.lines.map((line) => ({
    lineNumber: line.lineNumber,
    side: line.side,
    accountCode: line.accountCode,
    determinationKey: line.determinationKey,
    amountSource: line.amountSource,
    conditions: line.conditions === null ? Prisma.DbNull : json(line.conditions),
    costCenterSource: line.withCostCenter ? 'document' : null,
    thirdPartySource: line.withParty ? 'document' : null,
  }));

const determinationOf = (row: Prisma.AccountDeterminationGetPayload<object>): AccountDetermination => ({
  id: row.id,
  key: row.key,
  dimensions: (row.dimensions ?? {}) as Record<string, string>,
  accountCode: row.accountCode,
  priority: row.priority,
  validFrom: isoDate(row.validFrom),
  validTo: isoDateOrNull(row.validTo),
});

const determinationData = (d: Omit<AccountDetermination, 'id'>) => ({
  key: d.key,
  dimensions: json(d.dimensions),
  accountCode: d.accountCode,
  priority: d.priority,
  validFrom: dateOf(d.validFrom),
  validTo: d.validTo === null ? null : dateOf(d.validTo),
});

@Injectable()
export class PrismaAccountingConfig implements AccountingConfig {
  constructor(private readonly prisma: PrismaService) {}

  async rules(): Promise<PostingRule[]> {
    const rows = await this.prisma.postingRule.findMany({ include: ruleInclude, orderBy: { code: 'asc' } });
    return rows.map(ruleOf);
  }

  async rule(id: string): Promise<PostingRule | null> {
    const row = await this.prisma.postingRule.findUnique({ where: { id }, include: ruleInclude });
    return row === null ? null : ruleOf(row);
  }

  async determinations(): Promise<AccountDetermination[]> {
    const rows = await this.prisma.accountDetermination.findMany({
      orderBy: [{ key: 'asc' }, { id: 'asc' }],
    });
    return rows.map(determinationOf);
  }

  async determination(id: string): Promise<AccountDetermination | null> {
    const row = await this.prisma.accountDetermination.findUnique({ where: { id } });
    return row === null ? null : determinationOf(row);
  }

  async ledgerAccounts(): Promise<Map<string, LedgerAccount>> {
    const rows = await this.prisma.account.findMany({
      select: {
        code: true,
        name: true,
        isPostable: true,
        isActive: true,
        requiresThirdParty: true,
        requiresCostCenter: true,
        requiresDocument: true,
      },
    });
    return new Map(rows.map((row) => [row.code, row]));
  }

  async account(code: string): Promise<AccountRecord | null> {
    const row = await this.prisma.account.findUnique({ where: { code } });
    return row === null ? null : accountRecord(row);
  }

  async accountHasEntries(code: string): Promise<boolean> {
    return (
      (await this.prisma.journalEntryLine.findFirst({
        where: { accountCode: code },
        select: { id: true },
      })) !== null
    );
  }

  async journals(): Promise<Set<string>> {
    const rows = await this.prisma.journal.findMany({ where: { isActive: true }, select: { code: true } });
    return new Set(rows.map((row) => row.code));
  }

  async createAccount(account: AccountRecord, actor: Actor): Promise<'created' | 'exists'> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.account.create({
          data: {
            code: account.code,
            name: account.name,
            parentCode: account.parentCode,
            level: account.level,
            element: account.element,
            nature: account.nature,
            type: account.type as AccountRowDb['type'],
            isPostable: account.isPostable,
            requiresThirdParty: account.requiresThirdParty,
            requiresDocument: account.requiresDocument,
            requiresCostCenter: account.requiresCostCenter,
            isMonetary: account.isMonetary,
            currency: account.currency,
            isActive: account.isActive,
          },
        });
        // La cuenta padre pasa a ser de agrupación (el trigger lo impide si ya tenía asientos).
        if (account.parentCode !== null) {
          await tx.account.update({ where: { code: account.parentCode }, data: { isPostable: false } });
        }
        await audit(tx, actor, 'accounting.account_created', 'account', account.code, null, account);
      });
      return 'created';
    } catch (error) {
      if (isUniqueViolation(error)) return 'exists';
      throw error;
    }
  }

  async updateAccount(before: AccountRecord, after: AccountRecord, actor: Actor): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.account.update({
        where: { code: before.code },
        data: {
          name: after.name,
          requiresThirdParty: after.requiresThirdParty,
          requiresDocument: after.requiresDocument,
          requiresCostCenter: after.requiresCostCenter,
          isMonetary: after.isMonetary,
          currency: after.currency,
          isActive: after.isActive,
        },
      });
      await audit(tx, actor, 'accounting.account_updated', 'account', before.code, before, after);
    });
  }

  async createRule(rule: Omit<PostingRule, 'id'>, actor: Actor): Promise<{ id: string } | 'exists'> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.postingRule.create({
          data: {
            ...ruleData(rule),
            code: rule.code,
            eventType: rule.eventType,
            lines: { create: ruleLinesData(rule) },
          },
          select: { id: true },
        });
        await audit(tx, actor, 'accounting.posting_rule_created', 'posting_rule', created.id, null, rule);
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return 'exists';
      throw error;
    }
  }

  async updateRule(id: string, rule: Omit<PostingRule, 'id'>, actor: Actor): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.postingRule.findUniqueOrThrow({ where: { id }, include: ruleInclude });
      await tx.postingRuleLine.deleteMany({ where: { ruleId: id } });
      await tx.postingRule.update({
        where: { id },
        data: { ...ruleData(rule), lines: { create: ruleLinesData(rule) } },
      });
      await audit(tx, actor, 'accounting.posting_rule_updated', 'posting_rule', id, ruleOf(before), rule);
    });
  }

  async createDetermination(d: Omit<AccountDetermination, 'id'>, actor: Actor): Promise<{ id: string }> {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.accountDetermination.create({
        data: determinationData(d),
        select: { id: true },
      });
      await audit(
        tx,
        actor,
        'accounting.determination_created',
        'account_determination',
        created.id,
        null,
        d,
      );
      return created;
    });
  }

  async updateDetermination(id: string, d: Omit<AccountDetermination, 'id'>, actor: Actor): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.accountDetermination.findUniqueOrThrow({ where: { id } });
      await tx.accountDetermination.update({ where: { id }, data: determinationData(d) });
      await audit(
        tx,
        actor,
        'accounting.determination_updated',
        'account_determination',
        id,
        determinationOf(before),
        d,
      );
    });
  }
}

// ─── Libro diario: numeración, contabilización y extornos ─────────────────

@Injectable()
export class PrismaJournalBook implements JournalBook {
  constructor(private readonly prisma: PrismaService) {}

  async post(
    draft: EntryDraft,
    by: string | null,
    automatic: boolean,
  ): Promise<Result<{ id: string; cuo: string }, DomainError> | 'duplicate'> {
    try {
      return await this.prisma.$transaction((tx) => writeEntry(tx, draft, by, automatic, null));
    } catch (error) {
      if (automatic && isUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async reverse(
    originalId: string,
    draft: EntryDraft,
    by: string | null,
  ): Promise<Result<{ id: string; cuo: string }, DomainError>> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const [original] = await tx.$queryRaw<{ status: string; cuo: string }[]>`
          SELECT status::text AS status, cuo FROM journal_entries WHERE id = ${originalId}::uuid FOR UPDATE`;
        if (original?.status !== 'posted') {
          return err(
            DomainError.conflict('accounting.entry_already_reversed', 'El asiento ya fue extornado o cambió'),
          );
        }
        const written = await writeEntry(tx, draft, by, by === null, originalId);
        if (!written.ok) return written;
        await tx.journalEntry.update({ where: { id: originalId }, data: { status: 'reversed' } });
        return written;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return err(DomainError.conflict('accounting.entry_already_reversed', 'El asiento ya fue extornado'));
      }
      throw error;
    }
  }

  async entry(id: string): Promise<PostedEntry | null> {
    const row = await this.prisma.journalEntry.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNumber: 'asc' } } },
    });
    if (row === null) return null;
    return {
      id: row.id,
      cuo: row.cuo,
      status: row.status,
      journalCode: row.journalCode,
      reversalOfId: row.reversalOfId,
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      lines: row.lines.map((line) => ({
        accountCode: line.accountCode,
        debitCents: Number(line.debitCents),
        creditCents: Number(line.creditCents),
        currency: line.currency,
        foreignAmountCents: line.foreignAmountCents === null ? null : Number(line.foreignAmountCents),
        exchangeRate: line.exchangeRate?.toFixed(6) ?? null,
        party:
          line.thirdPartyDocNumber === null
            ? null
            : {
                docType: line.thirdPartyDocType ?? '0',
                docNumber: line.thirdPartyDocNumber,
                name: line.thirdPartyName ?? '',
              },
        document:
          line.documentNumber === null
            ? null
            : {
                typeCode: line.documentTypeCode ?? '00',
                series: line.documentSeries ?? '',
                number: line.documentNumber,
                date: isoDate(line.documentDate ?? row.entryDate),
              },
        costCenterId: line.costCenterId,
        description: line.description,
      })),
    };
  }
}

/**
 * Crea el ejercicio y sus periodos si faltan, bloquea el periodo (debe estar abierto), toma el
 * siguiente número del diario en el periodo (sin huecos: el bloqueo serializa) y contabiliza.
 */
export async function writeEntry(
  tx: Tx,
  draft: EntryDraft,
  by: string | null,
  automatic: boolean,
  reversalOfId: string | null,
  createdBy: string | null = by,
): Promise<Result<{ id: string; cuo: string }, DomainError>> {
  const { year, month: dateMonth } = periodOf(draft.date);
  const month = draft.periodMonth ?? dateMonth;
  await tx.$executeRaw`INSERT INTO fiscal_years (year) VALUES (${year}) ON CONFLICT (year) DO NOTHING`;
  await tx.$executeRaw`
    INSERT INTO accounting_periods (id, fiscal_year, month)
    SELECT gen_random_uuid(), ${year}, m FROM generate_series(0, 13) AS m
    ON CONFLICT (fiscal_year, month) DO NOTHING`;
  const [period] = await tx.$queryRaw<{ id: string; status: string }[]>`
    SELECT id, status::text AS status FROM accounting_periods
     WHERE fiscal_year = ${year} AND month = ${month} FOR UPDATE`;
  if (period!.status !== 'open') {
    return err(
      DomainError.businessRule(
        'accounting.period_closed',
        `El periodo ${periodLabel(year, month)} está cerrado: no admite asientos`,
        { period: periodLabel(year, month) },
      ),
    );
  }
  const [{ next }] = (await tx.$queryRaw<{ next: number }[]>`
    SELECT (COALESCE(MAX(entry_number), 0) + 1)::int AS next FROM journal_entries
     WHERE period_id = ${period!.id}::uuid AND journal_code = ${draft.journalCode}`) as [{ next: number }];
  const cuo = cuoOf(draft.journalCode, next);
  const created = await tx.journalEntry.create({
    data: {
      periodId: period!.id,
      journalCode: draft.journalCode,
      entryNumber: next,
      cuo,
      entryDate: dateOf(draft.date),
      description: draft.description,
      isAutomatic: automatic,
      sourceType: draft.sourceType,
      sourceId: draft.sourceId,
      postingRuleId: draft.postingRuleId,
      reversalOfId,
      createdByUserId: createdBy,
    },
    select: { id: true },
  });
  await tx.journalEntryLine.createMany({
    data: draft.lines.map((line, index) => ({
      entryId: created.id,
      lineNumber: index + 1,
      accountCode: line.accountCode,
      debitCents: BigInt(line.debitCents),
      creditCents: BigInt(line.creditCents),
      currency: line.currency,
      foreignAmountCents: line.foreignAmountCents === null ? null : BigInt(line.foreignAmountCents),
      exchangeRate: line.exchangeRate,
      thirdPartyDocType: line.party?.docType ?? null,
      thirdPartyDocNumber: line.party?.docNumber ?? null,
      thirdPartyName: line.party?.name ?? null,
      documentTypeCode: line.document?.typeCode ?? null,
      documentSeries: line.document?.series ?? null,
      documentNumber: line.document?.number ?? null,
      documentDate: line.document === null ? null : dateOf(line.document.date),
      costCenterId: line.costCenterId,
      description: line.description,
    })),
  });
  await tx.journalEntry.update({
    where: { id: created.id },
    data: { status: 'posted', postedByUserId: by, postedAt: new Date() },
  });
  return ok({ id: created.id, cuo });
}

// ─── Pendientes de contabilizar ────────────────────────────────────────────

@Injectable()
export class PrismaPostingIssues implements PostingIssues {
  constructor(private readonly prisma: PrismaService) {}

  async record(issue: PostingIssue, at: Date): Promise<void> {
    const data = {
      sourceDate: dateOf(issue.sourceDate),
      reference: issue.reference.slice(0, 250),
      code: issue.code.slice(0, 80),
      message: issue.message.slice(0, 500),
      lastSeenAt: at,
    };
    await this.prisma.postingIssue.upsert({
      where: { sourceType_sourceId: { sourceType: issue.sourceType, sourceId: issue.sourceId } },
      create: { ...data, sourceType: issue.sourceType, sourceId: issue.sourceId, firstSeenAt: at },
      update: data,
    });
  }

  async clear(sourceType: string, sourceId: string): Promise<void> {
    await this.prisma.postingIssue.deleteMany({ where: { sourceType, sourceId } });
  }

  count(from: IsoDate, to: IsoDate): Promise<number> {
    return this.prisma.postingIssue.count({ where: { sourceDate: { gte: dateOf(from), lte: dateOf(to) } } });
  }

  async prune(before: Date): Promise<number> {
    return (await this.prisma.postingIssue.deleteMany({ where: { lastSeenAt: { lt: before } } })).count;
  }
}

// ─── Periodos ──────────────────────────────────────────────────────────────

@Injectable()
export class PrismaAccountingPeriods implements AccountingPeriods {
  constructor(private readonly prisma: PrismaService) {}

  async period(year: number, month: number): Promise<PeriodState | null> {
    const row = await this.prisma.accountingPeriod.findUnique({
      where: { fiscalYear_month: { fiscalYear: year, month } },
    });
    return row === null ? null : { id: row.id, year: row.fiscalYear, month: row.month, status: row.status };
  }

  close(
    period: PeriodState,
    notes: string | null,
    actor: Actor,
    checklist: readonly ChecklistItem[],
  ): Promise<'closed' | 'changed'> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.accountingPeriod.updateMany({
        where: { id: period.id, status: 'open' },
        data: { status: 'closed', closedAt: actor.at, closedByUserId: actor.userId },
      });
      if (count === 0) return 'changed';
      // La lista con la que se cerró (un cierre anterior, ya reabierto, se reemplaza).
      await tx.closingChecklistItem.deleteMany({ where: { periodId: period.id } });
      await tx.closingChecklistItem.createMany({
        data: checklist.map((item) => ({
          periodId: period.id,
          item: item.code,
          blocking: item.blocking,
          status:
            item.status === 'ok' ? 'done' : item.status === 'failed' ? 'acknowledged' : 'not_applicable',
          completedByUserId: actor.userId,
          completedAt: actor.at,
          notes: item.status === 'failed' && notes !== null ? `${item.detail} — ${notes}` : item.detail,
        })),
      });
      await audit(tx, actor, 'accounting.period_closed', 'accounting_period', period.id, null, {
        period: periodLabel(period.year, period.month),
        notes,
        checklist: checklist.map(({ code, status }) => ({ code, status })),
      });
      return 'closed';
    });
  }

  reopen(period: PeriodState, reason: string, actor: Actor): Promise<'reopened' | 'changed'> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.accountingPeriod.findUniqueOrThrow({ where: { id: period.id } });
      const { count } = await tx.accountingPeriod.updateMany({
        where: { id: period.id, status: 'closed' },
        data: { status: 'open', closedAt: null, closedByUserId: null, reopenedAt: actor.at },
      });
      if (count === 0) return 'changed';
      await audit(
        tx,
        actor,
        'accounting.period_reopened',
        'accounting_period',
        period.id,
        { closedAt: before.closedAt, closedByUserId: before.closedByUserId },
        { period: periodLabel(period.year, period.month), reason },
      );
      return 'reopened';
    });
  }
}

// ─── Lecturas ──────────────────────────────────────────────────────────────

const label = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;

@Injectable()
export class PrismaAccountingQueries implements AccountingQueries {
  constructor(private readonly prisma: PrismaService) {}

  async accounts(
    q: string | null,
    postable: boolean | null,
    page: number,
    pageSize: number,
  ): Promise<Page<AccountRow>> {
    const where: Prisma.AccountWhereInput = {
      ...(postable === null ? {} : { isPostable: postable }),
      ...(q === null
        ? {}
        : { OR: [{ code: { startsWith: q } }, { name: { contains: q, mode: 'insensitive' } }] }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.account.findMany({
        where,
        orderBy: { code: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { _count: { select: { entryLines: true } } },
      }),
      this.prisma.account.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({ ...accountRecord(row), hasEntries: row._count.entryLines > 0 })),
      total,
    };
  }

  async entries(filters: EntryFilters): Promise<Page<EntryRow>> {
    const where: Prisma.JournalEntryWhereInput = {
      ...(filters.year === null && filters.month === null
        ? {}
        : {
            period: {
              ...(filters.year === null ? {} : { fiscalYear: filters.year }),
              ...(filters.month === null ? {} : { month: filters.month }),
            },
          }),
      ...(filters.journalCode === null ? {} : { journalCode: filters.journalCode }),
      ...(filters.sourceType === null ? {} : { sourceType: filters.sourceType }),
      ...(filters.sourceId === null ? {} : { sourceId: filters.sourceId }),
      ...(filters.accountCode === null ? {} : { lines: { some: { accountCode: filters.accountCode } } }),
      ...(filters.q === null
        ? {}
        : {
            OR: [
              { cuo: { startsWith: filters.q.toUpperCase() } },
              { description: { contains: filters.q, mode: 'insensitive' } },
            ],
          }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.journalEntry.findMany({
        where,
        orderBy: [{ entryDate: 'desc' }, { journalCode: 'asc' }, { entryNumber: 'desc' }],
        skip: (filters.page - 1) * filters.pageSize,
        take: filters.pageSize,
        include: { period: true, reversedBy: { select: { id: true } } },
      }),
      this.prisma.journalEntry.count({ where }),
    ]);
    return { items: rows.map((row) => this.rowOf(row)), total };
  }

  private rowOf(
    row: Prisma.JournalEntryGetPayload<{ include: { period: true; reversedBy: { select: { id: true } } } }>,
  ): EntryRow {
    return {
      id: row.id,
      period: label(row.period.fiscalYear, row.period.month),
      journalCode: row.journalCode,
      entryNumber: row.entryNumber,
      cuo: row.cuo,
      date: isoDate(row.entryDate),
      description: row.description,
      status: row.status,
      isAutomatic: row.isAutomatic,
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      reversalOfId: row.reversalOfId,
      reversedById: row.reversedBy?.id ?? null,
      totalCents: Number(row.totalDebitCents),
    };
  }

  async entry(id: string): Promise<EntryDetail | null> {
    const row = await this.prisma.journalEntry.findUnique({
      where: { id },
      include: {
        period: true,
        reversedBy: { select: { id: true } },
        postingRule: { select: { id: true, code: true, name: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: { account: { select: { name: true } }, costCenter: { select: { code: true } } },
        },
      },
    });
    if (row === null) return null;
    const postedBy =
      row.postedByUserId === null
        ? null
        : ((
            await this.prisma.user.findUnique({
              where: { id: row.postedByUserId },
              select: { fullName: true },
            })
          )?.fullName ?? null);
    return {
      ...this.rowOf(row),
      rule: row.postingRule,
      postedBy,
      postedAt: row.postedAt?.toISOString() ?? null,
      lines: row.lines.map((line) => ({
        lineNumber: line.lineNumber,
        accountCode: line.accountCode,
        accountName: line.account.name,
        debitCents: Number(line.debitCents),
        creditCents: Number(line.creditCents),
        currency: line.currency,
        foreignAmountCents: line.foreignAmountCents === null ? null : Number(line.foreignAmountCents),
        exchangeRate: line.exchangeRate?.toFixed(6) ?? null,
        thirdParty:
          line.thirdPartyDocNumber === null
            ? null
            : {
                docType: line.thirdPartyDocType ?? '0',
                docNumber: line.thirdPartyDocNumber,
                name: line.thirdPartyName ?? '',
              },
        document:
          line.documentNumber === null
            ? null
            : {
                typeCode: line.documentTypeCode ?? '00',
                series: line.documentSeries ?? '',
                number: line.documentNumber,
                date: isoDateOrNull(line.documentDate),
              },
        costCenter: line.costCenter?.code ?? null,
      })),
    };
  }

  async issues(from: IsoDate | null, to: IsoDate | null): Promise<IssueRow[]> {
    const rows = await this.prisma.postingIssue.findMany({
      where: from === null || to === null ? {} : { sourceDate: { gte: dateOf(from), lte: dateOf(to) } },
      orderBy: [{ sourceDate: 'asc' }, { sourceType: 'asc' }, { sourceId: 'asc' }],
      take: 500,
    });
    return rows.map((row) => ({
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      sourceDate: isoDate(row.sourceDate),
      reference: row.reference,
      code: row.code,
      message: row.message,
      firstSeenAt: row.firstSeenAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
    }));
  }

  async periods(year: number): Promise<PeriodRow[]> {
    const rows = await this.prisma.accountingPeriod.findMany({
      where: { fiscalYear: year },
      orderBy: { month: 'asc' },
      include: { _count: { select: { journalEntries: true } } },
    });
    const closers = [...new Set(rows.map((r) => r.closedByUserId).filter((id): id is string => id !== null))];
    const users =
      closers.length === 0
        ? []
        : await this.prisma.user.findMany({
            where: { id: { in: closers } },
            select: { id: true, fullName: true },
          });
    return rows.map((row) => ({
      year: row.fiscalYear,
      month: row.month,
      status: row.status,
      closedAt: row.closedAt?.toISOString() ?? null,
      closedBy: users.find((u) => u.id === row.closedByUserId)?.fullName ?? null,
      reopenedAt: row.reopenedAt?.toISOString() ?? null,
      entries: row._count.journalEntries,
    }));
  }

  async trialBalance(year: number, month: number): Promise<TrialBalanceRow[]> {
    const rows = await this.prisma.$queryRaw<
      { code: string; name: string; nature: string; opening: bigint; debit: bigint; credit: bigint }[]
    >`
      SELECT l.account_code AS code, a.name, a.nature::text AS nature,
             COALESCE(SUM(l.debit_cents - l.credit_cents) FILTER (WHERE p.month < ${month}), 0)::bigint AS opening,
             COALESCE(SUM(l.debit_cents) FILTER (WHERE p.month = ${month}), 0)::bigint AS debit,
             COALESCE(SUM(l.credit_cents) FILTER (WHERE p.month = ${month}), 0)::bigint AS credit
        FROM journal_entry_lines l
        JOIN journal_entries e ON e.id = l.entry_id AND e.status IN ('posted', 'reversed')
        JOIN accounting_periods p ON p.id = e.period_id AND p.fiscal_year = ${year} AND p.month <= ${month}
        JOIN accounts a ON a.code = l.account_code
       GROUP BY l.account_code, a.name, a.nature
       ORDER BY l.account_code`;
    return rows.map((row) => {
      const opening = Number(row.opening);
      const debit = Number(row.debit);
      const credit = Number(row.credit);
      return {
        accountCode: row.code,
        accountName: row.name,
        nature: row.nature,
        openingCents: opening,
        debitCents: debit,
        creditCents: credit,
        closingCents: opening + debit - credit,
      };
    });
  }

  async journal(year: number, month: number): Promise<JournalExportRow[]> {
    const rows = await this.prisma.$queryRaw<
      {
        journal_code: string;
        entry_number: number;
        cuo: string;
        entry_date: Date;
        description: string;
        line_number: number;
        account_code: string;
        account_name: string;
        debit_cents: bigint;
        credit_cents: bigint;
        currency: string;
        foreign_amount_cents: bigint | null;
        exchange_rate: string | null;
        third_party_doc_type: string | null;
        third_party_doc_number: string | null;
        third_party_name: string | null;
        document_type_code: string | null;
        document_series: string | null;
        document_number: string | null;
        document_date: Date | null;
        cost_center: string | null;
        source_type: string | null;
        status: string;
      }[]
    >`
      SELECT e.journal_code, e.entry_number, e.cuo, e.entry_date, e.description, l.line_number::int AS line_number,
             l.account_code, a.name AS account_name, l.debit_cents, l.credit_cents, l.currency,
             l.foreign_amount_cents, l.exchange_rate::text AS exchange_rate, l.third_party_doc_type,
             l.third_party_doc_number, l.third_party_name, l.document_type_code, l.document_series,
             l.document_number, l.document_date, cc.code AS cost_center, e.source_type, e.status::text AS status
        FROM journal_entries e
        JOIN accounting_periods p ON p.id = e.period_id AND p.fiscal_year = ${year} AND p.month = ${month}
        JOIN journal_entry_lines l ON l.entry_id = e.id
        JOIN accounts a ON a.code = l.account_code
        LEFT JOIN cost_centers cc ON cc.id = l.cost_center_id
       WHERE e.status IN ('posted', 'reversed')
       ORDER BY e.journal_code, e.entry_number, l.line_number`;
    return rows.map((row) => ({
      period: label(year, month),
      journalCode: row.journal_code,
      entryNumber: row.entry_number,
      cuo: row.cuo,
      date: isoDate(row.entry_date),
      description: row.description,
      lineNumber: row.line_number,
      accountCode: row.account_code,
      accountName: row.account_name,
      debitCents: Number(row.debit_cents),
      creditCents: Number(row.credit_cents),
      currency: row.currency,
      foreignAmountCents: row.foreign_amount_cents === null ? null : Number(row.foreign_amount_cents),
      exchangeRate: row.exchange_rate,
      thirdPartyDocType: row.third_party_doc_type,
      thirdPartyDocNumber: row.third_party_doc_number,
      thirdPartyName: row.third_party_name,
      documentTypeCode: row.document_type_code,
      documentSeries: row.document_series,
      documentNumber: row.document_number,
      documentDate: isoDateOrNull(row.document_date),
      costCenter: row.cost_center,
      sourceType: row.source_type,
      status: row.status,
    }));
  }
}
