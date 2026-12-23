import {
  type AccountRecord,
  changeAccount,
  checkClose,
  checkReopen,
  cuoOf,
  parsePeriod,
  periodLabel,
  periodOf,
  periodRange,
  planAccount,
  type PostedEntry,
  reversalOf,
  type RuleInput,
  validateDetermination,
  validateRule,
} from './ledger';
import {
  type AccountDetermination,
  allocate,
  applyRule,
  conditionsMatch,
  determineAccount,
  isPostingEventType,
  type LedgerAccount,
  type PostingFacts,
  postingFor,
  type PostingRule,
  type PostingRuleLine,
  selectRule,
  toFunctional,
} from './posting';

const account = (code: string, extra: Partial<LedgerAccount> = {}): LedgerAccount => ({
  code,
  name: `Cuenta ${code}`,
  isPostable: true,
  isActive: true,
  requiresThirdParty: false,
  requiresCostCenter: false,
  ...extra,
});

const ACCOUNTS = new Map(
  [
    '16821',
    '40111',
    '7011',
    '7041',
    '6911',
    '2011',
    '4212',
    '6011',
    '6399',
    '95',
    '7911',
    '1041',
    '6761',
    '7761',
  ].map((code) => [code, account(code)]),
);

const line = (
  side: 'debit' | 'credit',
  amountSource: string,
  target: { account?: string; key?: string },
  extra: Partial<PostingRuleLine> = {},
): PostingRuleLine => ({
  lineNumber: 0,
  side,
  accountCode: target.account ?? null,
  determinationKey: target.key ?? null,
  amountSource,
  conditions: null,
  withCostCenter: false,
  withParty: false,
  ...extra,
});

const numbered = (lines: PostingRuleLine[]): PostingRuleLine[] =>
  lines.map((l, i) => ({ ...l, lineNumber: i + 1 }));

const saleRule: PostingRule = {
  id: 'rule-sale',
  code: 'sale',
  name: 'Venta',
  eventType: 'sales_invoice.issued',
  conditions: {},
  journalCode: 'VEN',
  descriptionTemplate: 'Venta {document}',
  priority: 0,
  isActive: true,
  validFrom: '2026-01-01',
  validTo: null,
  lines: numbered([
    line('debit', 'totalCents', { key: 'receivable' }, { withParty: true }),
    line('credit', 'items.baseCents', { key: 'sales_account' }),
    line('credit', 'igvCents', { account: '40111' }),
  ]),
};

const DETERMINATIONS: AccountDetermination[] = [
  {
    id: 'd1',
    key: 'receivable',
    dimensions: { channel: 'ecommerce' },
    accountCode: '16821',
    priority: 0,
    validFrom: '2026-01-01',
    validTo: null,
  },
  {
    id: 'd2',
    key: 'sales_account',
    dimensions: {},
    accountCode: '7011',
    priority: 0,
    validFrom: '2026-01-01',
    validTo: null,
  },
  {
    id: 'd3',
    key: 'sales_account',
    dimensions: { itemKind: 'service' },
    accountCode: '7041',
    priority: 0,
    validFrom: '2026-01-01',
    validTo: null,
  },
  {
    id: 'd4',
    key: 'sales_account',
    dimensions: { itemKind: 'service' },
    accountCode: '6911',
    priority: 0,
    validFrom: '2020-01-01',
    validTo: '2025-12-31',
  },
];

const saleFacts = (extra: Partial<PostingFacts> = {}): PostingFacts => ({
  eventType: 'sales_invoice.issued',
  sourceType: 'invoice',
  sourceId: 'inv-1',
  date: '2026-12-10',
  description: 'Boleta B001-1 · Ana',
  dimensions: { docType: 'boleta', channel: 'ecommerce', currency: 'PEN' },
  amounts: { totalCents: 13_000, igvCents: 1_983 },
  items: [
    { dimensions: { itemKind: 'goods', productCategory: 'ROPA' }, amounts: { baseCents: 10_169 } },
    { dimensions: { itemKind: 'service', productCategory: null }, amounts: { baseCents: 848 } },
    { dimensions: { itemKind: 'goods', productCategory: 'ROPA' }, amounts: { baseCents: 0 } },
  ],
  accounts: {},
  party: { docType: '1', docNumber: '12345678', name: 'Ana' },
  document: { typeCode: '03', series: 'B001', number: '1', date: '2026-12-10' },
  costCenterId: null,
  original: null,
  ...extra,
});

describe('posting engine', () => {
  it('knows its event types and matches conditions by value or list', () => {
    expect(isPostingEventType('sales_invoice.issued')).toBe(true);
    expect(isPostingEventType('nope')).toBe(false);
    expect(conditionsMatch(null, {})).toBe(true);
    expect(conditionsMatch({ docType: 'boleta' }, { docType: 'boleta' })).toBe(true);
    expect(conditionsMatch({ docType: ['factura', 'boleta'] }, { docType: 'boleta' })).toBe(true);
    expect(conditionsMatch({ docType: 'factura' }, { docType: null })).toBe(false);
    expect(conditionsMatch({ docType: '' }, {})).toBe(true);
  });

  it('selects the active rule in force with the highest priority', () => {
    const specific = {
      ...saleRule,
      id: 'r2',
      code: 'sale-boleta',
      priority: 5,
      conditions: { docType: 'boleta' },
    };
    const expired = { ...saleRule, id: 'r3', code: 'old', priority: 9, validTo: '2025-12-31' };
    const inactive = { ...saleRule, id: 'r4', code: 'off', priority: 9, isActive: false };
    const rules = [saleRule, specific, expired, inactive];
    expect(selectRule(rules, saleFacts())).toEqual({ ok: true, value: specific });
    const factura = saleFacts({ dimensions: { docType: 'factura', channel: 'ecommerce' } });
    expect(selectRule(rules, factura)).toEqual({ ok: true, value: saleRule });
    const tie = { ...saleRule, id: 'r5', code: 'a-first' };
    expect(selectRule([saleRule, tie], factura)).toEqual({ ok: true, value: tie });
    const missing = selectRule([], saleFacts());
    expect(!missing.ok && missing.error.code).toBe('accounting.rule_missing');
    const none = selectRule([], saleFacts({ dimensions: { docType: null } }));
    expect(!none.ok && none.error.message).toContain('sin dimensiones');
  });

  it('determines accounts: provided by the document first, then the most specific in force', () => {
    const facts = saleFacts({ accounts: { bank: '1041' } });
    expect(determineAccount('bank', {}, facts, DETERMINATIONS)).toEqual({ ok: true, value: '1041' });
    expect(determineAccount('sales_account', { itemKind: 'service' }, facts, DETERMINATIONS)).toEqual({
      ok: true,
      value: '7041',
    });
    expect(determineAccount('sales_account', { itemKind: 'goods' }, facts, DETERMINATIONS)).toEqual({
      ok: true,
      value: '7011',
    });
    const preferred = [
      ...DETERMINATIONS,
      { ...DETERMINATIONS[1]!, id: 'd9', accountCode: '7041', priority: 3 },
    ];
    expect(determineAccount('sales_account', { itemKind: 'service' }, facts, preferred)).toEqual({
      ok: true,
      value: '7041',
    });
    const missing = determineAccount('receivable', { channel: 'b2b' }, facts, DETERMINATIONS);
    expect(!missing.ok && missing.error).toMatchObject({ code: 'accounting.account_not_determined' });
    expect(!missing.ok && missing.error.message).toContain('channel=b2b');
  });

  it('builds a balanced entry with one line per item account, skipping zeros', () => {
    const result = postingFor(saleFacts(), [saleRule], DETERMINATIONS, ACCOUNTS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      journalCode: 'VEN',
      date: '2026-12-10',
      description: 'Venta Boleta B001-1 · Ana',
      sourceType: 'invoice',
      sourceId: 'inv-1',
      postingRuleId: 'rule-sale',
    });
    expect(result.value.lines.map((l) => [l.accountCode, l.debitCents, l.creditCents])).toEqual([
      ['16821', 13_000, 0],
      ['7011', 0, 10_169],
      ['7041', 0, 848],
      ['40111', 0, 1_983],
    ]);
    expect(result.value.lines[0]).toMatchObject({
      party: { docNumber: '12345678' },
      document: { series: 'B001' },
    });
    expect(result.value.lines[1]).toMatchObject({ party: null, document: null, currency: 'PEN' });
  });

  it('groups lines to the same account, flips negative amounts and skips conditional lines', () => {
    const rule: PostingRule = {
      ...saleRule,
      eventType: 'supplier_payment.sent',
      descriptionTemplate: null,
      lines: numbered([
        line('debit', 'payableCents', { account: '4212' }),
        line('credit', 'bankCents', { key: 'bank' }),
        line('credit', 'fxGainCents', { account: '7761' }),
        line('debit', 'fxLossCents', { account: '6761' }),
        line('debit', 'feeCents' as string, { account: '6761' }, { conditions: { medium: 'check' } }),
      ]),
    };
    const facts: PostingFacts = {
      ...saleFacts(),
      eventType: 'supplier_payment.sent',
      description: 'PG-000001',
      dimensions: { currency: 'USD', medium: 'transfer' },
      amounts: { payableCents: 37_500, bankCents: 37_800, fxGainCents: -300 },
      items: [],
      accounts: { bank: '1041' },
      original: {
        currency: 'USD',
        exchangeRate: '3.780000',
        amounts: { payableCents: 10_000, bankCents: 10_000 },
      },
    };
    const result = applyRule(rule, facts, [], ACCOUNTS);
    expect(result.ok && result.value.description).toBe('PG-000001');
    expect(result.ok && result.value.lines).toEqual([
      expect.objectContaining({
        accountCode: '4212',
        debitCents: 37_500,
        currency: 'USD',
        foreignAmountCents: 10_000,
        exchangeRate: '3.780000',
      }),
      expect.objectContaining({
        accountCode: '7761',
        debitCents: 300,
        currency: 'PEN',
        foreignAmountCents: null,
      }),
      expect.objectContaining({ accountCode: '1041', creditCents: 37_800, foreignAmountCents: 10_000 }),
    ]);
    const twice: PostingRule = {
      ...rule,
      lines: numbered([
        line('debit', 'payableCents', { account: '4212' }),
        line('debit', 'fxLossCents', { account: '4212' }),
        line('credit', 'bankCents', { key: 'bank' }),
      ]),
    };
    const grouped = applyRule(
      twice,
      { ...facts, amounts: { payableCents: 37_500, fxLossCents: 300, bankCents: 37_800 } },
      [],
      ACCOUNTS,
    );
    expect(
      grouped.ok && grouped.value.lines.map((l) => [l.accountCode, l.debitCents, l.foreignAmountCents]),
    ).toEqual([
      ['4212', 37_800, null],
      ['1041', 0, 10_000],
    ]);
  });

  it('rejects entries that do not balance, produce nothing or hit bad accounts', () => {
    const unbalanced = applyRule(
      saleRule,
      saleFacts({ amounts: { totalCents: 13_001, igvCents: 1_983 } }),
      DETERMINATIONS,
      ACCOUNTS,
    );
    expect(!unbalanced.ok && unbalanced.error).toMatchObject({
      code: 'accounting.unbalanced',
      details: { debitCents: 13_001, creditCents: 13_000 },
    });
    const empty = applyRule(saleRule, saleFacts({ amounts: {}, items: [] }), DETERMINATIONS, ACCOUNTS);
    expect(!empty.ok && empty.error.code).toBe('accounting.nothing_to_post');
    const noItemAccount = applyRule(saleRule, saleFacts(), DETERMINATIONS.slice(0, 1), ACCOUNTS);
    expect(!noItemAccount.ok && noItemAccount.error.code).toBe('accounting.account_not_determined');
    const noHeaderAccount = applyRule(
      saleRule,
      saleFacts({ dimensions: { channel: 'b2b' } }),
      DETERMINATIONS,
      ACCOUNTS,
    );
    expect(!noHeaderAccount.ok && noHeaderAccount.error.code).toBe('accounting.account_not_determined');
    const without = new Map(ACCOUNTS);
    without.delete('40111');
    const missing = applyRule(saleRule, saleFacts(), DETERMINATIONS, without);
    expect(!missing.ok && missing.error.code).toBe('accounting.account_not_found');
    const header = new Map(ACCOUNTS).set('40111', account('40111', { isPostable: false }));
    const notPostable = applyRule(saleRule, saleFacts(), DETERMINATIONS, header);
    expect(!notPostable.ok && notPostable.error.code).toBe('accounting.account_not_postable');
    const needsCenter = new Map(ACCOUNTS).set('40111', account('40111', { requiresCostCenter: true }));
    const noCenter = applyRule(saleRule, saleFacts(), DETERMINATIONS, needsCenter);
    expect(!noCenter.ok && noCenter.error.code).toBe('accounting.cost_center_required');
    const needsParty = new Map(ACCOUNTS).set('40111', account('40111', { requiresThirdParty: true }));
    const noParty = applyRule(saleRule, saleFacts({ party: null }), DETERMINATIONS, needsParty);
    expect(!noParty.ok && noParty.error.code).toBe('accounting.third_party_required');
    const withParty = applyRule(saleRule, saleFacts(), DETERMINATIONS, needsParty);
    expect(withParty.ok && withParty.value.lines[3]).toMatchObject({
      accountCode: '40111',
      party: { name: 'Ana' },
    });
    const noRule = postingFor(saleFacts(), [], DETERMINATIONS, ACCOUNTS);
    expect(!noRule.ok && noRule.error.code).toBe('accounting.rule_missing');
  });

  it('carries the cost center on the lines that ask for it', () => {
    const rule: PostingRule = {
      ...saleRule,
      lines: numbered([
        line('debit', 'totalCents', { account: '95' }, { withCostCenter: true }),
        line('credit', 'totalCents', { account: '7911' }),
      ]),
    };
    const result = applyRule(rule, saleFacts({ costCenterId: 'cc-1' }), [], ACCOUNTS);
    expect(result.ok && result.value.lines.map((l) => l.costCenterId)).toEqual(['cc-1', null]);
  });

  it('allocates by largest remainder and converts to soles rounding half up', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(10, [0, 0])).toEqual([0, 0]);
    expect(allocate(7, [5, 0, 5])).toEqual([4, 0, 3]);
    expect(toFunctional(10_000, '3.785')).toBe(37_850);
    expect(toFunctional(1, '3.5')).toBe(4);
    expect(toFunctional(-1, '3.5')).toBe(-4);
    expect(toFunctional(333, '3')).toBe(999);
  });
});

const parent: AccountRecord = {
  code: '104',
  name: 'Cuentas corrientes',
  parentCode: '10',
  level: 2,
  element: 1,
  nature: 'debit',
  type: 'asset',
  isPostable: false,
  requiresThirdParty: false,
  requiresDocument: false,
  requiresCostCenter: false,
  isMonetary: true,
  currency: null,
  isActive: true,
};

const newAccount = {
  code: '104101',
  name: '  Banco   BCP  soles ',
  parentCode: '104',
  nature: null,
  requiresThirdParty: false,
  requiresDocument: false,
  requiresCostCenter: false,
  isMonetary: true,
  currency: 'PEN',
};

describe('chart of accounts', () => {
  it('plans a subaccount that inherits from its parent', () => {
    expect(planAccount(newAccount, parent, false)).toEqual({
      ok: true,
      value: expect.objectContaining({
        code: '104101',
        name: 'Banco BCP soles',
        parentCode: '104',
        level: 3,
        element: 1,
        nature: 'debit',
        type: 'asset',
        isPostable: true,
        currency: 'PEN',
      }),
    });
    expect(
      planAccount({ ...newAccount, nature: 'credit' }, { ...parent, isPostable: true }, false),
    ).toMatchObject({
      ok: true,
      value: { nature: 'credit' },
    });
  });

  it('rejects bad codes, missing or inactive parents and parents with entries', () => {
    const code = (result: ReturnType<typeof planAccount>) => (!result.ok ? result.error.code : null);
    expect(code(planAccount({ ...newAccount, code: '10-4' }, parent, false))).toBe(
      'accounting.invalid_account',
    );
    expect(code(planAccount(newAccount, null, false))).toBe('accounting.account_not_found');
    expect(code(planAccount({ ...newAccount, code: '105101' }, parent, false))).toBe(
      'accounting.invalid_account',
    );
    expect(code(planAccount({ ...newAccount, code: '104' }, parent, false))).toBe(
      'accounting.invalid_account',
    );
    expect(code(planAccount(newAccount, { ...parent, isActive: false }, false))).toBe(
      'accounting.account_inactive',
    );
    expect(code(planAccount(newAccount, { ...parent, isPostable: true }, true))).toBe(
      'accounting.parent_has_entries',
    );
    expect(code(planAccount({ ...newAccount, name: 'ab' }, parent, false))).toBe(
      'accounting.invalid_account',
    );
    expect(code(planAccount({ ...newAccount, currency: 'EUR' }, parent, false))).toBe(
      'accounting.invalid_account',
    );
  });

  it('changes names and flags', () => {
    const changes = {
      name: 'Bancos',
      requiresThirdParty: true,
      requiresDocument: false,
      requiresCostCenter: false,
      isMonetary: true,
      currency: 'USD',
      isActive: false,
    };
    expect(changeAccount(parent, changes)).toEqual({ ok: true, value: { ...parent, ...changes } });
    expect(changeAccount(parent, { ...changes, name: '' }).ok).toBe(false);
    expect(changeAccount(parent, { ...changes, currency: 'EUR' }).ok).toBe(false);
  });
});

const ruleInput: RuleInput = {
  code: 'sale-boleta',
  name: ' Venta con boleta ',
  eventType: 'sales_invoice.issued',
  conditions: { docType: 'boleta' },
  journalCode: 'VEN',
  descriptionTemplate: ' Venta {document} ',
  priority: 10,
  isActive: true,
  validFrom: '2026-01-01',
  validTo: null,
  lines: [
    {
      side: 'debit',
      accountCode: null,
      determinationKey: 'receivable',
      amountSource: 'totalCents',
      conditions: null,
      withCostCenter: false,
      withParty: true,
    },
    {
      side: 'credit',
      accountCode: null,
      determinationKey: 'sales_account',
      amountSource: 'items.baseCents',
      conditions: null,
      withCostCenter: false,
      withParty: false,
    },
    {
      side: 'credit',
      accountCode: '40111',
      determinationKey: null,
      amountSource: 'igvCents',
      conditions: { channel: ['ecommerce'] },
      withCostCenter: false,
      withParty: false,
    },
  ],
};
const POSTABLE = new Set(['40111', '7011']);
const JOURNALS = new Set(['VEN']);

describe('posting rule validation', () => {
  it('accepts a rule that fits its event', () => {
    const result = validateRule(ruleInput, POSTABLE, JOURNALS);
    expect(result).toMatchObject({
      ok: true,
      value: {
        name: 'Venta con boleta',
        descriptionTemplate: 'Venta {document}',
        lines: [{ lineNumber: 1 }, { lineNumber: 2 }, { lineNumber: 3 }],
      },
    });
    expect(validateRule({ ...ruleInput, descriptionTemplate: '  ' }, POSTABLE, JOURNALS)).toMatchObject({
      ok: true,
      value: { descriptionTemplate: null },
    });
  });

  it.each([
    [{ code: 'X' }, 'código'],
    [{ name: 'ab' }, 'nombre'],
    [{ eventType: 'nope' }, 'evento'],
    [{ journalCode: 'XXX' }, 'diario'],
    [{ priority: 1.5 }, 'prioridad'],
    [{ validFrom: '2026-1-1' }, 'vigencia'],
    [{ validTo: '2025-01-01' }, 'vigencia'],
    [{ descriptionTemplate: 'x'.repeat(251) }, 'glosa'],
    [{ conditions: { color: 'red' } }, 'dimensión'],
    [{ conditions: { docType: [] } }, 'valor'],
    [{ conditions: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, 'v'])) }, 'condiciones'],
    [{ lines: ruleInput.lines.slice(0, 1) }, 'líneas'],
  ] as const)('rejects %o', (change, text) => {
    const result = validateRule({ ...ruleInput, ...change } as RuleInput, POSTABLE, JOURNALS);
    expect(!result.ok && result.error.code).toBe('accounting.invalid_rule');
    expect(!result.ok && result.error.message.toLowerCase()).toContain(text);
  });

  it.each([
    [{ accountCode: '40111', determinationKey: 'x_y' }, 'solo una'],
    [{ accountCode: '9999', determinationKey: null }, 'no existe'],
    [{ accountCode: null, determinationKey: 'Bad-Key' }, 'clave'],
    [{ amountSource: 'items.nope' }, 'monto'],
    [{ amountSource: 'nope' }, 'monto'],
    [{ conditions: { nope: 'x' } }, 'dimensión'],
  ] as const)('rejects line %o', (change, text) => {
    const lines = [{ ...ruleInput.lines[0]!, ...change }, ...ruleInput.lines.slice(1)];
    const result = validateRule({ ...ruleInput, lines }, POSTABLE, JOURNALS);
    expect(!result.ok && result.error.message).toContain(text);
  });

  it('requires both sides', () => {
    const lines = ruleInput.lines.map((l) => ({ ...l, side: 'credit' as const }));
    const result = validateRule({ ...ruleInput, lines }, POSTABLE, JOURNALS);
    expect(!result.ok && result.error.message).toContain('debe');
  });

  it('validates determinations', () => {
    const input = {
      key: 'sales_account',
      dimensions: { itemKind: 'service' },
      accountCode: '7011',
      priority: 0,
      validFrom: '2026-01-01',
      validTo: null,
    };
    expect(validateDetermination(input, POSTABLE)).toEqual({ ok: true, value: input });
    const bad = (change: object) => {
      const result = validateDetermination({ ...input, ...change }, POSTABLE);
      return !result.ok && result.error.code;
    };
    expect(bad({ key: 'X' })).toBe('accounting.invalid_determination');
    expect(bad({ dimensions: { 'bad name': 'x' } })).toBe('accounting.invalid_determination');
    expect(bad({ accountCode: '70' })).toBe('accounting.invalid_determination');
    expect(bad({ priority: 5000 })).toBe('accounting.invalid_determination');
    expect(bad({ validTo: '2020-01-01' })).toBe('accounting.invalid_determination');
  });
});

describe('periods and reversals', () => {
  it('maps dates to periods and ranges', () => {
    expect(periodOf('2026-12-31')).toEqual({ year: 2026, month: 12 });
    expect(periodLabel(2026, 2)).toBe('2026-02');
    expect(periodRange(2028, 2)).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(parsePeriod('2026-07')).toEqual({ ok: true, value: { year: 2026, month: 7 } });
    expect(parsePeriod('2026-13').ok).toBe(false);
    expect(parsePeriod('julio').ok).toBe(false);
    expect(cuoOf('VEN', 42)).toBe('VEN000042');
  });

  it('closes an ended open month without pending documents', () => {
    const period = { id: 'p', year: 2026, month: 11, status: 'open' as const };
    expect(checkClose(period, '2026-12-01', 0).ok).toBe(true);
    const code = (result: ReturnType<typeof checkClose>) => (!result.ok ? result.error.code : null);
    expect(code(checkClose(null, '2026-12-01', 0))).toBe('accounting.period_not_found');
    expect(code(checkClose({ ...period, month: 0 }, '2026-12-01', 0))).toBe('accounting.period_not_found');
    expect(code(checkClose({ ...period, status: 'closed' }, '2026-12-01', 0))).toBe(
      'accounting.period_closed',
    );
    expect(code(checkClose(period, '2026-11-30', 0))).toBe('accounting.period_not_over');
    expect(checkClose(period, '2026-12-01', 2)).toMatchObject({
      ok: false,
      error: { code: 'accounting.period_has_pending', details: { pending: 2 } },
    });
  });

  it('reopens a closed month with a reason', () => {
    const period = { id: 'p', year: 2026, month: 11, status: 'closed' as const };
    expect(checkReopen(period, '  Factura tardía ')).toEqual({ ok: true, value: 'Factura tardía' });
    expect(!checkReopen(null, 'x') && true).toBe(false);
    const code = (result: ReturnType<typeof checkReopen>) => (!result.ok ? result.error.code : null);
    expect(code(checkReopen(null, 'motivo'))).toBe('accounting.period_not_found');
    expect(code(checkReopen({ ...period, status: 'open' }, 'motivo'))).toBe('accounting.period_open');
    expect(code(checkReopen(period, 'no'))).toBe('accounting.reason_required');
  });

  it('reverses a posted entry swapping debit and credit', () => {
    const entry: PostedEntry = {
      id: 'e1',
      cuo: 'VEN000001',
      status: 'posted',
      journalCode: 'VEN',
      reversalOfId: null,
      sourceType: 'invoice',
      sourceId: 'inv-1',
      lines: [
        {
          accountCode: '16821',
          debitCents: 100,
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
          accountCode: '7011',
          debitCents: 0,
          creditCents: 100,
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
    const result = reversalOf(entry, '2026-12-20', ' Regla corregida ');
    expect(result).toMatchObject({
      ok: true,
      value: {
        journalCode: 'VEN',
        date: '2026-12-20',
        description: 'Extorno de VEN000001: Regla corregida',
        sourceType: 'invoice',
        sourceId: 'inv-1',
        postingRuleId: null,
        lines: [
          { accountCode: '16821', debitCents: 0, creditCents: 100 },
          { accountCode: '7011', debitCents: 100, creditCents: 0 },
        ],
      },
    });
    const manual = reversalOf({ ...entry, sourceType: null, sourceId: null }, '2026-12-20', 'motivo');
    expect(manual.ok && [manual.value.sourceType, manual.value.sourceId]).toEqual(['journal_entry', 'e1']);
    const code = (result: ReturnType<typeof reversalOf>) => (!result.ok ? result.error.code : null);
    expect(code(reversalOf(null, '2026-12-20', 'motivo'))).toBe('accounting.entry_not_found');
    expect(code(reversalOf({ ...entry, status: 'reversed' }, '2026-12-20', 'motivo'))).toBe(
      'accounting.entry_already_reversed',
    );
    expect(code(reversalOf({ ...entry, status: 'draft' }, '2026-12-20', 'motivo'))).toBe(
      'accounting.entry_not_posted',
    );
    expect(code(reversalOf({ ...entry, reversalOfId: 'e0' }, '2026-12-20', 'motivo'))).toBe(
      'accounting.entry_is_reversal',
    );
    expect(code(reversalOf(entry, '2026-12-20', 'no'))).toBe('accounting.reason_required');
  });
});
