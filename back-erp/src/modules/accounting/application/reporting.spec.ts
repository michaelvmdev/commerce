import { FixedClock } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  type AccountBalance,
  type StatementKind,
  type StatementLineInput,
} from '../domain/financial-statements';
import { type PleRow } from '../domain/ple';
import { type Actor } from './ports';
import {
  analyze,
  type AnalysisRow,
  ExportPleHandler,
  ExportPleQuery,
  type FinancialReports,
  GetAccountAnalysisHandler,
  GetAccountAnalysisQuery,
  GetFinancialStatementHandler,
  GetFinancialStatementQuery,
  GetLedgerHandler,
  GetLedgerQuery,
  GetStatementDefinitionHandler,
  GetStatementDefinitionQuery,
  type LedgerView,
  ReplaceStatementDefinitionCommand,
  ReplaceStatementDefinitionHandler,
  type ReportAccount,
} from './reporting';

const staff: AuthenticatedStaff = {
  userId: 'user-1',
  email: 'conta@empresa.pe',
  name: 'Carla Contadora',
  amr: ['pwd'],
  pending: [],
  permissions: [],
};
const clock = new FixedClock(new Date('2026-12-20T15:00:00Z'));
const bank: ReportAccount = { code: '1041', name: 'Banco', nature: 'debit' };

class FakeReports implements FinancialReports {
  definitions = new Map<StatementKind, StatementLineInput[]>();
  replaced: { statement: StatementKind; lines: readonly StatementLineInput[]; actor: Actor }[] = [];
  balanceRows: AccountBalance[] = [];
  analysisRows: AnalysisRow[] = [];
  ple: PleRow[] = [];
  ruc: string | null = '20123456789';

  async accountCodes() {
    return new Set(['10', '1041', '70']);
  }
  async account(code: string) {
    return code === '1041' ? bank : null;
  }
  async definition(statement: StatementKind) {
    return this.definitions.get(statement) ?? [];
  }
  async replaceDefinition(statement: StatementKind, lines: readonly StatementLineInput[], actor: Actor) {
    this.replaced.push({ statement, lines, actor });
  }
  async balances() {
    return this.balanceRows;
  }
  async ledger(account: ReportAccount, year: number, month: number, page: number, pageSize: number) {
    return {
      account,
      period: `${year}-${month}`,
      openingCents: 0,
      debitCents: 0,
      creditCents: 0,
      closingCents: 0,
      movements: { items: [], total: 0, page, pageSize },
    } satisfies LedgerView;
  }
  async analysis() {
    return this.analysisRows;
  }
  async pleRows() {
    return this.ple;
  }
  async companyRuc() {
    return this.ruc;
  }
}

const row = (over: Partial<AnalysisRow>): AnalysisRow => ({
  docType: '6',
  docNumber: '20100070970',
  name: null,
  typeCode: '01',
  series: 'F001',
  number: '1',
  documentDate: '2026-12-01' as IsoDate,
  dueDate: null,
  debitCents: 0,
  creditCents: 0,
  ...over,
});

describe('estados financieros', () => {
  it('arma el estado con la definición y los saldos', async () => {
    const reports = new FakeReports();
    reports.definitions.set('balance_sheet', [
      {
        code: 'ACT',
        name: 'Activo',
        parentCode: null,
        sortOrder: 1,
        sign: 1,
        isHidden: false,
        accounts: [{ accountCode: '10', sign: 1 }],
      },
    ]);
    reports.balanceRows = [{ code: '1041', name: 'Banco', element: 1, balanceCents: 500 }];
    const view = await new GetFinancialStatementHandler(reports).execute(
      new GetFinancialStatementQuery('balance_sheet', 2026, 3),
    );
    expect(view).toMatchObject({ statement: 'balance_sheet', period: '2026-03', totalCents: 500 });
    expect(
      await new GetStatementDefinitionHandler(reports).execute(
        new GetStatementDefinitionQuery('income_nature'),
      ),
    ).toEqual({
      statement: 'income_nature',
      lines: [],
    });
  });

  it('reemplaza la definición válida con el autor y rechaza la inválida', async () => {
    const reports = new FakeReports();
    const handler = new ReplaceStatementDefinitionHandler(reports, clock);
    const lines: StatementLineInput[] = [
      {
        code: 'RES',
        name: 'Resultado',
        parentCode: null,
        sortOrder: 1,
        sign: 1,
        isHidden: false,
        accounts: [{ accountCode: '70', sign: -1 }],
      },
    ];
    const done = await handler.execute(new ReplaceStatementDefinitionCommand('income_nature', lines, staff));
    expect(done).toEqual({ ok: true, value: { statement: 'income_nature', lines: 1 } });
    expect(reports.replaced[0]!.actor).toEqual({ userId: 'user-1', at: clock.now() });
    const bad = await handler.execute(
      new ReplaceStatementDefinitionCommand(
        'income_nature',
        [{ ...lines[0]!, accounts: [{ accountCode: '99', sign: 1 }] }],
        staff,
      ),
    );
    expect(bad.ok).toBe(false);
    expect(reports.replaced).toHaveLength(1);
  });
});

describe('libro mayor y análisis de cuenta', () => {
  it('lee el mayor de una cuenta existente y 404 si no existe', async () => {
    const handler = new GetLedgerHandler(new FakeReports());
    const view = await handler.execute(new GetLedgerQuery('1041', 2026, 12, 2, 50));
    expect(view.ok && view.value.movements).toMatchObject({ page: 2, pageSize: 50 });
    const missing = await handler.execute(new GetLedgerQuery('9999', 2026, 12, 1, 20));
    expect(!missing.ok && missing.error.code).toBe('accounting.account_not_found');
  });

  it('agrupa por tercero y comprobante y deja solo lo que tiene saldo', async () => {
    const reports = new FakeReports();
    reports.analysisRows = [
      row({ debitCents: 11_800, name: null }),
      row({ number: '2', debitCents: 5_000, creditCents: 5_000, name: 'Cliente SAC' }),
      row({ docNumber: '10456789012', name: 'Persona', number: '9', debitCents: 100, creditCents: 100 }),
      row({ docNumber: '20999999990', name: 'Grande', number: '7', creditCents: 50_000 }),
      row({ docType: null, docNumber: null, typeCode: null, series: null, number: null, debitCents: 700 }),
    ];
    const result = await new GetAccountAnalysisHandler(reports).execute(
      new GetAccountAnalysisQuery('1041', '2026-12-31'),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const view = result.value;
    expect(view.totalCents).toBe(11_800 - 50_000 + 700);
    expect(view.withoutThirdPartyCents).toBe(700);
    expect(view.thirdParties.map((p) => p.docNumber)).toEqual(['20999999990', '20100070970']);
    expect(view.thirdParties[1]).toMatchObject({ name: 'Cliente SAC', balanceCents: 11_800 });
    expect(view.thirdParties[1]!.documents).toHaveLength(1);
    const missing = await new GetAccountAnalysisHandler(reports).execute(
      new GetAccountAnalysisQuery('9999', '2026-12-31'),
    );
    expect(missing.ok).toBe(false);
  });

  it('desempata por documento a igual saldo', () => {
    const view = analyze(bank, '2026-12-31', [
      row({ docNumber: '20222222222', debitCents: 100 }),
      row({ docNumber: '20111111111', creditCents: 100 }),
    ]);
    expect(view.thirdParties.map((p) => p.docNumber)).toEqual(['20111111111', '20222222222']);
  });
});

describe('PLE', () => {
  const ple: PleRow = {
    month: 12,
    journalCode: 'VEN',
    cuo: 'VEN000001',
    entryDate: '2026-12-05',
    entryDescription: 'Venta',
    lineNumber: 1,
    lineDescription: null,
    accountCode: '1212',
    costCenter: null,
    currency: 'PEN',
    thirdPartyDocType: null,
    thirdPartyDocNumber: null,
    documentTypeCode: null,
    documentSeries: null,
    documentNumber: null,
    documentDate: null,
    dueDate: null,
    debitCents: 100,
    creditCents: 0,
  };

  it('exporta el diario y el mayor con el RUC de la empresa', async () => {
    const reports = new FakeReports();
    reports.ple = [ple];
    const handler = new ExportPleHandler(reports);
    const diario = await handler.execute(new ExportPleQuery('diario', 2026, 12));
    expect(diario.ok && diario.value).toMatchObject({
      fileName: 'LE2012345678920261200050100001111.txt',
      lines: 1,
    });
    const mayor = await handler.execute(new ExportPleQuery('mayor', 2026, 12));
    expect(mayor.ok && mayor.value.content).toContain('050100&20261200&VEN000001&M1');
    reports.ple = [];
    const empty = await handler.execute(new ExportPleQuery('diario', 2026, 11));
    expect(empty.ok && empty.value).toMatchObject({
      fileName: 'LE2012345678920261100050100000111.txt',
      content: '',
    });
  });

  it('exige los datos de la empresa', async () => {
    const reports = new FakeReports();
    reports.ruc = null;
    const result = await new ExportPleHandler(reports).execute(new ExportPleQuery('diario', 2026, 12));
    expect(!result.ok && result.error.code).toBe('accounting.company_missing');
  });
});
