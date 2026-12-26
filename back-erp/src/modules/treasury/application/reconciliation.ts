import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  autoMatch,
  type Candidate,
  entityKey,
  type EntityMatchType,
  type LineState,
  type MatchInput,
  ENTITY_MATCH_TYPES,
  type NewStatement,
  planReconciliation,
  type PreviousStatement,
  rankCandidates,
  type ReconcilableEntity,
  type ReconciliationMatch,
  type StatementInput,
  buildStatement,
} from '../domain/bank-statement';
import { COMPANY_BANK_ACCOUNTS, type CompanyBankAccounts, type Page } from './ports';

export const BANK_STATEMENTS = Symbol('BANK_STATEMENTS');
export const SETTLEMENT_DEPOSITS = Symbol('SETTLEMENT_DEPOSITS');
export const RECONCILIATION_QUERIES = Symbol('RECONCILIATION_QUERIES');

/** Días alrededor de la línea en que se buscan documentos para sugerir. */
export const CANDIDATE_WINDOW_DAYS = 30;

/**
 * `line_changed`: otra persona concilió o deshizo la línea mientras tanto; `entity_taken`: el
 * documento ya quedó en otra línea o cambió de estado (por ejemplo, el pago se anuló).
 */
export type ReconcileOutcome = 'reconciled' | 'line_changed' | 'entity_taken';

export interface BankStatements {
  /** El último extracto importado de la cuenta (el de periodo más reciente). */
  latest(accountId: string): Promise<PreviousStatement | null>;
  /** Bloquea la cuenta y vuelve a comprobar que el periodo empieza después del último extracto. */
  create(statement: NewStatement): Promise<'created' | 'overlap'>;
  /** Solo si ninguna línea está conciliada. */
  delete(statementId: string): Promise<'deleted' | 'not_found' | 'has_reconciliations'>;
  line(lineId: string): Promise<LineState | null>;
  lines(statementId: string): Promise<LineState[] | null>;
  entities(refs: readonly { type: EntityMatchType; id: string }[]): Promise<Map<string, ReconcilableEntity>>;
  /** Documentos sin conciliar de la cuenta (pagos) o de su moneda, con fecha en el rango. */
  entitiesAround(
    account: { accountId: string; currency: string },
    from: IsoDate,
    to: IsoDate,
  ): Promise<ReconcilableEntity[]>;
  /**
   * En una transacción: bloquea la línea (debe seguir sin conciliar), guarda las partidas, confirma
   * los pagos (`sent` → `confirmed`, sube la versión de su lote), enlaza las liquidaciones
   * depositadas y marca la línea conciliada.
   */
  reconcile(
    line: LineState,
    matches: readonly ReconciliationMatch[],
    by: string,
    now: Date,
  ): Promise<ReconcileOutcome>;
  /** Deshace: borra las partidas, devuelve los pagos a `sent` y desenlaza las liquidaciones. */
  undo(lineId: string): Promise<'undone' | 'not_reconciled'>;
}

/** Registra en `receivables` el depósito de una liquidación cruzada sin excepciones (`matched`). */
export interface SettlementDeposits {
  deposit(settlementId: string, date: IsoDate, reference: string | null): Promise<Result<void, DomainError>>;
}

export interface StatementRow {
  readonly id: string;
  readonly bankAccountId: string;
  readonly bankName: string;
  readonly accountNumber: string;
  readonly currency: string;
  readonly periodFrom: IsoDate;
  readonly periodTo: IsoDate;
  readonly openingBalanceCents: number;
  readonly closingBalanceCents: number;
  readonly lines: number;
  readonly reconciledLines: number;
  readonly pendingLines: number;
  /** Suma con signo de las líneas sin conciliar. */
  readonly pendingAmountCents: number;
  readonly importedAt: Date;
  readonly importedBy: string | null;
}

export interface StatementLineView {
  readonly id: string;
  readonly date: IsoDate;
  readonly description: string;
  readonly reference: string | null;
  readonly amountCents: number;
  readonly balanceCents: number | null;
  readonly externalId: string | null;
  readonly status: string;
  readonly matches: {
    readonly type: string;
    readonly entityId: string | null;
    readonly label: string | null;
    readonly amountCents: number;
    readonly note: string | null;
    readonly reconciledAt: Date;
    readonly reconciledBy: string | null;
  }[];
}

/** Documentos registrados hasta el fin del periodo que aún no aparecen en ningún extracto (partidas en tránsito). */
export interface OutstandingItem {
  readonly type: EntityMatchType;
  readonly id: string;
  readonly label: string;
  readonly date: IsoDate | null;
  /** Con signo, como se verá en el banco. */
  readonly amountCents: number;
}

export interface StatementDetail extends StatementRow {
  readonly items: StatementLineView[];
  readonly outstanding: OutstandingItem[];
  readonly outstandingCents: number;
}

export interface ReconciliationQueries {
  statements(
    filter: { bankAccountId: string | null },
    page: number,
    pageSize: number,
  ): Promise<Page<StatementRow>>;
  statement(id: string): Promise<StatementDetail | null>;
}

const statementNotFound = () =>
  err(DomainError.notFound('treasury.statement_not_found', 'El extracto no existe'));
const lineNotFound = () =>
  err(DomainError.notFound('treasury.statement_line_not_found', 'La línea no existe'));

function outcomeError(outcome: Exclude<ReconcileOutcome, 'reconciled'>) {
  return outcome === 'line_changed'
    ? err(
        DomainError.conflict('treasury.line_already_reconciled', 'La línea cambió mientras tanto; recárgala'),
      )
    : err(
        DomainError.conflict(
          'treasury.entity_already_reconciled',
          'Uno de los documentos ya está en otra línea o cambió; recarga las sugerencias',
        ),
      );
}

/**
 * Concilia una línea con partidas ya validadas. Las liquidaciones cruzadas aún sin depósito se
 * depositan antes en `receivables` (fecha y referencia de la línea): así el extracto cierra la
 * conciliación de 3 vías de Culqi (doc 15 §8.3).
 */
async function apply(
  statements: BankStatements,
  deposits: SettlementDeposits,
  line: LineState,
  matches: readonly ReconciliationMatch[],
  entities: ReadonlyMap<string, ReconcilableEntity>,
  by: string,
  now: Date,
): Promise<Result<void, DomainError>> {
  for (const match of matches) {
    if (match.type !== 'psp_settlement' || match.entityId === null) continue;
    const settlement = entities.get(entityKey(match.type, match.entityId));
    if (settlement?.status !== 'matched') continue;
    const deposited = await deposits.deposit(match.entityId, line.date, line.reference);
    if (!deposited.ok) return deposited;
  }
  const outcome = await statements.reconcile(line, matches, by, now);
  return outcome === 'reconciled' ? ok(undefined) : outcomeError(outcome);
}

const refsOf = (lines: readonly { type: string; entityId: string | null }[]) =>
  lines
    .filter(
      (match) => match.entityId !== null && (ENTITY_MATCH_TYPES as readonly string[]).includes(match.type),
    )
    .map((match) => ({ type: match.type as EntityMatchType, id: match.entityId! }));

const addDays = (date: IsoDate, days: number): IsoDate =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function runAutoMatch(
  statements: BankStatements,
  deposits: SettlementDeposits,
  lines: readonly LineState[],
  by: string,
  now: Date,
): Promise<number> {
  const pending = lines.filter((line) => line.status === 'unreconciled');
  if (pending.length === 0) return 0;
  const first = pending.reduce((min, line) => (line.date < min ? line.date : min), pending[0]!.date);
  const last = pending.reduce((max, line) => (line.date > max ? line.date : max), pending[0]!.date);
  const { accountId, currency } = pending[0]!;
  const entities = await statements.entitiesAround(
    { accountId, currency },
    addDays(first, -CANDIDATE_WINDOW_DAYS),
    addDays(last, CANDIDATE_WINDOW_DAYS),
  );
  const byKey = new Map(entities.map((entity) => [entityKey(entity.type, entity.id), entity]));
  const byId = new Map(pending.map((line) => [line.id, line]));
  let reconciled = 0;
  for (const proposal of autoMatch(pending, entities)) {
    const line = byId.get(proposal.lineId)!;
    const applied = await apply(statements, deposits, line, proposal.matches, byKey, by, now);
    if (applied.ok) reconciled += 1;
  }
  return reconciled;
}

// ─── Comandos ───────────────────────────────────────────────────────────────

export interface ImportResult {
  readonly id: string;
  readonly lines: number;
  readonly autoReconciled: number;
}

export class ImportBankStatementCommand {
  constructor(
    readonly bankAccountId: string,
    readonly input: StatementInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Importa el extracto y concilia solo lo que no deja dudas. */
@CommandHandler(ImportBankStatementCommand)
export class ImportBankStatementHandler implements ICommandHandler<
  ImportBankStatementCommand,
  Result<ImportResult, DomainError>
> {
  constructor(
    @Inject(BANK_STATEMENTS) private readonly statements: BankStatements,
    @Inject(COMPANY_BANK_ACCOUNTS) private readonly accounts: CompanyBankAccounts,
    @Inject(SETTLEMENT_DEPOSITS) private readonly deposits: SettlementDeposits,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: ImportBankStatementCommand): Promise<Result<ImportResult, DomainError>> {
    const account = await this.accounts.findById(command.bankAccountId);
    if (account === null) {
      return err(DomainError.notFound('treasury.bank_account_not_found', 'La cuenta bancaria no existe'));
    }
    const now = this.clock.now();
    const statement = buildStatement(command.input, {
      id: this.ids.next(),
      account,
      previous: await this.statements.latest(account.id),
      today: limaDate(now),
      importedBy: command.staff.userId,
      now,
      nextId: () => this.ids.next(),
    });
    if (!statement.ok) return statement;
    if ((await this.statements.create(statement.value)) === 'overlap') {
      return err(
        DomainError.conflict(
          'treasury.statement_overlap',
          'Otro extracto de la cuenta se importó mientras tanto',
        ),
      );
    }
    const lines = statement.value.lines.map((line): LineState => ({
      id: line.id,
      statementId: statement.value.id,
      accountId: account.id,
      currency: account.currency,
      date: line.date,
      description: line.description,
      reference: line.reference,
      amountCents: line.amountCents,
      status: 'unreconciled',
    }));
    const autoReconciled = await runAutoMatch(
      this.statements,
      this.deposits,
      lines,
      command.staff.userId,
      now,
    );
    return ok({ id: statement.value.id, lines: lines.length, autoReconciled });
  }
}

export class AutoMatchStatementCommand {
  constructor(
    readonly statementId: string,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Vuelve a intentar el cruce automático (por ejemplo, después de registrar pagos o liquidaciones). */
@CommandHandler(AutoMatchStatementCommand)
export class AutoMatchStatementHandler implements ICommandHandler<
  AutoMatchStatementCommand,
  Result<{ autoReconciled: number }, DomainError>
> {
  constructor(
    @Inject(BANK_STATEMENTS) private readonly statements: BankStatements,
    @Inject(SETTLEMENT_DEPOSITS) private readonly deposits: SettlementDeposits,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    command: AutoMatchStatementCommand,
  ): Promise<Result<{ autoReconciled: number }, DomainError>> {
    const lines = await this.statements.lines(command.statementId);
    if (lines === null) return statementNotFound();
    const now = this.clock.now();
    return ok({
      autoReconciled: await runAutoMatch(this.statements, this.deposits, lines, command.staff.userId, now),
    });
  }
}

export class ReconcileStatementLineCommand {
  constructor(
    readonly lineId: string,
    readonly matches: readonly MatchInput[],
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(ReconcileStatementLineCommand)
export class ReconcileStatementLineHandler implements ICommandHandler<
  ReconcileStatementLineCommand,
  Result<{ lineId: string; matches: number }, DomainError>
> {
  constructor(
    @Inject(BANK_STATEMENTS) private readonly statements: BankStatements,
    @Inject(SETTLEMENT_DEPOSITS) private readonly deposits: SettlementDeposits,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    command: ReconcileStatementLineCommand,
  ): Promise<Result<{ lineId: string; matches: number }, DomainError>> {
    const line = await this.statements.line(command.lineId);
    if (line === null) return lineNotFound();
    const entities = await this.statements.entities(refsOf(command.matches));
    const plan = planReconciliation(line, command.matches, entities);
    if (!plan.ok) return plan;
    const applied = await apply(
      this.statements,
      this.deposits,
      line,
      plan.value,
      entities,
      command.staff.userId,
      this.clock.now(),
    );
    if (!applied.ok) return applied;
    return ok({ lineId: line.id, matches: plan.value.length });
  }
}

export class UndoLineReconciliationCommand {
  constructor(readonly lineId: string) {}
}

/** Deshace la conciliación de una línea; el depósito ya registrado de una liquidación se mantiene. */
@CommandHandler(UndoLineReconciliationCommand)
export class UndoLineReconciliationHandler implements ICommandHandler<
  UndoLineReconciliationCommand,
  Result<{ lineId: string }, DomainError>
> {
  constructor(@Inject(BANK_STATEMENTS) private readonly statements: BankStatements) {}

  async execute(command: UndoLineReconciliationCommand): Promise<Result<{ lineId: string }, DomainError>> {
    const line = await this.statements.line(command.lineId);
    if (line === null) return lineNotFound();
    if ((await this.statements.undo(line.id)) === 'not_reconciled') {
      return err(DomainError.conflict('treasury.line_not_reconciled', 'La línea no está conciliada'));
    }
    return ok({ lineId: line.id });
  }
}

export class DeleteBankStatementCommand {
  constructor(readonly statementId: string) {}
}

/** Borra un extracto importado por error, mientras ninguna línea esté conciliada. */
@CommandHandler(DeleteBankStatementCommand)
export class DeleteBankStatementHandler implements ICommandHandler<
  DeleteBankStatementCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(@Inject(BANK_STATEMENTS) private readonly statements: BankStatements) {}

  async execute(command: DeleteBankStatementCommand): Promise<Result<{ id: string }, DomainError>> {
    const outcome = await this.statements.delete(command.statementId);
    if (outcome === 'not_found') return statementNotFound();
    if (outcome === 'has_reconciliations') {
      return err(
        DomainError.conflict(
          'treasury.statement_has_reconciliations',
          'El extracto tiene líneas conciliadas: deshazlas antes de borrarlo',
        ),
      );
    }
    return ok({ id: command.statementId });
  }
}

// ─── Consultas ──────────────────────────────────────────────────────────────

export class ListBankStatementsQuery {
  constructor(
    readonly bankAccountId: string | null,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(ListBankStatementsQuery)
export class ListBankStatementsHandler implements IQueryHandler<ListBankStatementsQuery, Page<StatementRow>> {
  constructor(@Inject(RECONCILIATION_QUERIES) private readonly queries: ReconciliationQueries) {}

  execute(query: ListBankStatementsQuery): Promise<Page<StatementRow>> {
    return this.queries.statements({ bankAccountId: query.bankAccountId }, query.page, query.pageSize);
  }
}

export class GetBankStatementQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetBankStatementQuery)
export class GetBankStatementHandler implements IQueryHandler<
  GetBankStatementQuery,
  Result<StatementDetail, DomainError>
> {
  constructor(@Inject(RECONCILIATION_QUERIES) private readonly queries: ReconciliationQueries) {}

  async execute(query: GetBankStatementQuery): Promise<Result<StatementDetail, DomainError>> {
    const statement = await this.queries.statement(query.id);
    return statement === null ? statementNotFound() : ok(statement);
  }
}

export interface CandidateView {
  readonly type: EntityMatchType;
  readonly id: string;
  readonly label: string;
  readonly status: string;
  readonly date: IsoDate | null;
  readonly amountCents: number;
  readonly feeCents: number;
  readonly exactAmount: boolean;
  readonly mentioned: boolean;
  readonly daysApart: number | null;
}

export class LineCandidatesQuery {
  constructor(readonly lineId: string) {}
}

/** Sugerencias para conciliar una línea a mano: documentos sin conciliar hasta 30 días antes o después. */
@QueryHandler(LineCandidatesQuery)
export class LineCandidatesHandler implements IQueryHandler<
  LineCandidatesQuery,
  Result<{ line: LineState; candidates: CandidateView[] }, DomainError>
> {
  constructor(@Inject(BANK_STATEMENTS) private readonly statements: BankStatements) {}

  async execute(
    query: LineCandidatesQuery,
  ): Promise<Result<{ line: LineState; candidates: CandidateView[] }, DomainError>> {
    const line = await this.statements.line(query.lineId);
    if (line === null) return lineNotFound();
    const entities = await this.statements.entitiesAround(
      line,
      addDays(line.date, -CANDIDATE_WINDOW_DAYS),
      addDays(line.date, CANDIDATE_WINDOW_DAYS),
    );
    const candidates = rankCandidates(line, entities).map(
      ({ entity, exactAmount, mentioned, daysApart }: Candidate): CandidateView => ({
        type: entity.type,
        id: entity.id,
        label: entity.label,
        status: entity.status,
        date: entity.date,
        amountCents: entity.amountCents,
        feeCents: entity.feeCents,
        exactAmount,
        mentioned,
        daysApart,
      }),
    );
    return ok({ line, candidates });
  }
}
