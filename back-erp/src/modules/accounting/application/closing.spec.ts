import { type CommandBus } from '@nestjs/cqrs';
import { DomainError, err, FixedClock, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  ApprovalRequestClosed,
  CancelApprovalCommand,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import { type FxBalance, type FxRate } from '../domain/fx-revaluation';
import { type PeriodState } from '../domain/ledger';
import {
  type ManualEntryContent,
  type ManualEntryInput,
  type ManualEntryRecord,
} from '../domain/manual-entry';
import { type AccountDetermination, type EntryDraft } from '../domain/posting';
import {
  CancelManualEntryCommand,
  CancelManualEntryHandler,
  ClosingChecklistBuilder,
  CreateManualEntryCommand,
  CreateManualEntryHandler,
  GetClosingChecklistHandler,
  GetClosingChecklistQuery,
  GetManualEntryHandler,
  GetManualEntryQuery,
  ImportManualEntryCommand,
  ImportManualEntryHandler,
  ListManualEntriesHandler,
  ListManualEntriesQuery,
  ManualEntryApprovalReactor,
  PostManualEntryCommand,
  PostManualEntryHandler,
  RevalueForeignCurrencyCommand,
  RevalueForeignCurrencyHandler,
  SubmitManualEntryCommand,
  SubmitManualEntryHandler,
  UpdateManualEntryCommand,
  UpdateManualEntryHandler,
} from './closing';
import {
  type AccountingConfig,
  type AccountingPeriods,
  type ClosingFactsSource,
  type FxLedger,
  type ManualEntries,
  type ManualEntryView,
  type PostingIssues,
  type PostingSources,
} from './ports';

const staff: AuthenticatedStaff = {
  userId: 'u-conta',
  email: 'conta@empresa.pe',
  name: 'Carla Contadora',
  permissions: [],
  amr: ['pwd'],
  pending: [],
};
const clock = new FixedClock(new Date('2026-12-10T15:00:00Z'));
const ids = { next: () => 'id-1' };

const account = (code: string) => ({
  code,
  name: code,
  isPostable: true,
  isActive: true,
  requiresThirdParty: false,
  requiresCostCenter: false,
});

class FakeEntries implements ManualEntries {
  rows = new Map<string, ManualEntryView>();
  postResult: Result<{ id: string; cuo: string }, DomainError> | 'changed' = ok({
    id: 'je-1',
    cuo: 'GEN000001',
  });
  saveOutcome: 'saved' | 'changed' = 'saved';
  saved: ManualEntryRecord[] = [];

  async catalog() {
    return {
      accounts: new Map([
        ['6211', account('6211')],
        ['4111', account('4111')],
      ]),
      journals: new Set(['GEN', 'APE']),
      costCenters: new Set(['cc-1']),
      costCenterCodes: new Map([['ADM', 'cc-1']]),
    };
  }
  async create(id: string, content: ManualEntryContent, createdBy: string) {
    const view: ManualEntryView = {
      ...content,
      id,
      number: this.rows.size + 1,
      status: 'draft',
      statusReason: null,
      approvalRequestId: null,
      journalEntryId: null,
      createdByUserId: createdBy,
      version: 0,
      createdByName: 'Carla',
      createdAt: new Date(),
      postedAt: null,
      cuo: null,
    };
    this.rows.set(id, view);
    return view;
  }
  async find(id: string) {
    return this.rows.get(id) ?? null;
  }
  async save(entry: ManualEntryRecord, expectedVersion: number) {
    this.saved.push(entry);
    const row = this.rows.get(entry.id)!;
    if (this.saveOutcome === 'changed' || row.version !== expectedVersion) return 'changed' as const;
    this.rows.set(entry.id, { ...row, ...entry, version: expectedVersion + 1 });
    return 'saved' as const;
  }
  async post(entry: ManualEntryRecord) {
    const result = this.postResult;
    if (result !== 'changed' && result.ok) {
      const row = this.rows.get(entry.id)!;
      this.rows.set(entry.id, {
        ...row,
        status: 'posted',
        journalEntryId: result.value.id,
        cuo: result.value.cuo,
      });
    }
    return result;
  }
  async list() {
    return { items: [...this.rows.values()], total: this.rows.size };
  }
}

const lines = [
  {
    accountCode: '6211',
    debitCents: 500,
    creditCents: 0,
    currency: 'PEN' as const,
    foreignAmountCents: null,
    exchangeRate: null,
    party: null,
    document: null,
    costCenterId: null,
    description: null,
  },
  {
    accountCode: '4111',
    debitCents: 0,
    creditCents: 500,
    currency: 'PEN' as const,
    foreignAmountCents: null,
    exchangeRate: null,
    party: null,
    document: null,
    costCenterId: null,
    description: null,
  },
];
const input: ManualEntryInput = {
  kind: 'manual',
  journalCode: 'GEN',
  date: '2026-11-30',
  description: 'Provisión de vacaciones',
  lines,
};

function busReturning(status: 'pending' | 'approved' | 'error') {
  const calls: unknown[] = [];
  const bus = {
    execute: async (command: unknown) => {
      calls.push(command);
      if (command instanceof RequestApprovalCommand) {
        return status === 'error'
          ? err(DomainError.conflict('approvals.already_pending', 'Ya hay una'))
          : ok({ id: 'req-1', status, version: 0 });
      }
      return ok(undefined);
    },
  } as unknown as CommandBus;
  return { bus, calls };
}

async function draft(entries: FakeEntries) {
  const created = await new CreateManualEntryHandler(entries, ids).execute(
    new CreateManualEntryCommand(input, staff),
  );
  if (!created.ok) throw new Error('fixture');
  return created.value;
}

describe('manual entries', () => {
  it('creates, updates and reads drafts', async () => {
    const entries = new FakeEntries();
    const bad = await new CreateManualEntryHandler(entries, ids).execute(
      new CreateManualEntryCommand({ ...input, lines: [lines[0]!] }, staff),
    );
    expect(!bad.ok && bad.error.code).toBe('accounting.invalid_manual_entry');
    const entry = await draft(entries);
    expect(entry).toMatchObject({ status: 'draft', createdByUserId: 'u-conta', totalCents: 500 });

    const update = new UpdateManualEntryHandler(entries);
    const changed = await update.execute(
      new UpdateManualEntryCommand(entry.id, 0, { ...input, description: 'Provisión de gratificaciones' }),
    );
    expect(changed).toMatchObject({
      ok: true,
      value: { description: 'Provisión de gratificaciones', version: 1 },
    });
    expect(await update.execute(new UpdateManualEntryCommand(entry.id, 0, input))).toMatchObject({
      error: { code: 'accounting.version_mismatch' },
    });
    expect(await update.execute(new UpdateManualEntryCommand('nope', 0, input))).toMatchObject({
      error: { code: 'accounting.manual_entry_not_found' },
    });
    expect(
      await update.execute(new UpdateManualEntryCommand(entry.id, 1, { ...input, description: 'x' })),
    ).toMatchObject({ error: { code: 'accounting.invalid_manual_entry' } });
    entries.saveOutcome = 'changed';
    expect(await update.execute(new UpdateManualEntryCommand(entry.id, 1, input))).toMatchObject({
      error: { code: 'accounting.version_mismatch' },
    });

    expect(await new GetManualEntryHandler(entries).execute(new GetManualEntryQuery(entry.id))).toMatchObject(
      {
        ok: true,
      },
    );
    expect(await new GetManualEntryHandler(entries).execute(new GetManualEntryQuery('nope'))).toMatchObject({
      ok: false,
    });
    const page = await new ListManualEntriesHandler(entries).execute(
      new ListManualEntriesQuery({ status: null, kind: null }, 1, 20),
    );
    expect(page.total).toBe(1);
  });

  it('imports the payroll summary from the CSV template', async () => {
    const entries = new FakeEntries();
    const handler = new ImportManualEntryHandler(entries, ids);
    const csv = (text: string) => new TextEncoder().encode(text);
    const file = {
      kind: 'payroll' as const,
      journalCode: 'GEN',
      date: '2026-11-30' as IsoDate,
      description: 'Planilla de noviembre',
    };
    expect(
      await handler.execute(
        new ImportManualEntryCommand(
          { ...file, content: csv('cuenta,debe,haber,centro_costo\r\n6211,10,,ADM\r\n4111,,10,\r\n') },
          staff,
        ),
      ),
    ).toMatchObject({
      ok: true,
      value: { kind: 'payroll', totalCents: 1000, lines: [{ costCenterId: 'cc-1' }, {}] },
    });
    expect(
      await handler.execute(
        new ImportManualEntryCommand({ ...file, content: csv('cuenta,debe\r\n"6211,10\r\n') }, staff),
      ),
    ).toMatchObject({ ok: false });
    expect(
      await handler.execute(
        new ImportManualEntryCommand({ ...file, content: csv('cuenta,debe\r\n6211,x\r\n') }, staff),
      ),
    ).toMatchObject({ error: { code: 'accounting.invalid_manual_entry' } });
    expect(
      await handler.execute(
        new ImportManualEntryCommand(
          { ...file, content: csv('cuenta,debe\r\n6211,10\r\n4111,10\r\n') },
          staff,
        ),
      ),
    ).toMatchObject({ error: { message: 'El debe y el haber no cuadran' } });
  });

  it('asks someone else to approve and posts on approval', async () => {
    const entries = new FakeEntries();
    const entry = await draft(entries);
    const { bus, calls } = busReturning('pending');
    const submit = new SubmitManualEntryHandler(entries, bus);
    const sent = await submit.execute(new SubmitManualEntryCommand(entry.id, 0, staff));
    expect(sent).toMatchObject({
      ok: true,
      value: { status: 'pending_approval', approvalRequestId: 'req-1' },
    });
    expect(calls[0]).toMatchObject({
      input: {
        documentType: 'manual_journal_entry',
        documentId: entry.id,
        title: expect.stringContaining('AM-000001'),
        amountCents: 500,
        requestedBy: { userId: 'u-conta' },
      },
    });
    expect(await submit.execute(new SubmitManualEntryCommand(entry.id, 1, staff))).toMatchObject({
      error: { code: 'accounting.manual_entry_not_draft' },
    });

    const reactor = new ManualEntryApprovalReactor(entries);
    const closed = (outcome: 'approved' | 'rejected', extra: Partial<ApprovalRequestClosed> = {}) =>
      Object.assign(
        new ApprovalRequestClosed(
          'req-1',
          'erp',
          'manual_journal_entry',
          entry.id,
          0,
          outcome,
          false,
          { userId: 'u-boss', name: 'Jefe' },
          'ok',
        ),
        extra,
      );
    await reactor.handle(closed('approved', { documentType: 'payment_batch' }));
    await reactor.handle(closed('approved', { automatic: true }));
    await reactor.handle(closed('approved', { documentId: 'nope' }));
    expect(entries.rows.get(entry.id)!.status).toBe('pending_approval');
    await reactor.handle(closed('approved'));
    expect(entries.rows.get(entry.id)).toMatchObject({
      status: 'posted',
      journalEntryId: 'je-1',
      cuo: 'GEN000001',
    });
  });

  it('returns rejected entries to draft and keeps the reason when posting fails', async () => {
    const entries = new FakeEntries();
    const entry = await draft(entries);
    const { bus } = busReturning('pending');
    await new SubmitManualEntryHandler(entries, bus).execute(
      new SubmitManualEntryCommand(entry.id, 0, staff),
    );
    const reactor = new ManualEntryApprovalReactor(entries);
    await reactor.handle(
      new ApprovalRequestClosed(
        'req-1',
        'erp',
        'manual_journal_entry',
        entry.id,
        0,
        'rejected',
        false,
        null,
        'Cuenta errada',
      ),
    );
    expect(entries.rows.get(entry.id)).toMatchObject({
      status: 'draft',
      statusReason: 'Rechazado: Cuenta errada',
    });

    await new SubmitManualEntryHandler(entries, bus).execute(
      new SubmitManualEntryCommand(entry.id, 2, staff),
    );
    entries.postResult = err(
      DomainError.businessRule('accounting.period_closed', 'El periodo 2026-11 está cerrado'),
    );
    await reactor.handle(
      new ApprovalRequestClosed(
        'req-1',
        'erp',
        'manual_journal_entry',
        entry.id,
        3,
        'approved',
        false,
        null,
        null,
      ),
    );
    expect(entries.rows.get(entry.id)).toMatchObject({
      status: 'approved',
      statusReason: 'El periodo 2026-11 está cerrado',
    });

    const post = new PostManualEntryHandler(entries);
    const version = entries.rows.get(entry.id)!.version;
    entries.postResult = 'changed';
    expect(await post.execute(new PostManualEntryCommand(entry.id, version, staff))).toMatchObject({
      error: { code: 'accounting.version_mismatch' },
    });
    entries.postResult = ok({ id: 'je-2', cuo: 'GEN000002' });
    expect(await post.execute(new PostManualEntryCommand(entry.id, version, staff))).toMatchObject({
      ok: true,
      value: { status: 'posted', cuo: 'GEN000002' },
    });
    expect(await post.execute(new PostManualEntryCommand(entry.id, 0, staff))).toMatchObject({
      error: { code: 'accounting.version_mismatch' },
    });

    const broken = { handle: reactor.handle.bind(reactor) };
    entries.find = async () => {
      throw new Error('db down');
    };
    await expect(
      broken.handle(
        new ApprovalRequestClosed('r', 'erp', 'manual_journal_entry', 'x', 0, 'approved', false, null, null),
      ),
    ).resolves.toBeUndefined();
  });

  it('refuses without a policy, with other errors, or when the entry changed', async () => {
    const entries = new FakeEntries();
    const entry = await draft(entries);
    const automatic = busReturning('approved');
    expect(
      await new SubmitManualEntryHandler(entries, automatic.bus).execute(
        new SubmitManualEntryCommand(entry.id, 0, staff),
      ),
    ).toMatchObject({ error: { code: 'accounting.approval_policy_missing' } });
    const failing = busReturning('error');
    expect(
      await new SubmitManualEntryHandler(entries, failing.bus).execute(
        new SubmitManualEntryCommand(entry.id, 0, staff),
      ),
    ).toMatchObject({ error: { code: 'approvals.already_pending' } });
    expect(
      await new SubmitManualEntryHandler(entries, failing.bus).execute(
        new SubmitManualEntryCommand('nope', 0, staff),
      ),
    ).toMatchObject({ error: { code: 'accounting.manual_entry_not_found' } });

    const raced = busReturning('pending');
    entries.saveOutcome = 'changed';
    expect(
      await new SubmitManualEntryHandler(entries, raced.bus).execute(
        new SubmitManualEntryCommand(entry.id, 0, staff),
      ),
    ).toMatchObject({ error: { code: 'accounting.version_mismatch' } });
    expect(raced.calls[1]).toBeInstanceOf(CancelApprovalCommand);

    entries.saveOutcome = 'saved';
    entries.rows.set(entry.id, {
      ...entries.rows.get(entry.id)!,
      lines: [{ ...lines[0]!, accountCode: '9999' }, lines[1]!],
    });
    expect(
      await new SubmitManualEntryHandler(entries, raced.bus).execute(
        new SubmitManualEntryCommand(entry.id, 0, staff),
      ),
    ).toMatchObject({ error: { code: 'accounting.invalid_manual_entry' } });
  });

  it('cancels drafts', async () => {
    const entries = new FakeEntries();
    const entry = await draft(entries);
    const cancel = new CancelManualEntryHandler(entries);
    expect(await cancel.execute(new CancelManualEntryCommand(entry.id, 0, 'x'))).toMatchObject({
      error: { code: 'accounting.reason_required' },
    });
    expect(await cancel.execute(new CancelManualEntryCommand('nope', 0, 'Duplicado'))).toMatchObject({
      ok: false,
    });
    entries.saveOutcome = 'changed';
    expect(await cancel.execute(new CancelManualEntryCommand(entry.id, 0, 'Duplicado'))).toMatchObject({
      error: { code: 'accounting.version_mismatch' },
    });
    entries.saveOutcome = 'saved';
    expect(await cancel.execute(new CancelManualEntryCommand(entry.id, 0, 'Duplicado'))).toMatchObject({
      ok: true,
      value: { status: 'cancelled', statusReason: 'Duplicado' },
    });
  });
});

// ─── Diferencia de cambio y lista de cierre ───────────────────────────────

const openPeriod: PeriodState = { id: 'p11', year: 2026, month: 11, status: 'open' };
const periods = (state: PeriodState | null) =>
  ({ period: async () => state }) as unknown as AccountingPeriods;
const rate: FxRate = { date: '2026-11-30', source: 'sbs', buy: '3.700', sell: '3.750' };
const determinations: AccountDetermination[] = [
  {
    id: 'g',
    key: 'fx_revaluation_gain',
    dimensions: {},
    accountCode: '776',
    priority: 0,
    validFrom: '2020-01-01',
    validTo: null,
  },
  {
    id: 'l',
    key: 'fx_revaluation_loss',
    dimensions: {},
    accountCode: '676',
    priority: 0,
    validFrom: '2020-01-01',
    validTo: null,
  },
];
const config = (list: AccountDetermination[]) =>
  ({ determinations: async () => list }) as unknown as AccountingConfig;

class FakeFx implements FxLedger {
  recorded: EntryDraft[] = [];
  constructor(
    public list: FxBalance[],
    public current: FxRate | null,
    public result: Result<{ id: string; cuo: string }, DomainError> = ok({ id: 'je-fx', cuo: 'GEN000009' }),
  ) {}
  async balances() {
    return this.list;
  }
  async rate() {
    return this.current;
  }
  async record(draft: EntryDraft) {
    this.recorded.push(draft);
    return this.result;
  }
}
const usd: FxBalance = {
  accountCode: '1041',
  accountType: 'asset',
  party: null,
  foreignCents: 10000,
  penCents: 36000,
};
const payable: FxBalance = {
  accountCode: '4212',
  accountType: 'liability',
  party: null,
  foreignCents: -10000,
  penCents: -36000,
};

describe('fx revaluation', () => {
  const run = (fx: FakeFx, list = determinations, state: PeriodState | null = openPeriod) =>
    new RevalueForeignCurrencyHandler(periods(state), config(list), fx, ids, clock).execute(
      new RevalueForeignCurrencyCommand(2026, 11, staff),
    );

  it('posts the difference at the closing rate', async () => {
    const fx = new FakeFx([usd, payable], rate);
    expect(await run(fx)).toEqual({
      ok: true,
      value: { entryId: 'je-fx', cuo: 'GEN000009', lines: 2, gainCents: 1000, lossCents: 1500, rate },
    });
    expect(fx.recorded[0]).toMatchObject({ date: '2026-11-30', sourceId: 'id-1' });
  });

  it('does nothing when there is nothing to revalue', async () => {
    expect(await run(new FakeFx([], null))).toMatchObject({ ok: true, value: { lines: 0, rate: null } });
    const atRate = { ...usd, penCents: 37000 };
    expect(await run(new FakeFx([atRate], rate))).toMatchObject({ ok: true, value: { lines: 0, rate } });
  });

  it('explains what is missing', async () => {
    expect(await run(new FakeFx([usd], null))).toMatchObject({
      error: { code: 'accounting.exchange_rate_missing' },
    });
    expect(await run(new FakeFx([usd], rate), [])).toMatchObject({
      error: { code: 'accounting.determination_missing' },
    });
    expect(await run(new FakeFx([usd], rate), determinations.slice(0, 1))).toMatchObject({
      error: { details: { key: 'fx_revaluation_loss' } },
    });
    expect(await run(new FakeFx([usd], rate), determinations, null)).toMatchObject({
      error: { code: 'accounting.period_not_found' },
    });
    const closed = err(DomainError.businessRule('accounting.period_closed', 'Cerrado'));
    expect(await run(new FakeFx([usd], rate, closed))).toEqual(closed);
  });
});

describe('closing checklist', () => {
  const sources = {
    waiting: async () => [{ sourceType: 'invoice', label: 'SUNAT', count: 2, oldest: null }],
  } as unknown as PostingSources;
  const issues = { count: async () => 1 } as unknown as PostingIssues;
  const facts: ClosingFactsSource = {
    facts: async (_from, to) => ({
      periodEnd: to,
      manualEntries: 0,
      openSalesDays: [],
      salesDays: 0,
      bankAccounts: [],
      inventory: { ledgerCents: 0, valuationCents: 0 },
      bridgeAccounts: [],
    }),
  };

  it('builds the list with pending postings and the revaluation', async () => {
    const builder = new ClosingChecklistBuilder(sources, issues, new FakeFx([usd], rate), facts);
    const handler = new GetClosingChecklistHandler(periods(openPeriod), builder);
    const result = await handler.execute(new GetClosingChecklistQuery(2026, 11));
    expect(result).toMatchObject({ ok: true, value: { period: '2026-11', status: 'open' } });
    const items = result.ok ? result.value.items : [];
    expect(items.find((item) => item.code === 'pending_postings')?.detail).toBe(
      '3 documento(s) con error o en espera',
    );
    expect(items.find((item) => item.code === 'fx_revaluation')?.status).toBe('failed');

    const noRate = new ClosingChecklistBuilder(sources, issues, new FakeFx([usd], null), facts);
    expect((await noRate.build(2026, 11)).find((item) => item.code === 'fx_revaluation')?.detail).toBe(
      'Falta el tipo de cambio de cierre',
    );
    expect(await handler.execute(new GetClosingChecklistQuery(2026, 0))).toMatchObject({ ok: false });
    expect(
      await new GetClosingChecklistHandler(periods(null), builder).execute(
        new GetClosingChecklistQuery(2026, 11),
      ),
    ).toMatchObject({ error: { code: 'accounting.period_not_found' } });
  });
});
