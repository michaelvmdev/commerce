import { Inject } from '@nestjs/common';
import {
  CommandBus,
  CommandHandler,
  type ICommandHandler,
  type IQueryHandler,
  QueryHandler,
} from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK } from '../../../shared/application/tokens';
import {
  type AccountChanges,
  type AccountRecord,
  changeAccount,
  checkClose,
  checkReopen,
  type DeterminationInput,
  type NewAccountInput,
  periodRange,
  planAccount,
  reversalOf,
  type RuleInput,
  validateDetermination,
  validateRule,
} from '../domain/ledger';
import { checkChecklist } from '../domain/closing-checklist';
import { type PostingFacts, postingFor } from '../domain/posting';
import { ClosingChecklistBuilder } from './closing';
import {
  ACCOUNTING_CONFIG,
  ACCOUNTING_PERIODS,
  ACCOUNTING_QUERIES,
  type AccountingConfig,
  type AccountingPeriods,
  type AccountingQueries,
  type AccountRow,
  type EntryDetail,
  type EntryFilters,
  type EntryRow,
  type IssueRow,
  JOURNAL_BOOK,
  type JournalBook,
  type JournalExportRow,
  type Page,
  type PeriodRow,
  POSTING_ISSUES,
  POSTING_SOURCES,
  type PostingIssues,
  type PostingSources,
  SOURCE_KINDS,
  type SourceCursor,
  type TrialBalanceRow,
  type WaitingDocuments,
} from './ports';

/** Documentos por lote y tope por tipo de documento en una corrida (Vercel Functions son cortas). */
export const GENERATION_BATCH = 200;
export const GENERATION_MAX_PER_KIND = 2_000;

export interface GenerationRun {
  readonly posted: number;
  readonly reversed: number;
  readonly failed: number;
}

// ─── Generación de asientos automáticos ───────────────────────────────────

/**
 * Contabiliza lo pendiente (doc 16 §5): extorna los asientos cuyo documento dejó de corresponder y
 * luego, por tipo de documento y en orden de fecha, aplica la regla vigente. Lo que falla queda en
 * `posting_issues` con el motivo (falta regla, cuenta, periodo cerrado…) y se reintenta en la
 * siguiente corrida; al contabilizarse se borra.
 */
export class GenerateJournalEntriesCommand {}

@CommandHandler(GenerateJournalEntriesCommand)
export class GenerateJournalEntriesHandler implements ICommandHandler<
  GenerateJournalEntriesCommand,
  GenerationRun
> {
  constructor(
    @Inject(ACCOUNTING_CONFIG) private readonly config: AccountingConfig,
    @Inject(POSTING_SOURCES) private readonly sources: PostingSources,
    @Inject(JOURNAL_BOOK) private readonly book: JournalBook,
    @Inject(POSTING_ISSUES) private readonly issues: PostingIssues,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<GenerationRun> {
    const [rules, determinations, accounts] = await Promise.all([
      this.config.rules(),
      this.config.determinations(),
      this.config.ledgerAccounts(),
    ]);
    const startedAt = this.clock.now();
    const today = limaDate(startedAt);
    let reversed = 0;
    for (const candidate of await this.sources.toReverse(GENERATION_MAX_PER_KIND)) {
      const entry = await this.book.entry(candidate.entryId);
      const draft = reversalOf(entry, today, candidate.reason);
      if (!draft.ok) continue;
      const result = await this.book.reverse(candidate.entryId, draft.value, null);
      if (result.ok) reversed += 1;
    }

    let posted = 0;
    let failed = 0;
    let complete = true;
    for (const kind of SOURCE_KINDS) {
      let cursor: SourceCursor | null = null;
      for (let seen = 0; ; seen += GENERATION_BATCH) {
        if (seen >= GENERATION_MAX_PER_KIND) {
          complete = false;
          break;
        }
        const batch = await this.sources.toPost(kind, cursor, GENERATION_BATCH);
        for (const facts of batch) {
          const outcome = await this.postOne(facts, rules, determinations, accounts);
          if (outcome === 'posted') posted += 1;
          if (outcome === 'failed') failed += 1;
        }
        const last = batch.at(-1);
        if (last === undefined || batch.length < GENERATION_BATCH) break;
        cursor = { date: last.date, id: last.sourceId };
      }
    }
    // Solo con todo revisado se sabe que un pendiente que no apareció ya no corresponde.
    if (complete) await this.issues.prune(startedAt);
    return { posted, reversed, failed };
  }

  private async postOne(
    facts: PostingFacts,
    rules: Parameters<typeof postingFor>[1],
    determinations: Parameters<typeof postingFor>[2],
    accounts: Parameters<typeof postingFor>[3],
  ): Promise<'posted' | 'failed' | 'duplicate'> {
    const draft = postingFor(facts, rules, determinations, accounts);
    const result = draft.ok ? await this.book.post(draft.value, null, true) : draft;
    if (result === 'duplicate') return 'duplicate';
    if (result.ok) {
      await this.issues.clear(facts.sourceType, facts.sourceId);
      return 'posted';
    }
    await this.issues.record(
      {
        sourceType: facts.sourceType,
        sourceId: facts.sourceId,
        sourceDate: facts.date,
        reference: facts.description,
        code: result.error.code,
        message: result.error.message,
      },
      this.clock.now(),
    );
    return 'failed';
  }
}

// ─── Pendientes, asientos y extornos ──────────────────────────────────────

export interface PendingView {
  readonly from: IsoDate | null;
  readonly to: IsoDate | null;
  readonly issues: IssueRow[];
  readonly waiting: WaitingDocuments[];
}

/** Lo que falta contabilizar: con error (y su motivo) y lo que espera un paso previo. */
export class ListPendingQuery {
  constructor(readonly period: { year: number; month: number } | null) {}
}

@QueryHandler(ListPendingQuery)
export class ListPendingHandler implements IQueryHandler<ListPendingQuery, PendingView> {
  constructor(
    @Inject(ACCOUNTING_QUERIES) private readonly queries: AccountingQueries,
    @Inject(POSTING_SOURCES) private readonly sources: PostingSources,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ period }: ListPendingQuery): Promise<PendingView> {
    const range = period === null ? null : periodRange(period.year, period.month);
    const [issues, waiting] = await Promise.all([
      this.queries.issues(range?.from ?? null, range?.to ?? null),
      this.sources.waiting(range?.from ?? '2000-01-01', range?.to ?? limaDate(this.clock.now())),
    ]);
    return { from: range?.from ?? null, to: range?.to ?? null, issues, waiting };
  }
}

export class ListEntriesQuery {
  constructor(readonly filters: EntryFilters) {}
}

@QueryHandler(ListEntriesQuery)
export class ListEntriesHandler implements IQueryHandler<ListEntriesQuery, Page<EntryRow>> {
  constructor(@Inject(ACCOUNTING_QUERIES) private readonly queries: AccountingQueries) {}

  execute({ filters }: ListEntriesQuery): Promise<Page<EntryRow>> {
    return this.queries.entries(filters);
  }
}

export class GetEntryQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetEntryQuery)
export class GetEntryHandler implements IQueryHandler<GetEntryQuery, Result<EntryDetail, DomainError>> {
  constructor(@Inject(ACCOUNTING_QUERIES) private readonly queries: AccountingQueries) {}

  async execute({ id }: GetEntryQuery): Promise<Result<EntryDetail, DomainError>> {
    const entry = await this.queries.entry(id);
    return entry === null
      ? err(DomainError.notFound('accounting.entry_not_found', 'El asiento no existe'))
      : ok(entry);
  }
}

/**
 * Extorno manual (doc 16 §4.2): con fecha de hoy. Si el asiento era automático, la siguiente corrida
 * vuelve a contabilizar el documento con la configuración vigente (así se corrige una regla).
 */
export class ReverseEntryCommand {
  constructor(
    readonly entryId: string,
    readonly reason: string,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(ReverseEntryCommand)
export class ReverseEntryHandler implements ICommandHandler<
  ReverseEntryCommand,
  Result<{ id: string; cuo: string }, DomainError>
> {
  constructor(
    @Inject(JOURNAL_BOOK) private readonly book: JournalBook,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    entryId,
    reason,
    staff,
  }: ReverseEntryCommand): Promise<Result<{ id: string; cuo: string }, DomainError>> {
    const draft = reversalOf(await this.book.entry(entryId), limaDate(this.clock.now()), reason);
    if (!draft.ok) return draft;
    return this.book.reverse(entryId, draft.value, staff.userId);
  }
}

// ─── Periodos ──────────────────────────────────────────────────────────────

export class ListPeriodsQuery {
  constructor(readonly year: number) {}
}

@QueryHandler(ListPeriodsQuery)
export class ListPeriodsHandler implements IQueryHandler<ListPeriodsQuery, PeriodRow[]> {
  constructor(@Inject(ACCOUNTING_QUERIES) private readonly queries: AccountingQueries) {}

  execute({ year }: ListPeriodsQuery): Promise<PeriodRow[]> {
    return this.queries.periods(year);
  }
}

/**
 * Cierre del mes (doc 16 §9.1): primero contabiliza lo pendiente; luego arma la lista de verificación
 * (`ClosingChecklistBuilder`): nada del mes con error ni esperando (SUNAT, aprobación, conciliación),
 * ningún asiento manual pendiente y los saldos en dólares revaluados; las advertencias se aceptan con
 * una explicación. Cerrado, no admite asientos.
 */
export class ClosePeriodCommand {
  constructor(
    readonly year: number,
    readonly month: number,
    readonly notes: string | null,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(ClosePeriodCommand)
export class ClosePeriodHandler implements ICommandHandler<
  ClosePeriodCommand,
  Result<{ period: string }, DomainError>
> {
  constructor(
    private readonly commandBus: CommandBus,
    @Inject(ACCOUNTING_PERIODS) private readonly periods: AccountingPeriods,
    private readonly checklist: ClosingChecklistBuilder,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    year,
    month,
    notes,
    staff,
  }: ClosePeriodCommand): Promise<Result<{ period: string }, DomainError>> {
    const period = await this.periods.period(year, month);
    const precheck = checkClose(period, limaDate(this.clock.now()), 0);
    if (!precheck.ok) return precheck;
    await this.commandBus.execute(new GenerateJournalEntriesCommand());
    const items = await this.checklist.build(year, month);
    const cleanNotes = notes?.trim().slice(0, 500) || null;
    const check = checkChecklist(items, cleanNotes);
    if (!check.ok) return check;
    const outcome = await this.periods.close(
      period!,
      cleanNotes,
      { userId: staff.userId, at: this.clock.now() },
      items,
    );
    if (outcome === 'changed') {
      return err(DomainError.conflict('accounting.period_closed', 'El periodo cambió mientras tanto'));
    }
    return ok({ period: `${year}-${String(month).padStart(2, '0')}` });
  }
}

/** Reabrir (doc 16 §12): solo con `erp:periods.reopen` (admin) y motivo, que queda en la auditoría. */
export class ReopenPeriodCommand {
  constructor(
    readonly year: number,
    readonly month: number,
    readonly reason: string,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(ReopenPeriodCommand)
export class ReopenPeriodHandler implements ICommandHandler<
  ReopenPeriodCommand,
  Result<{ period: string }, DomainError>
> {
  constructor(
    @Inject(ACCOUNTING_PERIODS) private readonly periods: AccountingPeriods,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    year,
    month,
    reason,
    staff,
  }: ReopenPeriodCommand): Promise<Result<{ period: string }, DomainError>> {
    const period = await this.periods.period(year, month);
    const checked = checkReopen(period, reason);
    if (!checked.ok) return checked;
    const outcome = await this.periods.reopen(period!, checked.value, {
      userId: staff.userId,
      at: this.clock.now(),
    });
    if (outcome === 'changed') {
      return err(DomainError.conflict('accounting.period_open', 'El periodo cambió mientras tanto'));
    }
    return ok({ period: `${year}-${String(month).padStart(2, '0')}` });
  }
}

// ─── Plan de cuentas, reglas y determinaciones ────────────────────────────

export class ListAccountsQuery {
  constructor(
    readonly q: string | null,
    readonly postable: boolean | null,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(ListAccountsQuery)
export class ListAccountsHandler implements IQueryHandler<ListAccountsQuery, Page<AccountRow>> {
  constructor(@Inject(ACCOUNTING_QUERIES) private readonly queries: AccountingQueries) {}

  execute({ q, postable, page, pageSize }: ListAccountsQuery): Promise<Page<AccountRow>> {
    return this.queries.accounts(q, postable, page, pageSize);
  }
}

export class CreateAccountCommand {
  constructor(
    readonly input: NewAccountInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(CreateAccountCommand)
export class CreateAccountHandler implements ICommandHandler<
  CreateAccountCommand,
  Result<AccountRecord, DomainError>
> {
  constructor(
    @Inject(ACCOUNTING_CONFIG) private readonly config: AccountingConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ input, staff }: CreateAccountCommand): Promise<Result<AccountRecord, DomainError>> {
    const parent = await this.config.account(input.parentCode);
    const hasEntries = parent !== null && (await this.config.accountHasEntries(parent.code));
    const planned = planAccount(input, parent, hasEntries);
    if (!planned.ok) return planned;
    const outcome = await this.config.createAccount(planned.value, {
      userId: staff.userId,
      at: this.clock.now(),
    });
    if (outcome === 'exists') {
      return err(DomainError.conflict('accounting.account_exists', `La cuenta ${input.code} ya existe`));
    }
    return ok(planned.value);
  }
}

export class UpdateAccountCommand {
  constructor(
    readonly code: string,
    readonly changes: AccountChanges,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(UpdateAccountCommand)
export class UpdateAccountHandler implements ICommandHandler<
  UpdateAccountCommand,
  Result<AccountRecord, DomainError>
> {
  constructor(
    @Inject(ACCOUNTING_CONFIG) private readonly config: AccountingConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ code, changes, staff }: UpdateAccountCommand): Promise<Result<AccountRecord, DomainError>> {
    const account = await this.config.account(code);
    if (account === null)
      return err(DomainError.notFound('accounting.account_not_found', `La cuenta ${code} no existe`));
    const changed = changeAccount(account, changes);
    if (!changed.ok) return changed;
    await this.config.updateAccount(account, changed.value, { userId: staff.userId, at: this.clock.now() });
    return changed;
  }
}

export class ListRulesQuery {
  constructor(readonly eventType: string | null) {}
}

@QueryHandler(ListRulesQuery)
export class ListRulesHandler implements IQueryHandler<
  ListRulesQuery,
  Awaited<ReturnType<AccountingConfig['rules']>>
> {
  constructor(@Inject(ACCOUNTING_CONFIG) private readonly config: AccountingConfig) {}

  async execute({ eventType }: ListRulesQuery) {
    const rules = await this.config.rules();
    return rules
      .filter((rule) => eventType === null || rule.eventType === eventType)
      .sort(
        (a, b) =>
          a.eventType.localeCompare(b.eventType) || b.priority - a.priority || a.code.localeCompare(b.code),
      );
  }
}

async function postableAccounts(config: AccountingConfig): Promise<Set<string>> {
  const accounts = await config.ledgerAccounts();
  return new Set([...accounts.values()].filter((a) => a.isPostable && a.isActive).map((a) => a.code));
}

export class SaveRuleCommand {
  constructor(
    /** null = crear. */
    readonly id: string | null,
    readonly input: RuleInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(SaveRuleCommand)
export class SaveRuleHandler implements ICommandHandler<
  SaveRuleCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(
    @Inject(ACCOUNTING_CONFIG) private readonly config: AccountingConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ id, input, staff }: SaveRuleCommand): Promise<Result<{ id: string }, DomainError>> {
    const actor = { userId: staff.userId, at: this.clock.now() };
    if (id !== null) {
      const current = await this.config.rule(id);
      if (current === null)
        return err(DomainError.notFound('accounting.rule_not_found', 'La regla no existe'));
      if (current.code !== input.code || current.eventType !== input.eventType) {
        return err(
          DomainError.businessRule(
            'accounting.rule_immutable',
            'El código y el evento de una regla no cambian: cree otra',
          ),
        );
      }
    }
    const [accounts, journals] = await Promise.all([postableAccounts(this.config), this.config.journals()]);
    const rule = validateRule(input, accounts, journals);
    if (!rule.ok) return rule;
    if (id !== null) {
      await this.config.updateRule(id, rule.value, actor);
      return ok({ id });
    }
    const created = await this.config.createRule(rule.value, actor);
    if (created === 'exists') {
      return err(DomainError.conflict('accounting.rule_exists', `Ya existe una regla ${input.code}`));
    }
    return ok(created);
  }
}

export class ListDeterminationsQuery {
  constructor(readonly key: string | null) {}
}

@QueryHandler(ListDeterminationsQuery)
export class ListDeterminationsHandler implements IQueryHandler<
  ListDeterminationsQuery,
  Awaited<ReturnType<AccountingConfig['determinations']>>
> {
  constructor(@Inject(ACCOUNTING_CONFIG) private readonly config: AccountingConfig) {}

  async execute({ key }: ListDeterminationsQuery) {
    const all = await this.config.determinations();
    return all
      .filter((d) => key === null || d.key === key)
      .sort(
        (a, b) =>
          a.key.localeCompare(b.key) || b.priority - a.priority || a.validFrom.localeCompare(b.validFrom),
      );
  }
}

export class SaveDeterminationCommand {
  constructor(
    readonly id: string | null,
    readonly input: DeterminationInput,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(SaveDeterminationCommand)
export class SaveDeterminationHandler implements ICommandHandler<
  SaveDeterminationCommand,
  Result<{ id: string }, DomainError>
> {
  constructor(
    @Inject(ACCOUNTING_CONFIG) private readonly config: AccountingConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    id,
    input,
    staff,
  }: SaveDeterminationCommand): Promise<Result<{ id: string }, DomainError>> {
    if (id !== null && (await this.config.determination(id)) === null) {
      return err(DomainError.notFound('accounting.determination_not_found', 'La determinación no existe'));
    }
    const determination = validateDetermination(input, await postableAccounts(this.config));
    if (!determination.ok) return determination;
    const actor = { userId: staff.userId, at: this.clock.now() };
    if (id !== null) {
      await this.config.updateDetermination(id, determination.value, actor);
      return ok({ id });
    }
    return ok(await this.config.createDetermination(determination.value, actor));
  }
}

// ─── Reportes para el contador ────────────────────────────────────────────

export class TrialBalanceQuery {
  constructor(
    readonly year: number,
    readonly month: number,
  ) {}
}

@QueryHandler(TrialBalanceQuery)
export class TrialBalanceHandler implements IQueryHandler<TrialBalanceQuery, TrialBalanceView> {
  constructor(@Inject(ACCOUNTING_QUERIES) private readonly queries: AccountingQueries) {}

  async execute({ year, month }: TrialBalanceQuery): Promise<TrialBalanceView> {
    const rows = await this.queries.trialBalance(year, month);
    const sum = (pick: (row: TrialBalanceRow) => number) => rows.reduce((acc, row) => acc + pick(row), 0);
    return {
      period: `${year}-${String(month).padStart(2, '0')}`,
      rows,
      totals: { debitCents: sum((r) => r.debitCents), creditCents: sum((r) => r.creditCents) },
    };
  }
}

export interface TrialBalanceView {
  readonly period: string;
  readonly rows: TrialBalanceRow[];
  readonly totals: { readonly debitCents: number; readonly creditCents: number };
}

export class JournalExportQuery {
  constructor(
    readonly year: number,
    readonly month: number,
  ) {}
}

@QueryHandler(JournalExportQuery)
export class JournalExportHandler implements IQueryHandler<JournalExportQuery, JournalExportRow[]> {
  constructor(@Inject(ACCOUNTING_QUERIES) private readonly queries: AccountingQueries) {}

  execute({ year, month }: JournalExportQuery): Promise<JournalExportRow[]> {
    return this.queries.journal(year, month);
  }
}

const CSV_COLUMNS: readonly [string, (row: JournalExportRow) => string | number | null][] = [
  ['periodo', (r) => r.period],
  ['diario', (r) => r.journalCode],
  ['numero', (r) => r.entryNumber],
  ['cuo', (r) => r.cuo],
  ['fecha', (r) => r.date],
  ['glosa', (r) => r.description],
  ['linea', (r) => r.lineNumber],
  ['cuenta', (r) => r.accountCode],
  ['nombre_cuenta', (r) => r.accountName],
  ['debe', (r) => money(r.debitCents)],
  ['haber', (r) => money(r.creditCents)],
  ['moneda', (r) => r.currency],
  ['monto_moneda_original', (r) => (r.foreignAmountCents === null ? null : money(r.foreignAmountCents))],
  ['tipo_cambio', (r) => r.exchangeRate],
  ['tercero_tipo_doc', (r) => r.thirdPartyDocType],
  ['tercero_num_doc', (r) => r.thirdPartyDocNumber],
  ['tercero_nombre', (r) => r.thirdPartyName],
  ['comprobante_tipo', (r) => r.documentTypeCode],
  ['comprobante_serie', (r) => r.documentSeries],
  ['comprobante_numero', (r) => r.documentNumber],
  ['comprobante_fecha', (r) => r.documentDate],
  ['centro_costo', (r) => r.costCenter],
  ['origen', (r) => r.sourceType],
  ['estado', (r) => r.status],
];

function money(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

function csvCell(value: string | number | null): string {
  if (value === null) return '';
  const text = String(value);
  return /[";\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Libro diario en CSV para el contador (doc 16 §15 decisión 1: exportación en la fase A): UTF-8 con
 * BOM y `;` (Excel en español), montos con punto decimal, una fila por línea de asiento.
 */
export function journalCsv(rows: readonly JournalExportRow[]): string {
  const header = CSV_COLUMNS.map(([name]) => name).join(';');
  const body = rows.map((row) => CSV_COLUMNS.map(([, pick]) => csvCell(pick(row))).join(';'));
  return `\uFEFF${[header, ...body].join('\r\n')}\r\n`;
}
