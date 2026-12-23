import { type IsoDate } from '@commerce/peru';

import { checkChecklist, type ClosingFacts, evaluateChecklist } from './closing-checklist';
import {
  fixedDetermination,
  type FxBalance,
  type FxRate,
  planRevaluation,
  revaluationEntry,
} from './fx-revaluation';
import {
  approvalClosed,
  assertEditable,
  assertPostable,
  cancelled,
  entryDraftOf,
  type ManualEntryCatalog,
  type ManualEntryInput,
  type ManualEntryRecord,
  type ManualLineInput,
  manualNumber,
  submitted,
  validateManualEntry,
} from './manual-entry';
import { manualEntryTemplate, readManualEntrySheet } from './manual-entry-sheet';
import { type AccountDetermination, type LedgerAccount } from './posting';

const account = (code: string, extra: Partial<LedgerAccount> = {}): LedgerAccount => ({
  code,
  name: code,
  isPostable: true,
  isActive: true,
  requiresThirdParty: false,
  requiresCostCenter: false,
  ...extra,
});

const catalog: ManualEntryCatalog = {
  accounts: new Map([
    ['6211', account('6211', { requiresCostCenter: true })],
    ['4111', account('4111')],
    ['4212', account('4212', { requiresThirdParty: true, requiresDocument: true })],
    ['1041', account('1041')],
    ['62', account('62', { isPostable: false })],
    ['6999', account('6999', { isActive: false })],
  ]),
  journals: new Set(['GEN', 'APE', 'CIE']),
  costCenters: new Set(['cc-1']),
};

const line = (
  accountCode: string,
  debitCents: number,
  creditCents: number,
  extra: Partial<ManualLineInput> = {},
) => ({
  accountCode,
  debitCents,
  creditCents,
  currency: 'PEN' as const,
  foreignAmountCents: null,
  exchangeRate: null,
  party: null,
  document: null,
  costCenterId: null,
  description: null,
  ...extra,
});

const input = (lines: ManualLineInput[], extra: Partial<ManualEntryInput> = {}): ManualEntryInput => ({
  kind: 'manual',
  journalCode: 'gen',
  date: '2026-11-30',
  description: ' Provisión de vacaciones ',
  lines,
  ...extra,
});

const record = (extra: Partial<ManualEntryRecord> = {}): ManualEntryRecord => {
  const content = validateManualEntry(
    input([line('6211', 500, 0, { costCenterId: 'cc-1' }), line('4111', 0, 500)]),
    catalog,
  );
  if (!content.ok) throw new Error('fixture');
  return {
    ...content.value,
    id: 'm1',
    number: 7,
    status: 'draft',
    statusReason: null,
    approvalRequestId: null,
    journalEntryId: null,
    createdByUserId: 'u1',
    version: 0,
    ...extra,
  };
};

describe('manual journal entries', () => {
  it('validates a balanced entry and normalizes it', () => {
    const result = validateManualEntry(
      input([
        line('6211', 1000, 0, { costCenterId: 'cc-1', description: '  Sueldos ' }),
        line('4212', 0, 1000, {
          party: { docType: '6', docNumber: ' 20100070970 ', name: ' Proveedor SA ' },
          document: { typeCode: '01', series: 'f001', number: '12', date: '2026-11-02' },
        }),
      ]),
      catalog,
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        journalCode: 'GEN',
        description: 'Provisión de vacaciones',
        totalCents: 1000,
        lines: [
          { description: 'Sueldos' },
          { party: { docNumber: '20100070970', name: 'Proveedor SA' }, document: { series: 'F001' } },
        ],
      },
    });
  });

  it('puts the opening entry on January 1st in the APE journal and period 0', () => {
    const result = validateManualEntry(
      input([line('1041', 900, 0), line('4111', 0, 900)], { kind: 'opening', journalCode: 'GEN' }),
      catalog,
    );
    expect(result).toMatchObject({ ok: true, value: { journalCode: 'APE', date: '2026-01-01' } });
    const opening = record({ ...(result.ok ? result.value : {}), status: 'approved' });
    expect(entryDraftOf(opening)).toMatchObject({ periodMonth: 0, sourceType: 'manual_journal_entry' });
    expect(entryDraftOf(record())).not.toHaveProperty('periodMonth');
  });

  it.each([
    [{ kind: 'other' as never }, 'Tipo'],
    [{ description: 'ab' }, 'glosa'],
    [{ journalCode: 'XYZ' }, 'diario'],
    [{ journalCode: 'CIE' }, 'diario'],
    [{ journalCode: 'APE' }, 'apertura'],
    [{ date: '2026-13-45' as IsoDate }, 'Fecha'],
    [{ lines: [line('1041', 1, 0)] }, 'líneas'],
  ])('rejects header problems %#', (extra, message) => {
    const result = validateManualEntry(input([line('1041', 5, 0), line('4111', 0, 5)], extra), catalog);
    expect(!result.ok && result.error.message).toContain(message);
  });

  it.each([
    [line('9999', 5, 0), 'no existe'],
    [line('62', 5, 0), 'agrupación'],
    [line('6999', 5, 0), 'inactiva'],
    [line('1041', -5, 0), 'no negativos'],
    [line('1041', 5, 5), 'debe o al haber'],
    [line('1041', 0, 0), 'debe o al haber'],
    [line('6211', 5, 0), 'centro de costo'],
    [line('1041', 5, 0, { costCenterId: 'cc-x' }), 'centro de costo'],
    [line('4212', 5, 0), 'tercero'],
    [line('4212', 5, 0, { party: { docType: '6', docNumber: '1', name: 'X' } }), 'comprobante'],
    [line('1041', 5, 0, { party: { docType: '9', docNumber: '1', name: 'X' } }), 'tercero inválido'],
    [line('1041', 5, 0, { party: { docType: '6', docNumber: '1', name: ' ' } }), 'Nombre'],
    [
      line('1041', 5, 0, { document: { typeCode: 'F', series: '', number: '1', date: '2026-01-01' } }),
      'Comprobante inválido',
    ],
    [line('1041', 5, 0, { exchangeRate: '3.7' }), 'en soles'],
    [line('1041', 5, 0, { currency: 'EUR' as never }), 'PEN o USD'],
    [line('1041', 5, 0, { currency: 'USD' }), 'monto en dólares'],
    [line('1041', 5, 0, { currency: 'USD', foreignAmountCents: 2 }), 'tipo de cambio'],
    [line('1041', 5, 0, { currency: 'USD', foreignAmountCents: 2, exchangeRate: '3.7' }), 'debe ser 0.07'],
  ])('rejects line problems %#', (bad, message) => {
    const result = validateManualEntry(input([bad, line('4111', 0, 5)]), catalog);
    expect(!result.ok && result.error).toMatchObject({ code: 'accounting.invalid_manual_entry' });
    expect(!result.ok && JSON.stringify(result.error.details)).toContain(message);
  });

  it('accepts a dollar line at its rate and requires balance', () => {
    const usd = line('1041', 3700, 0, { currency: 'USD', foreignAmountCents: 1000, exchangeRate: '3.7' });
    expect(validateManualEntry(input([usd, line('4111', 0, 3700)]), catalog)).toMatchObject({
      ok: true,
      value: {
        lines: [{ exchangeRate: '3.700000', foreignAmountCents: 1000 }, { foreignAmountCents: null }],
      },
    });
    const unbalanced = validateManualEntry(input([usd, line('4111', 0, 3600)]), catalog);
    expect(!unbalanced.ok && unbalanced.error.details).toEqual({ debitCents: 3700, creditCents: 3600 });
  });

  it('moves through approval, posting and cancellation', () => {
    expect(manualNumber(7)).toBe('AM-000007');
    const draft = record();
    expect(assertEditable(draft).ok).toBe(true);
    const pending = submitted(draft, 'r1');
    expect(assertEditable(pending).ok).toBe(false);
    expect(approvalClosed(pending, 'other', 'approved', null)).toBeNull();
    expect(approvalClosed(draft, 'r1', 'approved', null)).toBeNull();
    expect(approvalClosed(pending, 'r1', 'rejected', ' cuenta errada ')).toMatchObject({
      status: 'draft',
      statusReason: 'Rechazado: cuenta errada',
    });
    expect(approvalClosed(pending, 'r1', 'rejected', null)?.statusReason).toBe('Rechazado: sin comentario');
    expect(approvalClosed(pending, 'r1', 'cancelled', null)?.statusReason).toBe('Solicitud retirada');
    const approved = approvalClosed(pending, 'r1', 'approved', null)!;
    expect(approved.status).toBe('approved');
    expect(assertPostable(approved).ok).toBe(true);
    expect(!assertPostable(draft).ok && assertPostable(draft)).toMatchObject({
      error: { code: 'accounting.manual_entry_not_approved' },
    });
    expect(assertPostable({ ...approved, status: 'posted' })).toMatchObject({
      error: { code: 'accounting.manual_entry_posted' },
    });

    expect(cancelled(draft, ' Duplicado ')).toMatchObject({
      ok: true,
      value: { status: 'cancelled', statusReason: 'Duplicado' },
    });
    expect(cancelled(approved, 'Periodo cerrado').ok).toBe(true);
    expect(cancelled(draft, 'x')).toMatchObject({ error: { code: 'accounting.reason_required' } });
    expect(cancelled(pending, 'Motivo')).toMatchObject({
      error: { code: 'accounting.manual_entry_not_cancellable', message: expect.stringContaining('retire') },
    });
    expect(cancelled({ ...approved, status: 'posted' }, 'Motivo')).toMatchObject({
      error: { message: 'Ya no se puede anular' },
    });
  });

  it('reads the CSV template rows', () => {
    const centers = new Map([['ADM', 'cc-1']]);
    const template = manualEntryTemplate();
    expect(template.split('\r\n')[0]).toContain('cuenta,debe,haber');
    const cells = [
      [
        'Cuenta',
        'Debe',
        'Haber',
        'moneda',
        'monto_me',
        'tipo_cambio',
        'doc_tercero',
        'nombre_tercero',
        'numero',
        'centro_costo',
        'glosa',
      ],
      ['6211', '1.234,50', '', '', '', '', '', '', '', 'adm', 'Sueldos'],
      ['1041', '37,00', '', 'usd', '10.00', '3,7', '', '', '', '', ''],
      ['4212', '', '1271.50', '', '', '', '20100070970', 'Proveedor', '12', '', ''],
    ];
    expect(readManualEntrySheet(cells, centers)).toMatchObject({
      ok: true,
      value: [
        { accountCode: '6211', debitCents: 123450, costCenterId: 'cc-1', description: 'Sueldos' },
        { currency: 'USD', foreignAmountCents: 1000, exchangeRate: '3.7' },
        {
          creditCents: 127150,
          party: { docType: '0', docNumber: '20100070970' },
          document: { typeCode: '00', number: '12' },
        },
      ],
    });
    const bad = readManualEntrySheet(
      [
        ['cuenta', 'debe', 'moneda', 'centro_costo'],
        ['6211', 'x', '', ''],
        ['6211', '1', 'EUR', 'NOPE'],
      ],
      centers,
    );
    expect(!bad.ok && bad.error.details).toMatchObject({
      rows: [
        { row: 2, message: expect.stringContaining('Debe') },
        { row: 3, message: 'Moneda PEN o USD' },
        { row: 3, message: expect.stringContaining('NOPE') },
      ],
    });
    expect(readManualEntrySheet([['otra']], centers).ok).toBe(false);
  });
});

describe('fx revaluation', () => {
  const rate: FxRate = { date: '2026-11-30', source: 'sbs', buy: '3.700', sell: '3.750' };
  const balances: FxBalance[] = [
    { accountCode: '1041', accountType: 'asset', party: null, foreignCents: 10000, penCents: 36000 },
    {
      accountCode: '4212',
      accountType: 'liability',
      party: { docType: '6', docNumber: '20100070970', name: 'Proveedor' },
      foreignCents: -20000,
      penCents: -74000,
    },
    { accountCode: '1042', accountType: 'asset', party: null, foreignCents: 100, penCents: 370 },
  ];

  it('values assets at the buy rate and liabilities at the sell rate', () => {
    const lines = planRevaluation(balances, rate);
    expect(lines).toEqual([
      expect.objectContaining({
        accountCode: '1041',
        rate: '3.700',
        newPenCents: 37000,
        differenceCents: 1000,
      }),
      expect.objectContaining({
        accountCode: '4212',
        rate: '3.750',
        newPenCents: -75000,
        differenceCents: -1000,
      }),
    ]);
    const entry = revaluationEntry(lines, { gain: '776', loss: '676' }, '2026-11-30', rate, 'run-1');
    expect(entry).toMatchObject({
      journalCode: 'GEN',
      sourceType: 'fx_revaluation',
      sourceId: 'run-1',
      description: expect.stringContaining('SBS del 2026-11-30'),
      lines: [
        { accountCode: '1041', debitCents: 1000, creditCents: 0, currency: 'USD', foreignAmountCents: 0 },
        { accountCode: '4212', debitCents: 0, creditCents: 1000, party: { docNumber: '20100070970' } },
        { accountCode: '776', creditCents: 1000 },
        { accountCode: '676', debitCents: 1000 },
      ],
    });
    expect(revaluationEntry([], { gain: '776', loss: '676' }, '2026-11-30', rate, 'r')).toBeNull();
    const onlyGain = revaluationEntry(
      lines.slice(0, 1),
      { gain: '776', loss: '676' },
      '2026-11-30',
      rate,
      'r',
    );
    expect(onlyGain?.lines.map((l) => l.accountCode)).toEqual(['1041', '776']);
  });

  it('finds the gain and loss accounts', () => {
    const determinations: AccountDetermination[] = [
      {
        id: 'a',
        key: 'fx_revaluation_gain',
        dimensions: {},
        accountCode: '776',
        priority: 0,
        validFrom: '2020-01-01' as IsoDate,
        validTo: null,
      },
      {
        id: 'b',
        key: 'fx_revaluation_gain',
        dimensions: {},
        accountCode: '7761',
        priority: 5,
        validFrom: '2020-01-01' as IsoDate,
        validTo: '2025-12-31' as IsoDate,
      },
      {
        id: 'c',
        key: 'fx_revaluation_gain',
        dimensions: { channel: 'x' },
        accountCode: '7762',
        priority: 9,
        validFrom: '2020-01-01' as IsoDate,
        validTo: null,
      },
    ];
    expect(fixedDetermination('fx_revaluation_gain', '2026-11-30', determinations)).toEqual({
      ok: true,
      value: '776',
    });
    expect(fixedDetermination('fx_revaluation_gain', '2025-06-30', determinations)).toEqual({
      ok: true,
      value: '7761',
    });
    expect(fixedDetermination('fx_revaluation_loss', '2026-11-30', determinations)).toMatchObject({
      error: { code: 'accounting.determination_missing' },
    });
  });
});

describe('closing checklist', () => {
  const clean: ClosingFacts = {
    periodEnd: '2026-11-30',
    pendingPostings: 0,
    manualEntries: 0,
    fx: { usdBalances: 2, pendingLines: 0, rateMissing: false },
    openSalesDays: [],
    salesDays: 20,
    bankAccounts: [{ label: 'BCP 191', coveredTo: '2026-11-30', unreconciledLines: 0 }],
    inventory: { ledgerCents: 100_000, valuationCents: 99_950 },
    bridgeAccounts: [{ code: '16822', balanceCents: 0 }],
  };
  const status = (facts: ClosingFacts) =>
    Object.fromEntries(evaluateChecklist(facts).map((item) => [item.code, item.status]));

  it('passes when everything is in order', () => {
    expect(Object.values(status(clean)).every((value) => value === 'ok')).toBe(true);
    expect(checkChecklist(evaluateChecklist(clean), null).ok).toBe(true);
  });

  it('marks what does not apply', () => {
    expect(
      status({
        ...clean,
        fx: { usdBalances: 0, pendingLines: 0, rateMissing: false },
        salesDays: 0,
        bankAccounts: [],
        inventory: { ledgerCents: 0, valuationCents: 0 },
        bridgeAccounts: [],
      }),
    ).toMatchObject({
      fx_revaluation: 'not_applicable',
      daily_sales_closings: 'not_applicable',
      bank_reconciliation: 'not_applicable',
      inventory_ledger: 'not_applicable',
      bridge_accounts: 'not_applicable',
    });
  });

  it('blocks on pending postings, manual entries and the revaluation', () => {
    const items = evaluateChecklist({
      ...clean,
      pendingPostings: 3,
      manualEntries: 1,
      fx: { usdBalances: 2, pendingLines: 1, rateMissing: false },
    });
    expect(items.filter((item) => item.status === 'failed').map((item) => item.detail)).toEqual([
      '3 documento(s) con error o en espera',
      '1 asiento(s) manual(es) en borrador, por aprobar o sin contabilizar',
      '1 saldo(s) por revaluar: corra la revaluación del mes',
    ]);
    expect(checkChecklist(items, 'Explicación larga')).toMatchObject({
      error: { code: 'accounting.period_has_pending', details: { pending: 3 } },
    });
    const noRate = evaluateChecklist({
      ...clean,
      fx: { usdBalances: 1, pendingLines: 0, rateMissing: true },
    });
    expect(noRate.find((item) => item.code === 'fx_revaluation')?.detail).toBe(
      'Falta el tipo de cambio de cierre',
    );
  });

  it('asks for an explanation to close with warnings', () => {
    const items = evaluateChecklist({
      ...clean,
      openSalesDays: ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'],
      bankAccounts: [
        { label: 'BCP 191', coveredTo: '2026-11-15', unreconciledLines: 0 },
        { label: 'BBVA 0011', coveredTo: null, unreconciledLines: 0 },
        { label: 'IBK 200', coveredTo: '2026-11-30', unreconciledLines: 2 },
      ],
      inventory: { ledgerCents: 100_000, valuationCents: 90_000 },
      bridgeAccounts: [{ code: '16822', balanceCents: 500 }],
    });
    const failed = items.filter((item) => item.status === 'failed');
    expect(failed.map((item) => item.code)).toEqual([
      'daily_sales_closings',
      'bank_reconciliation',
      'inventory_ledger',
      'bridge_accounts',
    ]);
    expect(failed[0]!.detail).toContain('6 día(s) sin cerrar');
    expect(failed[0]!.detail.endsWith('…')).toBe(true);
    expect(failed[1]!.detail).toBe(
      'BCP 191: extracto hasta 2026-11-15; BBVA 0011: extracto hasta —; IBK 200: 2 línea(s) sin conciliar',
    );
    expect(failed[2]!.detail).toContain('diferencia S/ 100.00');
    expect(failed[3]!.detail).toBe('16822: S/ 5.00');
    expect(checkChecklist(items, ' corto ')).toMatchObject({
      error: { code: 'accounting.closing_notes_required' },
    });
    expect(checkChecklist(items, 'Se revisó con el contador').ok).toBe(true);
  });
});
