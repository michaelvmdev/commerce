import { Inject, Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { type Clock, DomainError, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { CLOCK } from '../../../../shared/application/tokens';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { dateOf, isoDate, isoDateOrNull } from '../../../payables/infrastructure/persistence/prisma-payables';
import { DepositSettlementCommand } from '../../../receivables/application/receivables-commands';
import { type Page } from '../../application/ports';
import {
  type BankStatements,
  type OutstandingItem,
  type ReconcileOutcome,
  type ReconciliationQueries,
  type SettlementDeposits,
  type StatementDetail,
  type StatementRow,
} from '../../application/reconciliation';
import {
  entityKey,
  type EntityMatchType,
  type LineState,
  type NewStatement,
  type PreviousStatement,
  type ReconcilableEntity,
  type ReconciliationMatch,
} from '../../domain/bank-statement';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGN: Record<EntityMatchType, number> = {
  supplier_payment: -1,
  detraction: -1,
  customs_declaration: -1,
  psp_settlement: 1,
};
const OUTSTANDING_LIMIT = 200;

type Tx = Prisma.TransactionClient;

class Abort extends Error {
  constructor(readonly outcome: ReconcileOutcome) {
    super(outcome);
  }
}

// ─── Documentos que pueden verse en el banco ─────────────────────────────────

type EntityFilter =
  | { readonly kind: 'ids'; readonly ids: Record<EntityMatchType, string[]> }
  | {
      readonly kind: 'open';
      readonly accountId: string;
      readonly currency: string;
      readonly from: IsoDate | null;
      readonly to: IsoDate;
    };

interface EntityRow {
  type: EntityMatchType;
  id: string;
  label: string;
  status: string;
  account_id: string | null;
  currency: string;
  amount_cents: bigint;
  fee_cents: bigint;
  date: Date | null;
  keys: string[];
  reconciled: boolean;
}

const reconciledSql = (type: EntityMatchType, id: Prisma.Sql) => Prisma.sql`
  EXISTS (SELECT 1 FROM bank_reconciliations r WHERE r.match_type = ${type} AND r.matched_entity_id = ${id})`;

const between = (column: Prisma.Sql, from: IsoDate | null, to: IsoDate) =>
  from === null
    ? Prisma.sql`${column} <= ${to}::date`
    : Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

const settlementDate = Prisma.sql`COALESCE((ps.deposited_at AT TIME ZONE 'America/Lima')::date, ps.settlement_date)`;

/**
 * Pagos hechos, liquidaciones de Culqi cruzadas y detracciones depositadas, con lo que hace falta para
 * cruzarlos con una línea: por ids, o los abiertos (sin conciliar) de la cuenta o su moneda en un rango.
 * Los pagos en efectivo no pasan por el banco: no aparecen entre los abiertos.
 */
function entitySql(filter: EntityFilter): Prisma.Sql {
  const open = filter.kind === 'open';
  const payments = open
    ? Prisma.sql`sp.company_bank_account_id = ${filter.accountId}::uuid AND sp.status = 'sent' AND sp.medium <> 'cash'
        AND ${between(Prisma.sql`sp.payment_date`, filter.from, filter.to)}
        AND NOT ${reconciledSql('supplier_payment', Prisma.sql`sp.id`)}`
    : Prisma.sql`sp.id = ANY(${filter.ids.supplier_payment}::uuid[])`;
  const settlements = open
    ? Prisma.sql`ps.currency = ${filter.currency} AND ps.status IN ('matched', 'deposited') AND ps.net_cents > 0
        AND ps.bank_statement_line_id IS NULL AND ${between(settlementDate, filter.from, filter.to)}
        AND NOT ${reconciledSql('psp_settlement', Prisma.sql`ps.id`)}`
    : Prisma.sql`ps.id = ANY(${filter.ids.psp_settlement}::uuid[])`;
  const detractions = open
    ? Prisma.sql`${filter.currency} = 'PEN' AND d.status = 'deposited'
        AND ${between(Prisma.sql`d.deposited_at`, filter.from, filter.to)}
        AND NOT ${reconciledSql('detraction', Prisma.sql`d.id`)}`
    : Prisma.sql`d.id = ANY(${filter.ids.detraction}::uuid[])`;
  const declarations = open
    ? Prisma.sql`cd.company_bank_account_id = ${filter.accountId}::uuid AND cd.status = 'paid'
        AND ${between(Prisma.sql`cd.paid_on`, filter.from, filter.to)}
        AND NOT ${reconciledSql('customs_declaration', Prisma.sql`cd.id`)}`
    : Prisma.sql`cd.id = ANY(${filter.ids.customs_declaration}::uuid[])`;
  return Prisma.sql`
    SELECT 'supplier_payment' AS type, sp.id::text AS id, sp.number || ' · ' || s.legal_name AS label,
           sp.status::text AS status, sp.company_bank_account_id::text AS account_id, sp.currency,
           sp.amount_cents, sp.bank_fee_cents AS fee_cents,
           CASE WHEN sp.status IN ('sent', 'confirmed') THEN sp.payment_date END AS date,
           array_remove(ARRAY[sp.operation_number::text], NULL) AS keys,
           ${reconciledSql('supplier_payment', Prisma.sql`sp.id`)} AS reconciled
      FROM supplier_payments sp JOIN suppliers s ON s.id = sp.supplier_id
     WHERE ${payments}
    UNION ALL
    SELECT 'psp_settlement', ps.id::text, 'Liquidación ' || ps.provider || ' ' || ps.external_id,
           ps.status::text, NULL, ps.currency::text, ps.net_cents, 0::bigint, ${settlementDate},
           array_remove(ARRAY[ps.external_id::text, ps.deposit_reference::text], NULL),
           ps.bank_statement_line_id IS NOT NULL OR ${reconciledSql('psp_settlement', Prisma.sql`ps.id`)}
      FROM psp_settlements ps
     WHERE ${settlements}
    UNION ALL
    SELECT 'detraction', d.id::text, 'Detracción ' || si.series || '-' || si.number || ' · ' || s.legal_name,
           d.status::text, NULL, 'PEN', d.amount_cents, 0::bigint, d.deposited_at,
           array_remove(ARRAY[d.certificate_number::text], NULL),
           ${reconciledSql('detraction', Prisma.sql`d.id`)}
      FROM detractions d
      JOIN supplier_invoices si ON si.id = d.supplier_invoice_id
      JOIN suppliers s ON s.id = si.supplier_id
     WHERE ${detractions}
    UNION ALL
    SELECT 'customs_declaration', cd.id::text, 'DAM ' || cd.number,
           cd.status, cd.company_bank_account_id::text, 'PEN', cd.total_cents, 0::bigint, cd.paid_on,
           array_remove(ARRAY[cd.operation_number::text, cd.number::text, replace(cd.number, '-', '')], NULL),
           ${reconciledSql('customs_declaration', Prisma.sql`cd.id`)}
      FROM customs_declarations cd
     WHERE ${declarations}`;
}

const entityOf = (row: EntityRow): ReconcilableEntity => ({
  type: row.type,
  id: row.id,
  label: row.label,
  status: row.status,
  accountId: row.account_id,
  currency: row.currency,
  amountCents: Number(row.amount_cents),
  feeCents: Number(row.fee_cents),
  date: isoDateOrNull(row.date),
  keys: row.keys,
  reconciled: row.reconciled,
});

function idsByType(
  refs: readonly { type: EntityMatchType; id: string }[],
): Record<EntityMatchType, string[]> {
  const ids: Record<EntityMatchType, string[]> = {
    supplier_payment: [],
    psp_settlement: [],
    detraction: [],
    customs_declaration: [],
  };
  for (const ref of refs) if (UUID.test(ref.id)) ids[ref.type].push(ref.id);
  return ids;
}

async function loadEntities(
  db: PrismaService,
  refs: readonly { type: EntityMatchType; id: string }[],
): Promise<Map<string, ReconcilableEntity>> {
  const ids = idsByType(refs);
  if (Object.values(ids).every((list) => list.length === 0)) return new Map();
  const rows = await db.$queryRaw<EntityRow[]>(entitySql({ kind: 'ids', ids }));
  return new Map(rows.map((row) => [entityKey(row.type, row.id), entityOf(row)]));
}

// ─── Escritura ──────────────────────────────────────────────────────────────

type LineRecord = Prisma.BankStatementLineGetPayload<{
  include: { statement: { include: { companyBankAccount: true } } };
}>;

const lineOf = (row: LineRecord): LineState => ({
  id: row.id,
  statementId: row.statementId,
  accountId: row.statement.companyBankAccountId,
  currency: row.statement.companyBankAccount.currency,
  date: isoDate(row.lineDate),
  description: row.description,
  reference: row.reference,
  amountCents: Number(row.amountCents),
  status: row.status,
});

async function bumpBatchOf(tx: Tx, paymentId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE payment_batches SET version = version + 1
     WHERE id = (SELECT batch_id FROM supplier_payments WHERE id = ${paymentId}::uuid)`;
}

async function lockLine(tx: Tx, lineId: string): Promise<string | undefined> {
  const rows = await tx.$queryRaw<{ status: string }[]>`
    SELECT status::text AS status FROM bank_statement_lines WHERE id = ${lineId}::uuid FOR UPDATE`;
  return rows[0]?.status;
}

@Injectable()
export class PrismaBankStatements implements BankStatements {
  constructor(private readonly prisma: PrismaService) {}

  async latest(accountId: string): Promise<PreviousStatement | null> {
    const row = await this.prisma.bankStatement.findFirst({
      where: { companyBankAccountId: accountId },
      orderBy: { periodTo: 'desc' },
    });
    return row === null
      ? null
      : { periodTo: isoDate(row.periodTo), closingBalanceCents: Number(row.closingBalanceCents) };
  }

  create(statement: NewStatement): Promise<'created' | 'overlap'> {
    return this.prisma.$transaction(async (tx) => {
      // Bloquea la cuenta: dos importaciones a la vez no pueden pasar la comprobación del periodo.
      await tx.$queryRaw`SELECT id FROM company_bank_accounts WHERE id = ${statement.accountId}::uuid FOR UPDATE`;
      const overlapping = await tx.bankStatement.count({
        where: { companyBankAccountId: statement.accountId, periodTo: { gte: dateOf(statement.periodFrom) } },
      });
      if (overlapping > 0) return 'overlap';
      await tx.bankStatement.create({
        data: {
          id: statement.id,
          companyBankAccountId: statement.accountId,
          periodFrom: dateOf(statement.periodFrom),
          periodTo: dateOf(statement.periodTo),
          openingBalanceCents: BigInt(statement.openingBalanceCents),
          closingBalanceCents: BigInt(statement.closingBalanceCents),
          importedByUserId: statement.importedBy,
          importedAt: statement.importedAt,
        },
      });
      await tx.bankStatementLine.createMany({
        data: statement.lines.map((line) => ({
          id: line.id,
          statementId: statement.id,
          lineDate: dateOf(line.date),
          description: line.description,
          reference: line.reference,
          amountCents: BigInt(line.amountCents),
          balanceCents: line.balanceCents === null ? null : BigInt(line.balanceCents),
          externalId: line.externalId,
        })),
      });
      return 'created' as const;
    });
  }

  async delete(statementId: string): Promise<'deleted' | 'not_found' | 'has_reconciliations'> {
    if (!UUID.test(statementId)) return 'not_found';
    return this.prisma.$transaction(async (tx) => {
      const statement = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM bank_statements WHERE id = ${statementId}::uuid FOR UPDATE`;
      if (statement.length === 0) return 'not_found';
      const reconciled = await tx.bankStatementLine.count({ where: { statementId, status: 'reconciled' } });
      if (reconciled > 0) return 'has_reconciliations';
      await tx.bankStatement.delete({ where: { id: statementId } });
      return 'deleted' as const;
    });
  }

  async line(lineId: string): Promise<LineState | null> {
    if (!UUID.test(lineId)) return null;
    const row = await this.prisma.bankStatementLine.findUnique({
      where: { id: lineId },
      include: { statement: { include: { companyBankAccount: true } } },
    });
    return row === null ? null : lineOf(row);
  }

  async lines(statementId: string): Promise<LineState[] | null> {
    if (!UUID.test(statementId)) return null;
    const statement = await this.prisma.bankStatement.findUnique({
      where: { id: statementId },
      include: { companyBankAccount: true, lines: { orderBy: [{ lineDate: 'asc' }, { id: 'asc' }] } },
    });
    if (statement === null) return null;
    return statement.lines.map((line) => lineOf({ ...line, statement }));
  }

  entities(refs: readonly { type: EntityMatchType; id: string }[]): Promise<Map<string, ReconcilableEntity>> {
    return loadEntities(this.prisma, refs);
  }

  async entitiesAround(
    account: { accountId: string; currency: string },
    from: IsoDate,
    to: IsoDate,
  ): Promise<ReconcilableEntity[]> {
    const rows = await this.prisma.$queryRaw<EntityRow[]>(
      entitySql({ kind: 'open', accountId: account.accountId, currency: account.currency, from, to }),
    );
    return rows.map(entityOf);
  }

  async reconcile(
    line: LineState,
    matches: readonly ReconciliationMatch[],
    by: string,
    now: Date,
  ): Promise<ReconcileOutcome> {
    try {
      await this.prisma.$transaction(async (tx) => {
        if ((await lockLine(tx, line.id)) !== 'unreconciled') throw new Abort('line_changed');
        for (const match of matches) {
          if (match.entityId === null) continue;
          if ((await this.claim(tx, line, match.type as EntityMatchType, match.entityId)) !== 1) {
            throw new Abort('entity_taken');
          }
        }
        await tx.bankReconciliation.createMany({
          data: matches.map((match) => ({
            statementLineId: line.id,
            matchType: match.type,
            matchedEntityId: match.entityId,
            amountCents: BigInt(match.amountCents),
            note: match.note,
            reconciledByUserId: by,
            reconciledAt: now,
          })),
        });
        await tx.bankStatementLine.update({ where: { id: line.id }, data: { status: 'reconciled' } });
      });
      return 'reconciled';
    } catch (error) {
      if (error instanceof Abort) return error.outcome;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        return 'entity_taken';
      throw error;
    }
  }

  /** Marca el documento como visto en el banco; 0 filas = ya no está como se validó. */
  private async claim(tx: Tx, line: LineState, type: EntityMatchType, id: string): Promise<number> {
    switch (type) {
      case 'supplier_payment': {
        const updated = await tx.$executeRaw`
          UPDATE supplier_payments SET status = 'confirmed', updated_at = now()
           WHERE id = ${id}::uuid AND status = 'sent' AND company_bank_account_id = ${line.accountId}::uuid`;
        if (updated === 1) await bumpBatchOf(tx, id);
        return updated;
      }
      case 'psp_settlement':
        return tx.$executeRaw`
          UPDATE psp_settlements
             SET bank_statement_line_id = ${line.id}::uuid, version = version + 1, updated_at = now()
           WHERE id = ${id}::uuid AND status = 'deposited' AND bank_statement_line_id IS NULL`;
      case 'detraction':
        return tx.detraction.count({ where: { id, status: 'deposited' } });
      case 'customs_declaration':
        return tx.customsDeclaration.count({
          where: { id, status: 'paid', companyBankAccountId: line.accountId },
        });
    }
  }

  undo(lineId: string): Promise<'undone' | 'not_reconciled'> {
    return this.prisma.$transaction(async (tx) => {
      if ((await lockLine(tx, lineId)) !== 'reconciled') return 'not_reconciled';
      const matches = await tx.bankReconciliation.findMany({
        where: { statementLineId: lineId, matchType: 'supplier_payment' },
        select: { matchedEntityId: true },
      });
      for (const { matchedEntityId } of matches) {
        await tx.$executeRaw`
          UPDATE supplier_payments SET status = 'sent', updated_at = now()
           WHERE id = ${matchedEntityId}::uuid AND status = 'confirmed'`;
        await bumpBatchOf(tx, matchedEntityId!);
      }
      await tx.$executeRaw`
        UPDATE psp_settlements SET bank_statement_line_id = NULL, version = version + 1, updated_at = now()
         WHERE bank_statement_line_id = ${lineId}::uuid`;
      await tx.bankReconciliation.deleteMany({ where: { statementLineId: lineId } });
      await tx.bankStatementLine.update({ where: { id: lineId }, data: { status: 'unreconciled' } });
      return 'undone' as const;
    });
  }
}

/**
 * Deposita en `receivables` una liquidación cruzada sin excepciones, con la fecha de la línea (al
 * mediodía de Lima, o ahora si es de hoy y aún no llega) y su referencia.
 */
@Injectable()
export class CommandBusSettlementDeposits implements SettlementDeposits {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commandBus: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async deposit(
    settlementId: string,
    date: IsoDate,
    reference: string | null,
  ): Promise<Result<void, DomainError>> {
    const { version } = await this.prisma.pspSettlement.findUniqueOrThrow({
      where: { id: settlementId },
      select: { version: true },
    });
    // Al mediodía de Lima del día de la línea; si es de hoy y aún no llega, ahora.
    const depositedAt = new Date(Math.min(Date.parse(`${date}T17:00:00Z`), this.clock.now().getTime()));
    const result: Result<unknown, DomainError> = await this.commandBus.execute(
      new DepositSettlementCommand(settlementId, version, depositedAt, reference),
    );
    return result.ok ? ok(undefined) : result;
  }
}

// ─── Lectura ────────────────────────────────────────────────────────────────

interface StatementSqlRow {
  id: string;
  bank_account_id: string;
  bank_name: string;
  account_number: string;
  currency: string;
  period_from: Date;
  period_to: Date;
  opening_balance_cents: bigint;
  closing_balance_cents: bigint;
  lines: number;
  reconciled_lines: number;
  pending_amount_cents: bigint;
  imported_at: Date;
  imported_by: string | null;
}

const statementSelect = (where: Prisma.Sql) => Prisma.sql`
  SELECT st.id::text, a.id::text AS bank_account_id, a.bank_name, a.account_number, a.currency::text,
         st.period_from, st.period_to, st.opening_balance_cents, st.closing_balance_cents,
         count(l.id)::int AS lines,
         (count(l.id) FILTER (WHERE l.status = 'reconciled'))::int AS reconciled_lines,
         coalesce(sum(l.amount_cents) FILTER (WHERE l.status = 'unreconciled'), 0)::bigint AS pending_amount_cents,
         st.imported_at, u.full_name AS imported_by
    FROM bank_statements st
    JOIN company_bank_accounts a ON a.id = st.company_bank_account_id
    LEFT JOIN bank_statement_lines l ON l.statement_id = st.id
    LEFT JOIN users u ON u.id = st.imported_by_user_id
   WHERE ${where}
   GROUP BY st.id, a.id, u.full_name`;

const rowOf = (row: StatementSqlRow): StatementRow => ({
  id: row.id,
  bankAccountId: row.bank_account_id,
  bankName: row.bank_name,
  accountNumber: row.account_number,
  currency: row.currency,
  periodFrom: isoDate(row.period_from),
  periodTo: isoDate(row.period_to),
  openingBalanceCents: Number(row.opening_balance_cents),
  closingBalanceCents: Number(row.closing_balance_cents),
  lines: row.lines,
  reconciledLines: row.reconciled_lines,
  pendingLines: row.lines - row.reconciled_lines,
  pendingAmountCents: Number(row.pending_amount_cents),
  importedAt: row.imported_at,
  importedBy: row.imported_by,
});

@Injectable()
export class PrismaReconciliationQueries implements ReconciliationQueries {
  constructor(private readonly prisma: PrismaService) {}

  async statements(
    filter: { bankAccountId: string | null },
    page: number,
    pageSize: number,
  ): Promise<Page<StatementRow>> {
    const where =
      filter.bankAccountId === null
        ? Prisma.sql`TRUE`
        : Prisma.sql`st.company_bank_account_id = ${filter.bankAccountId}::uuid`;
    const [rows, total] = await Promise.all([
      this.prisma.$queryRaw<StatementSqlRow[]>`
        ${statementSelect(where)}
         ORDER BY st.period_to DESC, a.bank_name
         LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM bank_statements st WHERE ${where}`,
    ]);
    return { items: rows.map(rowOf), total: total[0]!.n };
  }

  async statement(id: string): Promise<StatementDetail | null> {
    if (!UUID.test(id)) return null;
    const [row] = await this.prisma.$queryRaw<StatementSqlRow[]>(
      statementSelect(Prisma.sql`st.id = ${id}::uuid`),
    );
    if (row === undefined) return null;
    const lines = await this.prisma.bankStatementLine.findMany({
      where: { statementId: id },
      include: { reconciliations: { orderBy: { id: 'asc' } } },
      orderBy: [{ lineDate: 'asc' }, { id: 'asc' }],
    });
    const parts = lines.flatMap((line) => line.reconciliations);
    const [entities, users, outstanding] = await Promise.all([
      loadEntities(
        this.prisma,
        parts
          .filter((part) => part.matchedEntityId !== null)
          .map((part) => ({ type: part.matchType as EntityMatchType, id: part.matchedEntityId! })),
      ),
      this.userNames(parts.map((part) => part.reconciledByUserId)),
      this.outstanding(row),
    ]);
    const statement = rowOf(row);
    return {
      ...statement,
      items: lines.map((line) => ({
        id: line.id,
        date: isoDate(line.lineDate),
        description: line.description,
        reference: line.reference,
        amountCents: Number(line.amountCents),
        balanceCents: line.balanceCents === null ? null : Number(line.balanceCents),
        externalId: line.externalId,
        status: line.status,
        matches: line.reconciliations.map((part) => ({
          type: part.matchType,
          entityId: part.matchedEntityId,
          label:
            part.matchedEntityId === null
              ? null
              : (entities.get(entityKey(part.matchType, part.matchedEntityId))?.label ?? null),
          amountCents: Number(part.amountCents),
          note: part.note,
          reconciledAt: part.reconciledAt,
          reconciledBy:
            part.reconciledByUserId === null ? null : (users.get(part.reconciledByUserId) ?? null),
        })),
      })),
      outstanding,
      outstandingCents: outstanding.reduce((sum, item) => sum + item.amountCents, 0),
    };
  }

  /** Lo registrado hasta el fin del periodo que todavía no se ve en ningún extracto (partidas en tránsito). */
  private async outstanding(row: StatementSqlRow): Promise<OutstandingItem[]> {
    const rows = await this.prisma.$queryRaw<EntityRow[]>`
      SELECT * FROM (${entitySql({
        kind: 'open',
        accountId: row.bank_account_id,
        currency: row.currency,
        from: null,
        to: isoDate(row.period_to),
      })}) e
      ORDER BY e.date, e.label
      LIMIT ${OUTSTANDING_LIMIT}`;
    return rows.map((entity) => ({
      type: entity.type,
      id: entity.id,
      label: entity.label,
      date: isoDateOrNull(entity.date),
      amountCents: SIGN[entity.type] * Number(entity.amount_cents),
    }));
  }

  private async userNames(ids: readonly (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => id !== null))];
    if (unique.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, fullName: true },
    });
    return new Map(users.map((user) => [user.id, user.fullName]));
  }
}
