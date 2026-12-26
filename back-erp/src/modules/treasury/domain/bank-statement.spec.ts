import {
  autoMatch,
  buildStatement,
  entityKey,
  fitsAccount,
  isReady,
  type LineState,
  type MatchInput,
  mentions,
  planReconciliation,
  rankCandidates,
  type ReconcilableEntity,
  type StatementContext,
  type StatementInput,
  type StatementLineInput,
  STATEMENT_LIMITS,
} from './bank-statement';

const NOW = new Date('2026-12-15T15:00:00Z');
const TODAY = '2026-12-15';

function context(overrides: Partial<StatementContext> = {}): StatementContext {
  let n = 0;
  return {
    id: 'st-1',
    account: { id: 'acc-1', currency: 'PEN', isActive: true },
    previous: null,
    today: TODAY,
    importedBy: 'user-1',
    now: NOW,
    nextId: () => `line-${++n}`,
    ...overrides,
  };
}

const lineInput = (overrides: Partial<StatementLineInput> = {}): StatementLineInput => ({
  date: '2026-12-02',
  description: 'TRANSF. PROVEEDOR',
  reference: null,
  amountCents: -10_000,
  balanceCents: null,
  externalId: null,
  ...overrides,
});

const input = (overrides: Partial<StatementInput> = {}): StatementInput => ({
  periodFrom: '2026-12-01',
  periodTo: '2026-12-10',
  openingBalanceCents: 100_000,
  closingBalanceCents: 140_000,
  lines: [
    lineInput({ amountCents: -10_000, balanceCents: 90_000, externalId: 'A1' }),
    lineInput({ date: '2026-12-05', description: '  ABONO   CULQI ', reference: ' ', amountCents: 50_000 }),
  ],
  ...overrides,
});

const codeOf = (result: { ok: boolean } & ({ ok: true } | { ok: false; error: { code: string } })) =>
  result.ok ? 'ok' : result.error.code;

describe('buildStatement', () => {
  it('arma el extracto con sus líneas limpias y cuadradas', () => {
    const result = buildStatement(input(), context());
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value).toMatchObject({
      id: 'st-1',
      accountId: 'acc-1',
      periodFrom: '2026-12-01',
      periodTo: '2026-12-10',
      importedBy: 'user-1',
      importedAt: NOW,
    });
    expect(result.value.lines).toEqual([
      expect.objectContaining({ id: 'line-1', amountCents: -10_000, externalId: 'A1', balanceCents: 90_000 }),
      expect.objectContaining({ id: 'line-2', description: 'ABONO CULQI', reference: null }),
    ]);
  });

  it('acepta un periodo sin movimientos si el saldo no cambia y sigue al anterior', () => {
    const result = buildStatement(
      input({ periodFrom: '2026-12-11', periodTo: '2026-12-11', closingBalanceCents: 100_000, lines: [] }),
      context({ previous: { periodTo: '2026-12-10', closingBalanceCents: 100_000 } }),
    );
    expect(result.ok && result.value.lines).toEqual([]);
  });

  it.each([
    [
      'cuenta desactivada',
      input(),
      { account: { id: 'acc-1', currency: 'PEN', isActive: false } },
      'treasury.bank_account_inactive',
    ],
    ['fecha imposible', input({ periodFrom: '2026-02-30' }), {}, 'treasury.invalid_statement_period'],
    ['desde después de hasta', input({ periodFrom: '2026-12-11' }), {}, 'treasury.invalid_statement_period'],
    ['termina en el futuro', input({ periodTo: '2026-12-16' }), {}, 'treasury.invalid_statement_period'],
    ['saldo no entero', input({ openingBalanceCents: 1.5 }), {}, 'treasury.invalid_statement_balance'],
    [
      'demasiadas líneas',
      input({ lines: Array.from({ length: STATEMENT_LIMITS.lines + 1 }, () => lineInput()) }),
      {},
      'treasury.too_many_lines',
    ],
    [
      'se superpone al anterior',
      input(),
      { previous: { periodTo: '2026-12-01', closingBalanceCents: 100_000 } },
      'treasury.statement_overlap',
    ],
    [
      'no sigue el saldo anterior',
      input({ periodFrom: '2026-12-02' }),
      { previous: { periodTo: '2026-12-01', closingBalanceCents: 99_000 } },
      'treasury.statement_opening_mismatch',
    ],
    [
      'línea fuera del periodo',
      input({ lines: [lineInput({ date: '2026-11-30' })] }),
      {},
      'treasury.invalid_statement_line',
    ],
    [
      'línea sin descripción',
      input({ lines: [lineInput({ description: '   ' })] }),
      {},
      'treasury.invalid_statement_line',
    ],
    [
      'línea en cero',
      input({ lines: [lineInput({ amountCents: 0 })] }),
      {},
      'treasury.invalid_statement_line',
    ],
    [
      'identificador repetido',
      input({ lines: [lineInput({ externalId: 'X' }), lineInput({ externalId: 'X' })] }),
      {},
      'treasury.invalid_statement_line',
    ],
    [
      'saldo de línea que no cuadra',
      input({ lines: [lineInput({ balanceCents: 1 })] }),
      {},
      'treasury.statement_balance_mismatch',
    ],
    ['no cuadra con el saldo final', input({ closingBalanceCents: 1 }), {}, 'treasury.statement_unbalanced'],
  ] as const)('rechaza: %s', (_label, data, overrides, code) => {
    expect(codeOf(buildStatement(data, context(overrides as Partial<StatementContext>)))).toBe(code);
  });
});

const line = (overrides: Partial<LineState> = {}): LineState => ({
  id: 'line-1',
  statementId: 'st-1',
  accountId: 'acc-1',
  currency: 'PEN',
  date: '2026-12-05',
  description: 'TRANSF 00123456 PROVEEDOR SAC',
  reference: null,
  amountCents: -10_000,
  status: 'unreconciled',
  ...overrides,
});

const payment = (overrides: Partial<ReconcilableEntity> = {}): ReconcilableEntity => ({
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
  ...overrides,
});

const settlement = (overrides: Partial<ReconcilableEntity> = {}): ReconcilableEntity => ({
  type: 'psp_settlement',
  id: 'set-1',
  label: 'Liquidación LQ-1',
  status: 'matched',
  accountId: null,
  currency: 'PEN',
  amountCents: 50_000,
  feeCents: 0,
  date: '2026-12-01',
  keys: ['LQ-1'],
  reconciled: false,
  ...overrides,
});

const detraction = (overrides: Partial<ReconcilableEntity> = {}): ReconcilableEntity => ({
  type: 'detraction',
  id: 'det-1',
  label: 'Detracción F001-9',
  status: 'deposited',
  accountId: null,
  currency: 'PEN',
  amountCents: 1_200,
  feeCents: 0,
  date: '2026-12-03',
  keys: ['77881122'],
  reconciled: false,
  ...overrides,
});

const declaration = (overrides: Partial<ReconcilableEntity> = {}): ReconcilableEntity => ({
  type: 'customs_declaration',
  id: 'dam-1',
  label: 'DAM 118-2026-10-012345',
  status: 'paid',
  accountId: 'acc-1',
  currency: 'PEN',
  amountCents: 30_000,
  feeCents: 0,
  date: '2026-12-04',
  keys: ['OP99887766', '118-2026-10-012345'],
  reconciled: false,
  ...overrides,
});

const mapOf = (...entities: ReconcilableEntity[]) =>
  new Map(entities.map((entity) => [entityKey(entity.type, entity.id), entity]));

const match = (overrides: Partial<MatchInput> = {}): MatchInput => ({
  type: 'supplier_payment',
  entityId: 'pay-1',
  amountCents: -10_000,
  note: null,
  ...overrides,
});

describe('planReconciliation', () => {
  it('concilia un pago con su comisión en la misma línea', () => {
    const result = planReconciliation(
      line({ amountCents: -10_500 }),
      [match(), { type: 'bank_fee', entityId: null, amountCents: -500, note: ' ' }],
      mapOf(payment()),
    );
    expect(result.ok && result.value).toEqual([
      { type: 'supplier_payment', entityId: 'pay-1', amountCents: -10_000, note: null },
      { type: 'bank_fee', entityId: null, amountCents: -500, note: null },
    ]);
  });

  it('concilia un abono con una liquidación y una transferencia propia con nota', () => {
    const result = planReconciliation(
      line({ amountCents: 60_000 }),
      [
        { type: 'psp_settlement', entityId: 'set-1', amountCents: 50_000, note: null },
        {
          type: 'internal_transfer',
          entityId: null,
          amountCents: 10_000,
          note: 'Desde la cuenta de ahorros',
        },
      ],
      mapOf(settlement()),
    );
    expect(result.ok).toBe(true);
  });

  it.each([
    ['línea ya conciliada', line({ status: 'reconciled' }), [match()], 'treasury.line_already_reconciled'],
    ['sin partidas', line(), [], 'treasury.invalid_reconciliation'],
    [
      'demasiadas partidas',
      line(),
      Array.from({ length: STATEMENT_LIMITS.matchesPerLine + 1 }, () => match()),
      'treasury.invalid_reconciliation',
    ],
    ['tipo desconocido', line(), [match({ type: 'gift' })], 'treasury.invalid_reconciliation'],
    ['monto en cero', line(), [match({ amountCents: 0 })], 'treasury.invalid_reconciliation'],
    [
      'signo distinto de la línea',
      line(),
      [match({ amountCents: 10_000 })],
      'treasury.invalid_reconciliation',
    ],
    [
      'comisión como abono',
      line({ amountCents: 500 }),
      [{ type: 'bank_fee', entityId: null, amountCents: 500, note: null }],
      'treasury.invalid_reconciliation',
    ],
    [
      'otro sin nota',
      line(),
      [{ type: 'other', entityId: null, amountCents: -10_000, note: 'x' }],
      'treasury.reconciliation_note_required',
    ],
    [
      'concepto con documento',
      line(),
      [{ type: 'itf', entityId: 'pay-1', amountCents: -10_000, note: null }],
      'treasury.invalid_reconciliation',
    ],
    ['documento sin id', line(), [match({ entityId: null })], 'treasury.invalid_reconciliation'],
    [
      'documento inexistente',
      line(),
      [match({ entityId: 'pay-9' })],
      'treasury.reconciliation_entity_not_found',
    ],
    [
      'documento repetido',
      line({ amountCents: -20_000 }),
      [match(), match()],
      'treasury.invalid_reconciliation',
    ],
  ] as const)('rechaza: %s', (_label, state, inputs, code) => {
    expect(codeOf(planReconciliation(state, inputs, mapOf(payment())))).toBe(code);
  });

  it.each([
    ['ya conciliado', payment({ reconciled: true }), 'treasury.entity_already_reconciled'],
    ['pago aún no hecho', payment({ status: 'approved' }), 'treasury.entity_not_ready'],
    ['pago de otra cuenta', payment({ accountId: 'acc-2' }), 'treasury.entity_account_mismatch'],
    ['otro monto', payment({ amountCents: 9_000 }), 'treasury.entity_amount_mismatch'],
  ] as const)('rechaza el documento: %s', (_label, entity, code) => {
    expect(codeOf(planReconciliation(line(), [match()], mapOf(entity)))).toBe(code);
  });

  it('exige que las partidas sumen la línea', () => {
    const result = planReconciliation(line({ amountCents: -10_400 }), [match()], mapOf(payment()));
    expect(codeOf(result)).toBe('treasury.reconciliation_amount_mismatch');
  });
});

describe('reglas de los documentos', () => {
  it('sabe cuándo un documento puede verse en el banco', () => {
    expect(isReady(payment())).toBe(true);
    expect(isReady(settlement({ status: 'deposited' }))).toBe(true);
    expect(isReady(settlement({ status: 'exception' }))).toBe(false);
    expect(isReady(detraction({ status: 'pending' }))).toBe(false);
  });

  it('cruza por cuenta los pagos y por moneda lo demás', () => {
    expect(fitsAccount(payment(), line())).toBe(true);
    expect(fitsAccount(payment({ accountId: 'acc-2' }), line())).toBe(false);
    expect(fitsAccount(settlement(), line({ accountId: 'acc-2' }))).toBe(true);
    expect(fitsAccount(settlement({ currency: 'USD' }), line())).toBe(false);
  });

  it('la DAM pagada sale de su cuenta, como cargo, y se cruza sola por su número de operación', () => {
    expect(isReady(declaration())).toBe(true);
    expect(isReady(declaration({ status: 'registered' }))).toBe(false);
    expect(fitsAccount(declaration(), line())).toBe(true);
    expect(fitsAccount(declaration({ accountId: 'acc-2' }), line())).toBe(false);
    const debit = line({ id: 'l-dam', amountCents: -30_000, description: 'PAGO SUNAT OP99887766' });
    expect(autoMatch([debit], [declaration()])).toEqual([
      expect.objectContaining({
        lineId: 'l-dam',
        matches: [expect.objectContaining({ type: 'customs_declaration', entityId: 'dam-1' })],
      }),
    ]);
  });

  it('busca las claves de 4 caracteres o más sin mirar símbolos', () => {
    expect(mentions(line({ description: 'ABONO', reference: 'lq 1' }), settlement({ keys: ['LQ-1'] }))).toBe(
      false,
    );
    expect(mentions(line({ description: 'ABONO', reference: 'op-0012-3456' }), payment())).toBe(true);
  });
});

describe('autoMatch', () => {
  it('cruza por número de operación, también con la comisión incluida', () => {
    const lines = [
      line({ id: 'l1', amountCents: -10_500 }),
      line({ id: 'l2', description: 'DEP DETRACCION 77881122', amountCents: -1_200 }),
    ];
    const result = autoMatch(lines, [payment({ feeCents: 500 }), detraction()]);
    expect(result).toEqual([
      {
        lineId: 'l1',
        matches: [
          { type: 'supplier_payment', entityId: 'pay-1', amountCents: -10_000, note: null },
          { type: 'bank_fee', entityId: null, amountCents: -500, note: 'Comisión de PG-000001' },
        ],
      },
      { lineId: 'l2', matches: [{ type: 'detraction', entityId: 'det-1', amountCents: -1_200, note: null }] },
    ]);
  });

  it('cruza por monto único dentro de la ventana de días', () => {
    const lines = [line({ id: 'l1', description: 'ABONO CULQI', date: '2026-12-09', amountCents: 50_000 })];
    expect(autoMatch(lines, [settlement()])).toEqual([
      {
        lineId: 'l1',
        matches: [{ type: 'psp_settlement', entityId: 'set-1', amountCents: 50_000, note: null }],
      },
    ]);
  });

  it('no cruza cuando hay dudas o el documento no está listo', () => {
    const twins = [
      line({ id: 'l1', description: 'CARGO', amountCents: -10_000 }),
      line({ id: 'l2', description: 'CARGO', amountCents: -10_000 }),
    ];
    expect(autoMatch(twins, [payment({ keys: [] })])).toEqual([]);
    expect(autoMatch([twins[0]!], [payment({ id: 'a', keys: [] }), payment({ id: 'b', keys: [] })])).toEqual(
      [],
    );
    expect(autoMatch([line({ date: '2026-12-20' })], [payment({ keys: [] })])).toEqual([]);
    expect(autoMatch([line()], [payment({ id: 'a' }), payment({ id: 'b' })])).toEqual([]);
    expect(autoMatch([line()], [payment({ status: 'approved' })])).toEqual([]);
    expect(autoMatch([line({ status: 'reconciled' })], [payment()])).toEqual([]);
    expect(autoMatch([line()], [payment({ date: null, keys: [] })])).toEqual([]);
  });
});

describe('rankCandidates', () => {
  it('pone primero el monto exacto, luego lo mencionado y lo más cercano', () => {
    const candidates = rankCandidates(line({ description: 'CARGO' }), [
      payment({ id: 'far', label: 'PG-3', date: '2026-11-20', keys: [] }),
      payment({ id: 'near', label: 'PG-2', amountCents: 9_000, date: '2026-12-05', keys: [] }),
      payment({ id: 'exact', label: 'PG-1', date: '2026-12-01', keys: [] }),
      payment({ id: 'undated', label: 'PG-4', amountCents: 8_000, date: null, keys: [] }),
      settlement(),
    ]);
    expect(candidates.map((candidate) => candidate.entity.id)).toEqual(['exact', 'far', 'near', 'undated']);
    expect(candidates[0]).toMatchObject({ exactAmount: true, mentioned: false, daysApart: 4 });
    expect(candidates[3]).toMatchObject({ daysApart: null });
  });
});
