import { DomainError, err, FixedClock, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  entityKey,
  type EntityMatchType,
  type LineState,
  type NewStatement,
  type PreviousStatement,
  type ReconcilableEntity,
  type ReconciliationMatch,
  type StatementInput,
} from '../domain/bank-statement';
import { type CompanyBankAccountProps } from '../domain/company-bank-account';
import { type CompanyBankAccounts } from './ports';
import {
  AutoMatchStatementCommand,
  AutoMatchStatementHandler,
  type BankStatements,
  DeleteBankStatementCommand,
  DeleteBankStatementHandler,
  GetBankStatementHandler,
  GetBankStatementQuery,
  ImportBankStatementCommand,
  ImportBankStatementHandler,
  LineCandidatesHandler,
  LineCandidatesQuery,
  ListBankStatementsHandler,
  ListBankStatementsQuery,
  type ReconcileOutcome,
  type ReconciliationQueries,
  ReconcileStatementLineCommand,
  ReconcileStatementLineHandler,
  type SettlementDeposits,
  type StatementDetail,
  UndoLineReconciliationCommand,
  UndoLineReconciliationHandler,
} from './reconciliation';

const NOW = new Date('2026-12-15T15:00:00Z');
const staff: AuthenticatedStaff = {
  userId: 'user-1',
  email: 'tesoreria@example.com',
  name: 'Tomás Tesorería',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:treasury.reconcile'],
};

class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `id-${this.n}`;
  }
}

const account: CompanyBankAccountProps = {
  id: 'acc-1',
  bankName: 'BCP',
  kind: 'current',
  currency: 'PEN',
  accountNumber: '191-0000001-0-01',
  cci: null,
  accountingAccount: null,
  isActive: true,
};

class Accounts implements CompanyBankAccounts {
  async findById(id: string) {
    return id === account.id ? account : null;
  }
  async create() {
    return 'created' as const;
  }
  async update() {}
}

class FakeStatements implements BankStatements {
  previous: PreviousStatement | null = null;
  createOutcome: 'created' | 'overlap' = 'created';
  deleteOutcome: 'deleted' | 'not_found' | 'has_reconciliations' = 'deleted';
  reconcileOutcome: ReconcileOutcome = 'reconciled';
  readonly created: NewStatement[] = [];
  readonly lineRows = new Map<string, LineState>();
  readonly entityRows: ReconcilableEntity[] = [];
  readonly reconciled: { lineId: string; matches: readonly ReconciliationMatch[]; by: string }[] = [];
  readonly undone: string[] = [];
  readonly windows: { from: IsoDate; to: IsoDate }[] = [];

  async latest() {
    return this.previous;
  }
  async create(statement: NewStatement) {
    if (this.createOutcome === 'created') this.created.push(statement);
    return this.createOutcome;
  }
  async delete() {
    return this.deleteOutcome;
  }
  async line(lineId: string) {
    return this.lineRows.get(lineId) ?? null;
  }
  async lines(statementId: string) {
    const rows = [...this.lineRows.values()].filter((row) => row.statementId === statementId);
    return rows.length === 0 ? null : rows;
  }
  async entities(refs: readonly { type: EntityMatchType; id: string }[]) {
    const keys = new Set(refs.map((ref) => entityKey(ref.type, ref.id)));
    return new Map(
      this.entityRows
        .filter((entity) => keys.has(entityKey(entity.type, entity.id)))
        .map((entity) => [entityKey(entity.type, entity.id), entity]),
    );
  }
  async entitiesAround(_account: { accountId: string; currency: string }, from: IsoDate, to: IsoDate) {
    this.windows.push({ from, to });
    return this.entityRows;
  }
  async reconcile(line: LineState, matches: readonly ReconciliationMatch[], by: string) {
    if (this.reconcileOutcome === 'reconciled') this.reconciled.push({ lineId: line.id, matches, by });
    return this.reconcileOutcome;
  }
  async undo(lineId: string) {
    const row = this.lineRows.get(lineId);
    if (row?.status !== 'reconciled') return 'not_reconciled' as const;
    this.undone.push(lineId);
    return 'undone' as const;
  }
}

class FakeDeposits implements SettlementDeposits {
  readonly calls: { id: string; date: IsoDate; reference: string | null }[] = [];
  failure: DomainError | null = null;
  async deposit(id: string, date: IsoDate, reference: string | null): Promise<Result<void, DomainError>> {
    if (this.failure !== null) return err(this.failure);
    this.calls.push({ id, date, reference });
    return ok(undefined);
  }
}

const payment: ReconcilableEntity = {
  type: 'supplier_payment',
  id: 'pay-1',
  label: 'PG-000001',
  status: 'sent',
  accountId: 'acc-1',
  currency: 'PEN',
  amountCents: 10_000,
  feeCents: 0,
  date: '2026-12-04',
  keys: ['00123456'],
  reconciled: false,
};

const settlement: ReconcilableEntity = {
  type: 'psp_settlement',
  id: 'set-1',
  label: 'Liquidación LQ-1',
  status: 'matched',
  accountId: null,
  currency: 'PEN',
  amountCents: 50_000,
  feeCents: 0,
  date: '2026-12-01',
  keys: [],
  reconciled: false,
};

const statementInput: StatementInput = {
  periodFrom: '2026-12-01',
  periodTo: '2026-12-10',
  openingBalanceCents: 100_000,
  closingBalanceCents: 139_000,
  lines: [
    {
      date: '2026-12-05',
      description: 'TRANSF 00123456',
      reference: null,
      amountCents: -10_000,
      balanceCents: null,
      externalId: null,
    },
    {
      date: '2026-12-06',
      description: 'ABONO CULQI',
      reference: 'DEP-77',
      amountCents: 50_000,
      balanceCents: null,
      externalId: null,
    },
    {
      date: '2026-12-07',
      description: 'ITF',
      reference: null,
      amountCents: -1_000,
      balanceCents: null,
      externalId: null,
    },
  ],
};

const lineState = (overrides: Partial<LineState> = {}): LineState => ({
  id: 'line-1',
  statementId: 'st-1',
  accountId: 'acc-1',
  currency: 'PEN',
  date: '2026-12-06',
  description: 'ABONO CULQI',
  reference: 'DEP-77',
  amountCents: 50_000,
  status: 'unreconciled',
  ...overrides,
});

function setup() {
  const statements = new FakeStatements();
  const deposits = new FakeDeposits();
  const clock = new FixedClock(NOW);
  return {
    statements,
    deposits,
    importer: new ImportBankStatementHandler(
      statements,
      new Accounts(),
      deposits,
      clock,
      new SequentialIds(),
    ),
    auto: new AutoMatchStatementHandler(statements, deposits, clock),
    reconcile: new ReconcileStatementLineHandler(statements, deposits, clock),
    undo: new UndoLineReconciliationHandler(statements),
    remove: new DeleteBankStatementHandler(statements),
    candidates: new LineCandidatesHandler(statements),
  };
}

const codeOf = (result: Result<unknown, DomainError>) => (result.ok ? 'ok' : result.error.code);

describe('importar un extracto', () => {
  it('lo guarda y concilia solo lo que no deja dudas, depositando la liquidación de Culqi', async () => {
    const ctx = setup();
    ctx.statements.entityRows.push(payment, settlement);
    const result = await ctx.importer.execute(new ImportBankStatementCommand('acc-1', statementInput, staff));
    expect(result).toEqual(ok({ id: 'id-1', lines: 3, autoReconciled: 2 }));
    expect(ctx.statements.created[0]).toMatchObject({ accountId: 'acc-1', importedBy: 'user-1' });
    expect(ctx.statements.windows).toEqual([{ from: '2026-11-05', to: '2027-01-06' }]);
    expect(ctx.deposits.calls).toEqual([{ id: 'set-1', date: '2026-12-06', reference: 'DEP-77' }]);
    expect(ctx.statements.reconciled.map((row) => row.lineId)).toEqual(['id-2', 'id-3']);
  });

  it('no cuenta lo que no se pudo conciliar ni busca documentos si no hay líneas', async () => {
    const ctx = setup();
    ctx.statements.entityRows.push(settlement);
    ctx.deposits.failure = DomainError.businessRule('receivables.settlement_has_exceptions', 'x');
    const result = await ctx.importer.execute(new ImportBankStatementCommand('acc-1', statementInput, staff));
    expect(result.ok && result.value.autoReconciled).toBe(0);
    const empty = await setup().importer.execute(
      new ImportBankStatementCommand(
        'acc-1',
        { ...statementInput, closingBalanceCents: 100_000, lines: [] },
        staff,
      ),
    );
    expect(empty.ok && empty.value).toEqual({ id: 'id-1', lines: 0, autoReconciled: 0 });
  });

  it('rechaza una cuenta inexistente, un extracto inválido o uno que se cruzó con otro', async () => {
    const ctx = setup();
    expect(
      codeOf(await ctx.importer.execute(new ImportBankStatementCommand('acc-9', statementInput, staff))),
    ).toBe('treasury.bank_account_not_found');
    expect(
      codeOf(
        await ctx.importer.execute(
          new ImportBankStatementCommand('acc-1', { ...statementInput, closingBalanceCents: 1 }, staff),
        ),
      ),
    ).toBe('treasury.statement_unbalanced');
    ctx.statements.createOutcome = 'overlap';
    expect(
      codeOf(await ctx.importer.execute(new ImportBankStatementCommand('acc-1', statementInput, staff))),
    ).toBe('treasury.statement_overlap');
  });
});

describe('cruce automático de un extracto ya importado', () => {
  it('vuelve a cruzar las líneas pendientes', async () => {
    const ctx = setup();
    ctx.statements.lineRows.set('line-1', lineState());
    ctx.statements.lineRows.set('line-2', lineState({ id: 'line-2', status: 'reconciled' }));
    ctx.statements.entityRows.push({ ...settlement, status: 'deposited' });
    expect(await ctx.auto.execute(new AutoMatchStatementCommand('st-1', staff))).toEqual(
      ok({ autoReconciled: 1 }),
    );
    expect(ctx.deposits.calls).toEqual([]);
    expect(codeOf(await ctx.auto.execute(new AutoMatchStatementCommand('st-9', staff)))).toBe(
      'treasury.statement_not_found',
    );
  });
});

describe('conciliar una línea a mano', () => {
  const settle = { type: 'psp_settlement', entityId: 'set-1', amountCents: 50_000, note: null };

  it('valida las partidas, deposita la liquidación y concilia', async () => {
    const ctx = setup();
    ctx.statements.lineRows.set('line-1', lineState());
    ctx.statements.entityRows.push(settlement, payment);
    const result = await ctx.reconcile.execute(new ReconcileStatementLineCommand('line-1', [settle], staff));
    expect(result).toEqual(ok({ lineId: 'line-1', matches: 1 }));
    expect(ctx.deposits.calls).toHaveLength(1);
    expect(ctx.statements.reconciled[0]).toMatchObject({ lineId: 'line-1', by: 'user-1' });
  });

  it('rechaza una línea inexistente, partidas inválidas, un depósito fallido o un cambio en paralelo', async () => {
    const ctx = setup();
    ctx.statements.lineRows.set('line-1', lineState());
    ctx.statements.entityRows.push(settlement);
    const run = (matches = [settle]) =>
      ctx.reconcile.execute(new ReconcileStatementLineCommand('line-1', matches, staff));
    expect(
      codeOf(await ctx.reconcile.execute(new ReconcileStatementLineCommand('line-9', [settle], staff))),
    ).toBe('treasury.statement_line_not_found');
    expect(codeOf(await run([{ ...settle, amountCents: 49_000 }]))).toBe('treasury.entity_amount_mismatch');
    ctx.deposits.failure = DomainError.validation('receivables.invalid_deposit_date', 'x');
    expect(codeOf(await run())).toBe('receivables.invalid_deposit_date');
    ctx.deposits.failure = null;
    ctx.statements.reconcileOutcome = 'line_changed';
    expect(codeOf(await run())).toBe('treasury.line_already_reconciled');
    ctx.statements.reconcileOutcome = 'entity_taken';
    expect(codeOf(await run())).toBe('treasury.entity_already_reconciled');
  });
});

describe('deshacer, borrar y consultar', () => {
  it('deshace solo una línea conciliada', async () => {
    const ctx = setup();
    ctx.statements.lineRows.set('line-1', lineState({ status: 'reconciled' }));
    ctx.statements.lineRows.set('line-2', lineState({ id: 'line-2' }));
    expect(await ctx.undo.execute(new UndoLineReconciliationCommand('line-1'))).toEqual(
      ok({ lineId: 'line-1' }),
    );
    expect(codeOf(await ctx.undo.execute(new UndoLineReconciliationCommand('line-2')))).toBe(
      'treasury.line_not_reconciled',
    );
    expect(codeOf(await ctx.undo.execute(new UndoLineReconciliationCommand('line-9')))).toBe(
      'treasury.statement_line_not_found',
    );
  });

  it('borra un extracto sin conciliaciones', async () => {
    const ctx = setup();
    expect(await ctx.remove.execute(new DeleteBankStatementCommand('st-1'))).toEqual(ok({ id: 'st-1' }));
    ctx.statements.deleteOutcome = 'has_reconciliations';
    expect(codeOf(await ctx.remove.execute(new DeleteBankStatementCommand('st-1')))).toBe(
      'treasury.statement_has_reconciliations',
    );
    ctx.statements.deleteOutcome = 'not_found';
    expect(codeOf(await ctx.remove.execute(new DeleteBankStatementCommand('st-1')))).toBe(
      'treasury.statement_not_found',
    );
  });

  it('sugiere documentos para una línea', async () => {
    const ctx = setup();
    ctx.statements.lineRows.set('line-1', lineState());
    ctx.statements.entityRows.push(payment, settlement);
    const result = await ctx.candidates.execute(new LineCandidatesQuery('line-1'));
    expect(result.ok && result.value.candidates).toEqual([
      expect.objectContaining({ type: 'psp_settlement', id: 'set-1', exactAmount: true, daysApart: 5 }),
    ]);
    expect(ctx.statements.windows).toEqual([{ from: '2026-11-06', to: '2027-01-05' }]);
    expect(codeOf(await ctx.candidates.execute(new LineCandidatesQuery('line-9')))).toBe(
      'treasury.statement_line_not_found',
    );
  });

  it('lista y muestra extractos', async () => {
    const detail = { id: 'st-1' } as StatementDetail;
    const queries: ReconciliationQueries = {
      statements: async (filter, page, pageSize) => ({
        items: [],
        total: page + pageSize + (filter.bankAccountId ? 1 : 0),
      }),
      statement: async (id) => (id === 'st-1' ? detail : null),
    };
    expect(
      await new ListBankStatementsHandler(queries).execute(new ListBankStatementsQuery('acc-1', 1, 20)),
    ).toEqual({
      items: [],
      total: 22,
    });
    const get = new GetBankStatementHandler(queries);
    expect(await get.execute(new GetBankStatementQuery('st-1'))).toEqual(ok(detail));
    expect(codeOf(await get.execute(new GetBankStatementQuery('st-9')))).toBe('treasury.statement_not_found');
  });
});
