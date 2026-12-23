import { type CommandBus } from '@nestjs/cqrs';
import { DomainError, err, FixedClock, ok, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type AccountRecord, type PeriodState, type PostedEntry } from '../domain/ledger';
import {
  type AccountDetermination,
  type EntryDraft,
  type LedgerAccount,
  type PostingFacts,
  type PostingRule,
} from '../domain/posting';
import {
  ClosePeriodCommand,
  ClosePeriodHandler,
  CreateAccountCommand,
  CreateAccountHandler,
  GenerateJournalEntriesHandler,
  GENERATION_BATCH,
  GENERATION_MAX_PER_KIND,
  GetEntryHandler,
  GetEntryQuery,
  journalCsv,
  JournalExportHandler,
  JournalExportQuery,
  ListAccountsHandler,
  ListAccountsQuery,
  ListDeterminationsHandler,
  ListDeterminationsQuery,
  ListEntriesHandler,
  ListEntriesQuery,
  ListPendingHandler,
  ListPendingQuery,
  ListPeriodsHandler,
  ListPeriodsQuery,
  ListRulesHandler,
  ListRulesQuery,
  ReopenPeriodCommand,
  ReopenPeriodHandler,
  ReverseEntryCommand,
  ReverseEntryHandler,
  SaveDeterminationCommand,
  SaveDeterminationHandler,
  SaveRuleCommand,
  SaveRuleHandler,
  TrialBalanceHandler,
  TrialBalanceQuery,
  UpdateAccountCommand,
  UpdateAccountHandler,
} from './accounting';
import { ClosingChecklistBuilder } from './closing';
import {
  type AccountingConfig,
  type AccountingPeriods,
  type AccountingQueries,
  type Actor,
  type ClosingFactsSource,
  type FxLedger,
  type JournalBook,
  type JournalExportRow,
  type PostingIssue,
  type PostingIssues,
  type PostingSources,
  type ReversalCandidate,
  type SourceCursor,
  type SourceKind,
  type WaitingDocuments,
} from './ports';

const staff: AuthenticatedStaff = {
  userId: 'user-1',
  email: 'conta@empresa.pe',
  name: 'Carla Contadora',
  amr: ['pwd'],
  pending: [],
  permissions: [],
};
const clock = new FixedClock(new Date('2026-12-20T15:00:00Z'));

const ledger = (code: string): LedgerAccount => ({
  code,
  name: code,
  isPostable: true,
  isActive: true,
  requiresThirdParty: false,
  requiresCostCenter: false,
});

const RULE: PostingRule = {
  id: 'rule-1',
  code: 'cost',
  name: 'Costo de ventas',
  eventType: 'inventory.document',
  conditions: {},
  journalCode: 'INV',
  descriptionTemplate: null,
  priority: 0,
  isActive: true,
  validFrom: '2026-01-01',
  validTo: null,
  lines: [
    {
      lineNumber: 1,
      side: 'debit',
      accountCode: '6911',
      determinationKey: null,
      amountSource: 'outCostCents',
      conditions: null,
      withCostCenter: false,
      withParty: false,
    },
    {
      lineNumber: 2,
      side: 'credit',
      accountCode: '2011',
      determinationKey: null,
      amountSource: 'outCostCents',
      conditions: null,
      withCostCenter: false,
      withParty: false,
    },
  ],
};

const facts = (id: string, cents: number, date = '2026-11-10'): PostingFacts => ({
  eventType: 'inventory.document',
  sourceType: 'inventory_document',
  sourceId: id,
  date,
  description: `INV ${id}`,
  dimensions: { documentType: 'sale_shipment', warehouse: 'LIM' },
  amounts: { inCostCents: 0, outCostCents: cents },
  items: [],
  accounts: {},
  party: null,
  document: null,
  costCenterId: null,
  original: null,
});

const account = (code: string, extra: Partial<AccountRecord> = {}): AccountRecord => ({
  code,
  name: `Cuenta ${code}`,
  parentCode: code.length > 2 ? code.slice(0, 2) : null,
  level: code.length > 2 ? 2 : 1,
  element: Number(code[0]),
  nature: 'debit',
  type: 'asset',
  isPostable: code.length > 2,
  requiresThirdParty: false,
  requiresDocument: false,
  requiresCostCenter: false,
  isMonetary: false,
  currency: null,
  isActive: true,
  ...extra,
});

class FakeConfig implements AccountingConfig {
  rulesList: PostingRule[] = [RULE];
  determinationsList: AccountDetermination[] = [];
  accounts = new Map<string, AccountRecord>([
    ['20', account('20', { isPostable: false })],
    ['69', account('69', { isPostable: false })],
    ['2011', account('2011')],
    ['6911', account('6911')],
  ]);
  withEntries = new Set<string>();
  audit: string[] = [];

  async rules() {
    return this.rulesList;
  }
  async rule(id: string) {
    return this.rulesList.find((r) => r.id === id) ?? null;
  }
  async determinations() {
    return this.determinationsList;
  }
  async determination(id: string) {
    return this.determinationsList.find((d) => d.id === id) ?? null;
  }
  async ledgerAccounts() {
    return new Map(
      [...this.accounts.values()].map((a) => [
        a.code,
        { ...ledger(a.code), isPostable: a.isPostable, isActive: a.isActive },
      ]),
    );
  }
  async account(code: string) {
    return this.accounts.get(code) ?? null;
  }
  async accountHasEntries(code: string) {
    return this.withEntries.has(code);
  }
  async journals() {
    return new Set(['INV', 'VEN']);
  }
  async createAccount(record: AccountRecord, actor: Actor) {
    if (this.accounts.has(record.code)) return 'exists' as const;
    this.accounts.set(record.code, record);
    this.audit.push(`account ${record.code} ${actor.userId}`);
    return 'created' as const;
  }
  async updateAccount(_before: AccountRecord, after: AccountRecord) {
    this.accounts.set(after.code, after);
  }
  async createRule(rule: Omit<PostingRule, 'id'>) {
    if (this.rulesList.some((r) => r.code === rule.code)) return 'exists' as const;
    const id = `rule-${this.rulesList.length + 1}`;
    this.rulesList.push({ ...rule, id });
    return { id };
  }
  async updateRule(id: string, rule: Omit<PostingRule, 'id'>) {
    this.rulesList = this.rulesList.map((r) => (r.id === id ? { ...rule, id } : r));
  }
  async createDetermination(d: Omit<AccountDetermination, 'id'>) {
    const id = `det-${this.determinationsList.length + 1}`;
    this.determinationsList.push({ ...d, id });
    return { id };
  }
  async updateDetermination(id: string, d: Omit<AccountDetermination, 'id'>) {
    this.determinationsList = this.determinationsList.map((x) => (x.id === id ? { ...d, id } : x));
  }
}

class FakeSources implements PostingSources {
  pending = new Map<SourceKind, PostingFacts[]>();
  reversals: ReversalCandidate[] = [];
  waitingList: WaitingDocuments[] = [];
  calls: { kind: SourceKind; after: SourceCursor | null }[] = [];

  async toPost(kind: SourceKind, after: SourceCursor | null, limit: number) {
    this.calls.push({ kind, after });
    const all = this.pending.get(kind) ?? [];
    const start = after === null ? 0 : all.findIndex((f) => f.sourceId === after.id) + 1;
    return all.slice(start, start + limit);
  }
  async toReverse() {
    return this.reversals;
  }
  async waiting() {
    return this.waitingList;
  }
}

class FakeBook implements JournalBook {
  posted: { draft: EntryDraft; by: string | null; automatic: boolean }[] = [];
  entries = new Map<string, PostedEntry>();
  closed = false;
  duplicates = new Set<string>();

  async post(draft: EntryDraft, by: string | null, automatic: boolean) {
    if (this.duplicates.has(draft.sourceId)) return 'duplicate' as const;
    if (this.closed) return err(DomainError.businessRule('accounting.period_closed', 'Periodo cerrado'));
    this.posted.push({ draft, by, automatic });
    return ok({ id: `e${this.posted.length}`, cuo: `INV${this.posted.length}` });
  }
  async entry(id: string) {
    return this.entries.get(id) ?? null;
  }
  async reverse(
    originalId: string,
    draft: EntryDraft,
    by: string | null,
  ): Promise<Result<{ id: string; cuo: string }, DomainError>> {
    this.posted.push({ draft, by, automatic: false });
    const original = this.entries.get(originalId)!;
    this.entries.set(originalId, { ...original, status: 'reversed' });
    return ok({ id: 'rev', cuo: 'INV999' });
  }
}

class FakeIssues implements PostingIssues {
  issues = new Map<string, PostingIssue>();
  seen = new Map<string, Date>();
  prunedBefore: Date[] = [];
  async record(issue: PostingIssue, at: Date) {
    this.issues.set(issue.sourceId, issue);
    this.seen.set(issue.sourceId, at);
  }
  async prune(before: Date) {
    this.prunedBefore.push(before);
    let removed = 0;
    for (const [id, at] of this.seen) {
      if (at < before && this.issues.delete(id)) removed += 1;
    }
    return removed;
  }
  async clear(_type: string, id: string) {
    this.issues.delete(id);
  }
  async count() {
    return this.issues.size;
  }
}

class FakePeriods implements AccountingPeriods {
  state: PeriodState | null = { id: 'p11', year: 2026, month: 11, status: 'open' };
  outcome: 'closed' | 'changed' = 'closed';
  reopened: string[] = [];
  async period() {
    return this.state;
  }
  async close(period: PeriodState) {
    if (this.outcome === 'closed') this.state = { ...period, status: 'closed' };
    return this.outcome;
  }
  async reopen(period: PeriodState, reason: string) {
    this.reopened.push(reason);
    if (this.outcome === 'changed') return 'changed' as const;
    this.state = { ...period, status: 'open' };
    return 'reopened' as const;
  }
}

const posted: PostedEntry = {
  id: 'e-old',
  cuo: 'INV000001',
  status: 'posted',
  journalCode: 'INV',
  reversalOfId: null,
  sourceType: 'supplier_invoice',
  sourceId: 'si-1',
  lines: [
    {
      accountCode: '6911',
      debitCents: 50,
      creditCents: 0,
      currency: 'PEN',
      foreignAmountCents: null,
      exchangeRate: null,
      party: null,
      document: null,
      costCenterId: null,
      description: null,
    },
    {
      accountCode: '2011',
      debitCents: 0,
      creditCents: 50,
      currency: 'PEN',
      foreignAmountCents: null,
      exchangeRate: null,
      party: null,
      document: null,
      costCenterId: null,
      description: null,
    },
  ],
};

function setup() {
  const config = new FakeConfig();
  const sources = new FakeSources();
  const book = new FakeBook();
  const issues = new FakeIssues();
  const periods = new FakePeriods();
  const generator = new GenerateJournalEntriesHandler(config, sources, book, issues, clock);
  const commandBus = { execute: () => generator.execute() } as unknown as CommandBus;
  return { config, sources, book, issues, periods, generator, commandBus };
}

describe('GenerateJournalEntriesHandler', () => {
  it('reverses stale entries, posts ready documents in pages and records failures', async () => {
    const { sources, book, issues, generator } = setup();
    book.entries.set('e-old', posted);
    book.entries.set('e-gone', { ...posted, id: 'e-gone', status: 'reversed' });
    sources.reversals = [
      { entryId: 'e-old', reason: 'Factura anulada' },
      { entryId: 'e-gone', reason: 'Ya extornado' },
    ];
    const many = Array.from({ length: GENERATION_BATCH + 1 }, (_, i) =>
      facts(`d${String(i).padStart(3, '0')}`, 100),
    );
    sources.pending.set('inventory_document', [...many, facts('zero', 0)]);
    await issues.record(
      {
        sourceType: 'inventory_document',
        sourceId: 'd000',
        sourceDate: '2026-11-10',
        reference: 'x',
        code: 'old',
        message: 'old',
      },
      new Date(),
    );

    const run = await generator.execute();

    expect(run).toEqual({ posted: GENERATION_BATCH + 1, reversed: 1, failed: 1 });
    expect(book.posted[0]).toMatchObject({
      draft: { description: 'Extorno de INV000001: Factura anulada', date: '2026-12-20' },
      by: null,
    });
    expect(book.posted[1]).toMatchObject({
      draft: { sourceId: 'd000', journalCode: 'INV' },
      automatic: true,
      by: null,
    });
    expect(
      sources.calls.filter((c) => c.kind === 'inventory_document').map((c) => c.after?.id ?? null),
    ).toEqual([null, 'd199']);
    expect([...issues.issues.values()]).toEqual([
      expect.objectContaining({
        sourceId: 'zero',
        code: 'accounting.nothing_to_post',
        sourceDate: '2026-11-10',
      }),
    ]);
  });

  it('prunes issues not seen in a complete run, but not after a truncated one', async () => {
    const { sources, issues, generator } = setup();
    const stale = {
      sourceType: 'supplier_invoice',
      sourceId: 'gone',
      sourceDate: '2026-11-01',
      reference: 'F001-1',
      code: 'accounting.rule_missing',
      message: 'x',
    };
    await issues.record(stale, new Date('2026-12-19T00:00:00Z'));
    sources.pending.set(
      'supplier_invoice',
      Array.from({ length: GENERATION_MAX_PER_KIND + 1 }, (_, i) =>
        facts(`s${String(i).padStart(5, '0')}`, 100),
      ),
    );
    expect(await generator.execute()).toMatchObject({ posted: GENERATION_MAX_PER_KIND });
    expect(issues.prunedBefore).toEqual([]);
    expect(issues.issues.has('gone')).toBe(true);

    sources.pending.clear();
    await generator.execute();
    expect(issues.prunedBefore).toEqual([clock.now()]);
    expect(issues.issues.has('gone')).toBe(false);
  });

  it('keeps issues for closed periods and skips duplicates', async () => {
    const { sources, book, issues, generator } = setup();
    sources.pending.set('invoice', [facts('dup', 100)]);
    sources.pending.set('supplier_invoice', [facts('late', 100)]);
    book.duplicates.add('dup');
    book.closed = true;
    expect(await generator.execute()).toEqual({ posted: 0, reversed: 0, failed: 1 });
    expect(issues.issues.get('late')).toMatchObject({ code: 'accounting.period_closed' });
  });
});

describe('entries and pending', () => {
  it('lists pending issues and waiting documents of a period or of everything', async () => {
    const { sources } = setup();
    sources.waitingList = [
      { sourceType: 'invoice', label: 'Sin respuesta de SUNAT', count: 2, oldest: '2026-11-03' },
    ];
    const issuesSeen: (string | null)[][] = [];
    const queries = {
      issues: async (from: string | null, to: string | null) => (issuesSeen.push([from, to]), []),
    } as unknown as AccountingQueries;
    const handler = new ListPendingHandler(queries, sources, clock);
    expect(await handler.execute(new ListPendingQuery({ year: 2026, month: 2 }))).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
      issues: [],
      waiting: sources.waitingList,
    });
    expect(await handler.execute(new ListPendingQuery(null))).toMatchObject({ from: null, to: null });
    expect(issuesSeen).toEqual([
      ['2026-02-01', '2026-02-28'],
      [null, null],
    ]);
  });

  it('reads entries and reverses one manually', async () => {
    const detail = { id: 'e1' };
    const queries = {
      entries: async () => ({ items: [detail], total: 1 }),
      entry: async (id: string) => (id === 'e1' ? detail : null),
    } as unknown as AccountingQueries;
    expect(await new ListEntriesHandler(queries).execute(new ListEntriesQuery({} as never))).toEqual({
      items: [detail],
      total: 1,
    });
    expect(await new GetEntryHandler(queries).execute(new GetEntryQuery('e1'))).toEqual({
      ok: true,
      value: detail,
    });
    const missing = await new GetEntryHandler(queries).execute(new GetEntryQuery('nope'));
    expect(!missing.ok && missing.error.code).toBe('accounting.entry_not_found');

    const { book } = setup();
    book.entries.set('e-old', posted);
    const reverse = new ReverseEntryHandler(book, clock);
    expect(await reverse.execute(new ReverseEntryCommand('e-old', 'Cuenta equivocada', staff))).toEqual({
      ok: true,
      value: { id: 'rev', cuo: 'INV999' },
    });
    expect(book.posted[0]).toMatchObject({
      by: 'user-1',
      draft: {
        lines: [
          { accountCode: '6911', creditCents: 50 },
          { accountCode: '2011', debitCents: 50 },
        ],
      },
    });
    const again = await reverse.execute(new ReverseEntryCommand('e-old', 'Otra vez', staff));
    expect(!again.ok && again.error.code).toBe('accounting.entry_already_reversed');
  });
});

describe('periods', () => {
  it('closes after posting what is pending, or refuses while something waits', async () => {
    const { sources, issues, periods, commandBus, book } = setup();
    sources.pending.set('inventory_document', [facts('d1', 100)]);
    sources.waitingList = [
      { sourceType: 'psp_settlement', label: 'Sin conciliar', count: 1, oldest: '2026-11-20' },
    ];
    const fx = { balances: async () => [], rate: async () => null } as unknown as FxLedger;
    const closingFacts = {
      facts: async () => ({
        periodEnd: '2026-11-30',
        manualEntries: 0,
        openSalesDays: [],
        salesDays: 0,
        bankAccounts: [],
        inventory: { ledgerCents: 0, valuationCents: 0 },
        bridgeAccounts: [],
      }),
    } as ClosingFactsSource;
    const checklist = new ClosingChecklistBuilder(sources, issues, fx, closingFacts);
    const handler = new ClosePeriodHandler(commandBus, periods, checklist, clock);
    const blocked = await handler.execute(new ClosePeriodCommand(2026, 11, null, staff));
    expect(!blocked.ok && blocked.error).toMatchObject({
      code: 'accounting.period_has_pending',
      details: { pending: 1, items: [{ code: 'pending_postings', detail: expect.any(String) }] },
    });
    expect(book.posted).toHaveLength(1);

    sources.waitingList = [];
    sources.pending.clear();
    expect(await handler.execute(new ClosePeriodCommand(2026, 11, ' ok ', staff))).toEqual({
      ok: true,
      value: { period: '2026-11' },
    });
    const twice = await handler.execute(new ClosePeriodCommand(2026, 11, null, staff));
    expect(!twice.ok && twice.error.code).toBe('accounting.period_closed');

    periods.state = { id: 'p10', year: 2026, month: 10, status: 'open' };
    periods.outcome = 'changed';
    const raced = await handler.execute(new ClosePeriodCommand(2026, 10, null, staff));
    expect(!raced.ok && raced.error.code).toBe('accounting.period_closed');
  });

  it('reopens a closed period with a reason', async () => {
    const { periods } = setup();
    periods.state = { id: 'p11', year: 2026, month: 11, status: 'closed' };
    const handler = new ReopenPeriodHandler(periods, clock);
    expect(await handler.execute(new ReopenPeriodCommand(2026, 11, 'Factura tardía', staff))).toEqual({
      ok: true,
      value: { period: '2026-11' },
    });
    expect(periods.reopened).toEqual(['Factura tardía']);
    const open = await handler.execute(new ReopenPeriodCommand(2026, 11, 'Otra vez', staff));
    expect(!open.ok && open.error.code).toBe('accounting.period_open');
    periods.state = { id: 'p11', year: 2026, month: 11, status: 'closed' };
    periods.outcome = 'changed';
    const raced = await handler.execute(new ReopenPeriodCommand(2026, 11, 'Motivo', staff));
    expect(!raced.ok && raced.error.code).toBe('accounting.period_open');
  });

  it('lists periods', async () => {
    const queries = { periods: async (year: number) => [{ year }] } as unknown as AccountingQueries;
    expect(await new ListPeriodsHandler(queries).execute(new ListPeriodsQuery(2026))).toEqual([
      { year: 2026 },
    ]);
  });
});

describe('configuration', () => {
  it('creates and updates accounts', async () => {
    const { config } = setup();
    const create = new CreateAccountHandler(config, clock);
    const input = {
      code: '2012',
      name: 'Mercaderías importadas',
      parentCode: '20',
      nature: null,
      requiresThirdParty: false,
      requiresDocument: false,
      requiresCostCenter: false,
      isMonetary: false,
      currency: null,
    };
    expect(await create.execute(new CreateAccountCommand(input, staff))).toMatchObject({
      ok: true,
      value: { code: '2012', level: 2 },
    });
    expect(config.audit).toEqual(['account 2012 user-1']);
    const again = await create.execute(new CreateAccountCommand(input, staff));
    expect(!again.ok && again.error.code).toBe('accounting.account_exists');
    config.accounts.set('20', account('20', { isPostable: true }));
    config.withEntries.add('20');
    const blocked = await create.execute(new CreateAccountCommand({ ...input, code: '2013' }, staff));
    expect(!blocked.ok && blocked.error.code).toBe('accounting.parent_has_entries');

    const update = new UpdateAccountHandler(config, clock);
    const changes = {
      name: 'Mercaderías',
      requiresThirdParty: false,
      requiresDocument: false,
      requiresCostCenter: false,
      isMonetary: false,
      currency: null,
      isActive: false,
    };
    expect(await update.execute(new UpdateAccountCommand('2012', changes, staff))).toMatchObject({
      ok: true,
      value: { isActive: false },
    });
    expect(config.accounts.get('2012')?.isActive).toBe(false);
    const missing = await update.execute(new UpdateAccountCommand('9999', changes, staff));
    expect(!missing.ok && missing.error.code).toBe('accounting.account_not_found');
    const bad = await update.execute(new UpdateAccountCommand('2012', { ...changes, name: '' }, staff));
    expect(bad.ok).toBe(false);

    const queries = { accounts: async () => ({ items: [], total: 0 }) } as unknown as AccountingQueries;
    expect(await new ListAccountsHandler(queries).execute(new ListAccountsQuery(null, true, 1, 20))).toEqual({
      items: [],
      total: 0,
    });
  });

  it('creates and updates rules keeping code and event', async () => {
    const { config } = setup();
    const save = new SaveRuleHandler(config, clock);
    const input = {
      code: 'cost-2',
      name: 'Costo 2',
      eventType: 'inventory.document',
      conditions: { documentType: 'sale_shipment' },
      journalCode: 'INV',
      descriptionTemplate: null,
      priority: 5,
      isActive: true,
      validFrom: '2026-01-01',
      validTo: null,
      lines: RULE.lines.map(({ lineNumber: _n, ...line }) => line),
    };
    const created = await save.execute(new SaveRuleCommand(null, input, staff));
    expect(created).toEqual({ ok: true, value: { id: 'rule-2' } });
    const duplicate = await save.execute(new SaveRuleCommand(null, input, staff));
    expect(!duplicate.ok && duplicate.error.code).toBe('accounting.rule_exists');
    expect(await save.execute(new SaveRuleCommand('rule-2', { ...input, priority: 7 }, staff))).toEqual({
      ok: true,
      value: { id: 'rule-2' },
    });
    expect((await config.rule('rule-2'))?.priority).toBe(7);
    const renamed = await save.execute(new SaveRuleCommand('rule-2', { ...input, code: 'other' }, staff));
    expect(!renamed.ok && renamed.error.code).toBe('accounting.rule_immutable');
    const missing = await save.execute(new SaveRuleCommand('nope', input, staff));
    expect(!missing.ok && missing.error.code).toBe('accounting.rule_not_found');
    const invalid = await save.execute(
      new SaveRuleCommand(null, { ...input, code: 'cost-3', lines: [] }, staff),
    );
    expect(!invalid.ok && invalid.error.code).toBe('accounting.invalid_rule');

    const list = new ListRulesHandler(config);
    expect((await list.execute(new ListRulesQuery(null))).map((r) => r.code)).toEqual(['cost-2', 'cost']);
    expect(await list.execute(new ListRulesQuery('bank.concepts'))).toEqual([]);
  });

  it('creates and updates determinations', async () => {
    const { config } = setup();
    const save = new SaveDeterminationHandler(config, clock);
    const input = {
      key: 'inventory_loss',
      dimensions: { documentType: 'theft' },
      accountCode: '6911',
      priority: 0,
      validFrom: '2026-01-01',
      validTo: null,
    };
    expect(await save.execute(new SaveDeterminationCommand(null, input, staff))).toEqual({
      ok: true,
      value: { id: 'det-1' },
    });
    expect(
      await save.execute(
        new SaveDeterminationCommand(null, { ...input, dimensions: {}, validFrom: '2025-01-01' }, staff),
      ),
    ).toEqual({ ok: true, value: { id: 'det-2' } });
    expect(
      await save.execute(new SaveDeterminationCommand('det-1', { ...input, priority: 3 }, staff)),
    ).toEqual({ ok: true, value: { id: 'det-1' } });
    const missing = await save.execute(new SaveDeterminationCommand('nope', input, staff));
    expect(!missing.ok && missing.error.code).toBe('accounting.determination_not_found');
    const invalid = await save.execute(
      new SaveDeterminationCommand(null, { ...input, accountCode: '20' }, staff),
    );
    expect(!invalid.ok && invalid.error.code).toBe('accounting.invalid_determination');
    const list = new ListDeterminationsHandler(config);
    expect((await list.execute(new ListDeterminationsQuery(null))).map((d) => d.id)).toEqual([
      'det-1',
      'det-2',
    ]);
    expect(await list.execute(new ListDeterminationsQuery('bank'))).toEqual([]);
  });
});

describe('reports', () => {
  it('sums the trial balance and exports the journal as CSV', async () => {
    const row = (code: string, debit: number, credit: number) => ({
      accountCode: code,
      accountName: code,
      nature: 'debit',
      openingCents: 0,
      debitCents: debit,
      creditCents: credit,
      closingCents: debit - credit,
    });
    const exportRow: JournalExportRow = {
      period: '2026-11',
      journalCode: 'VEN',
      entryNumber: 1,
      cuo: 'VEN000001',
      date: '2026-11-10',
      description: 'Boleta B001-1; "Ana"',
      lineNumber: 1,
      accountCode: '16821',
      accountName: 'Culqi',
      debitCents: 12_345,
      creditCents: 0,
      currency: 'USD',
      foreignAmountCents: -5,
      exchangeRate: '3.750000',
      thirdPartyDocType: '1',
      thirdPartyDocNumber: '12345678',
      thirdPartyName: 'Ana',
      documentTypeCode: '03',
      documentSeries: 'B001',
      documentNumber: '1',
      documentDate: '2026-11-10',
      costCenter: null,
      sourceType: 'invoice',
      status: 'posted',
    };
    const queries = {
      trialBalance: async () => [row('16821', 118, 0), row('7011', 0, 118)],
      journal: async () => [exportRow],
    } as unknown as AccountingQueries;
    expect(await new TrialBalanceHandler(queries).execute(new TrialBalanceQuery(2026, 11))).toMatchObject({
      period: '2026-11',
      totals: { debitCents: 118, creditCents: 118 },
    });
    const rows = await new JournalExportHandler(queries).execute(new JournalExportQuery(2026, 11));
    const csv = journalCsv(rows);
    expect(csv.startsWith('\uFEFFperiodo;diario;numero;cuo;fecha;glosa')).toBe(true);
    expect(csv).toContain(
      'VEN000001;2026-11-10;"Boleta B001-1; ""Ana""";1;16821;Culqi;123.45;0.00;USD;-0.05;3.750000;1;12345678',
    );
    expect(csv.endsWith(';invoice;posted\r\n')).toBe(true);
  });
});
