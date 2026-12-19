import { paymentStatusOf } from '../../payables/domain/supplier-invoice';
import { changeCompanyBankAccount, newCompanyBankAccount } from './company-bank-account';
import {
  type CreateBatchInput,
  type ExecutionContext,
  type InstallmentCandidate,
  type InstallmentState,
  PaymentBatch,
} from './payment-batch';

const NOW = new Date('2026-12-15T15:00:00Z');
const TODAY = '2026-12-15';

function candidate(overrides: Partial<InstallmentCandidate> = {}): InstallmentCandidate {
  return {
    installmentId: 'i-1',
    payableId: 'p-1',
    invoiceId: 'inv-1',
    invoiceNumber: 'F001-1',
    invoiceTotalCents: 50_000,
    supplierId: 's-1',
    supplierName: 'Textiles SAC',
    supplierActive: true,
    currency: 'PEN',
    status: 'open',
    balanceCents: 50_000,
    reservedCents: 0,
    supplierAccountId: 'sa-1',
    ...overrides,
  };
}

function input(overrides: Partial<CreateBatchInput> = {}): CreateBatchInput {
  let counter = 0;
  const candidates = [
    candidate(),
    candidate({ installmentId: 'i-2', payableId: 'p-2', invoiceNumber: 'F001-2', balanceCents: 30_000 }),
    candidate({
      installmentId: 'i-3',
      payableId: 'p-3',
      invoiceNumber: 'E001-9',
      supplierId: 's-2',
      supplierName: 'Servicios SRL',
      supplierAccountId: 'sa-2',
      balanceCents: 10_000,
      invoiceTotalCents: 10_000,
    }),
  ];
  return {
    id: 'b-1',
    number: 'LP-000001',
    paymentNumbers: ['PG-000001', 'PG-000002'],
    newId: () => `id-${(counter += 1)}`,
    sourceAccount: { id: 'acc-1', currency: 'PEN', kind: 'current', isActive: true },
    scheduledDate: TODAY,
    notes: ' Pagos de diciembre ',
    lines: [
      { installmentId: 'i-1', amountCents: null },
      { installmentId: 'i-2', amountCents: 10_000 },
      { installmentId: 'i-3', amountCents: null },
    ],
    candidates: new Map(candidates.map((c) => [c.installmentId, c])),
    preparedBy: 'u-1',
    today: TODAY,
    now: NOW,
    ...overrides,
  };
}

function created(overrides: Partial<CreateBatchInput> = {}): PaymentBatch {
  const result = PaymentBatch.create(input(overrides));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function approved(): PaymentBatch {
  const batch = created();
  batch.submit();
  batch.linkApproval('req-1');
  batch.approvalClosed('req-1', 'approved', null, NOW);
  return batch;
}

function context(
  states: Record<string, InstallmentState> = {},
  threshold: number | null = 200_000,
): ExecutionContext {
  const all: Record<string, InstallmentState> = {
    'i-1': { status: 'open', balanceCents: 50_000 },
    'i-2': { status: 'partially_paid', balanceCents: 30_000 },
    'i-3': { status: 'open', balanceCents: 10_000 },
    ...states,
  };
  return {
    today: TODAY,
    installments: new Map(Object.entries(all)),
    bancarizationThresholdCents: threshold,
    now: NOW,
  };
}

const transfer = {
  paymentDate: TODAY,
  medium: 'transfer',
  operationNumber: 'OP-123',
  bankFeeCents: 0,
  exchangeRate: null,
};

describe('PaymentBatch.create', () => {
  it('agrupa las cuotas por proveedor en un pago cada uno', () => {
    const props = created().toProps();
    expect(props).toMatchObject({
      status: 'draft',
      currency: 'PEN',
      totalCents: 70_000,
      notes: 'Pagos de diciembre',
      version: 0,
      sourceAccountId: 'acc-1',
    });
    expect(props.payments).toEqual([
      expect.objectContaining({
        number: 'PG-000001',
        supplierId: 's-1',
        supplierAccountId: 'sa-1',
        amountCents: 60_000,
        status: 'draft',
        allocations: [
          expect.objectContaining({ installmentId: 'i-1', amountCents: 50_000 }),
          expect.objectContaining({ installmentId: 'i-2', amountCents: 10_000 }),
        ],
      }),
      expect.objectContaining({ number: 'PG-000002', supplierId: 's-2', amountCents: 10_000 }),
    ]);
  });

  it.each([
    [
      { sourceAccount: { id: 'a', currency: 'PEN', kind: 'detraction' as const, isActive: true } },
      'treasury.invalid_source_account',
    ],
    [
      { sourceAccount: { id: 'a', currency: 'PEN', kind: 'current' as const, isActive: false } },
      'treasury.invalid_source_account',
    ],
    [
      { sourceAccount: { id: 'a', currency: 'EUR', kind: 'current' as const, isActive: true } },
      'treasury.invalid_source_account',
    ],
    [{ scheduledDate: '2026-12-14' }, 'treasury.invalid_scheduled_date'],
    [{ notes: 'x'.repeat(501) }, 'treasury.invalid_notes'],
    [{ lines: [] }, 'treasury.invalid_lines'],
    [
      {
        lines: [
          { installmentId: 'i-1', amountCents: null },
          { installmentId: 'i-1', amountCents: 1 },
        ],
      },
      'treasury.duplicate_installment',
    ],
    [{ lines: [{ installmentId: 'nope', amountCents: null }] }, 'treasury.installment_not_found'],
    [{ lines: [{ installmentId: 'i-1', amountCents: 50_001 }] }, 'treasury.amount_exceeds_balance'],
    [{ lines: [{ installmentId: 'i-1', amountCents: 0 }] }, 'treasury.amount_exceeds_balance'],
    [{ lines: [{ installmentId: 'i-1', amountCents: 1.5 }] }, 'treasury.amount_exceeds_balance'],
  ])('rechaza %o', (overrides, code) => {
    const result = PaymentBatch.create(input(overrides));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(code);
  });

  it.each([
    [{ currency: 'USD' }, 'treasury.currency_mismatch'],
    [{ status: 'on_hold' }, 'treasury.installment_not_payable'],
    [{ supplierActive: false }, 'treasury.supplier_not_active'],
    [{ supplierAccountId: null }, 'treasury.supplier_account_missing'],
    [{ reservedCents: 50_000 }, 'treasury.amount_exceeds_balance'],
  ])('rechaza la cuota %o', (overrides, code) => {
    const c = candidate(overrides);
    const result = PaymentBatch.create(
      input({ candidates: new Map([['i-1', c]]), lines: [{ installmentId: 'i-1', amountCents: null }] }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(code);
  });

  it('exige un número de pago por proveedor', () => {
    expect(() => PaymentBatch.create(input({ paymentNumbers: ['PG-1'] }))).toThrow('Faltan números');
  });

  it('limita el lote a 200 cuotas', () => {
    const lines = Array.from({ length: 201 }, (_, i) => ({ installmentId: `x-${i}`, amountCents: null }));
    const result = PaymentBatch.create(input({ lines }));
    expect(!result.ok && result.error.code).toBe('treasury.invalid_lines');
  });
});

describe('PaymentBatch aprobación', () => {
  it('pasa por aprobación y aprueba sus pagos', () => {
    const batch = created();
    expect(batch.submit().ok).toBe(true);
    expect(batch.toProps()).toMatchObject({ status: 'pending_approval', version: 1 });
    batch.linkApproval('req-1');
    expect(batch.approvalClosed('otra', 'approved', null, NOW)).toBe(false);
    expect(batch.approvalClosed('req-1', 'approved', null, NOW)).toBe(true);
    expect(batch.toProps()).toMatchObject({ status: 'approved', approvedAt: NOW, version: 2 });
    expect(batch.toProps().payments.every((p) => p.status === 'approved')).toBe(true);
    expect(batch.approvalClosed('req-1', 'approved', null, NOW)).toBe(false);
  });

  it('rechazado o retirado vuelve a borrador con el motivo y se puede reenviar', () => {
    const batch = created();
    batch.submit();
    batch.linkApproval('req-1');
    batch.approvalClosed('req-1', 'rejected', 'Falta caja', NOW);
    expect(batch.toProps()).toMatchObject({ status: 'draft', statusReason: 'Rechazado: Falta caja' });
    batch.submit();
    expect(batch.toProps().statusReason).toBeNull();
    batch.linkApproval('req-2');
    batch.approvalClosed('req-2', 'cancelled', null, NOW);
    expect(batch.toProps()).toMatchObject({ status: 'draft', statusReason: 'Solicitud retirada' });
    batch.submit();
    batch.linkApproval('req-3');
    batch.approvalClosed('req-3', 'rejected', null, NOW);
    expect(batch.toProps().statusReason).toBe('Rechazado: sin comentario');
  });

  it('solo se envía un borrador', () => {
    const batch = approved();
    expect(!batch.submit().ok && batch.submit()).toMatchObject({
      error: { code: 'treasury.invalid_batch_status' },
    });
  });
});

describe('PaymentBatch.cancel', () => {
  it('anula un borrador o un aprobado y anula sus pagos', () => {
    const batch = approved();
    expect(batch.cancel('Se pagará el lunes', NOW).ok).toBe(true);
    expect(batch.toProps()).toMatchObject({
      status: 'cancelled',
      statusReason: 'Se pagará el lunes',
      cancelledAt: NOW,
    });
    expect(batch.toProps().payments.every((p) => p.status === 'voided')).toBe(true);
    expect(batch.cancel('Otra vez', NOW)).toMatchObject({ error: { code: 'treasury.invalid_batch_status' } });
  });

  it('pide motivo y no anula uno por aprobar', () => {
    const batch = created();
    expect(batch.cancel('no', NOW)).toMatchObject({ error: { code: 'treasury.invalid_reason' } });
    batch.submit();
    expect(batch.cancel('Ya no va', NOW)).toMatchObject({ error: { code: 'treasury.approval_pending' } });
  });
});

describe('PaymentBatch ejecución', () => {
  it('registra cada pago y completa el lote', () => {
    const batch = approved();
    const [first, second] = batch.toProps().payments;
    expect(batch.registerExecution(first!.id, { ...transfer, bankFeeCents: 500 }, context()).ok).toBe(true);
    expect(batch.toProps()).toMatchObject({ status: 'executing', executedAt: null, version: 3 });
    expect(batch.payment(first!.id)).toMatchObject({
      status: 'sent',
      medium: 'transfer',
      operationNumber: 'OP-123',
      paymentDate: TODAY,
      bankFeeCents: 500,
      exchangeRate: null,
      sentAt: NOW,
    });
    expect(batch.registerFailure(second!.id, 'Cuenta cerrada', NOW).ok).toBe(true);
    expect(batch.toProps()).toMatchObject({ status: 'completed', executedAt: NOW });
    expect(batch.payment(second!.id)).toMatchObject({ status: 'failed', failureReason: 'Cuenta cerrada' });
    expect(batch.registerFailure(second!.id, 'Otra', NOW)).toMatchObject({
      error: { code: 'treasury.invalid_batch_status' },
    });
  });

  it('en efectivo solo bajo el umbral de bancarización', () => {
    const batch = approved();
    const [first, second] = batch.toProps().payments;
    const cash = { ...transfer, medium: 'cash', operationNumber: null };
    expect(batch.registerExecution(first!.id, cash, context({}, 40_000))).toMatchObject({
      error: { code: 'treasury.bancarizacion_required' },
    });
    expect(batch.registerExecution(second!.id, cash, context({}, null))).toMatchObject({
      error: { code: 'treasury.bancarizacion_required' },
    });
    expect(batch.registerExecution(second!.id, cash, context()).ok).toBe(true);
    expect(batch.payment(second!.id)).toMatchObject({ medium: 'cash', operationNumber: null });
  });

  it('guarda el tipo de cambio solo en dólares', () => {
    const usd = (c: InstallmentCandidate) => ({ ...c, currency: 'USD' });
    const base = input();
    const batch = created({
      sourceAccount: { id: 'acc-2', currency: 'USD', kind: 'savings', isActive: true },
      candidates: new Map([...base.candidates].map(([k, c]) => [k, usd(c)])),
    });
    batch.submit();
    batch.linkApproval('r');
    batch.approvalClosed('r', 'approved', null, NOW);
    const id = batch.toProps().payments[0]!.id;
    batch.registerExecution(id, { ...transfer, exchangeRate: '3.750000' }, context());
    expect(batch.payment(id)?.exchangeRate).toBe('3.750000');
  });

  it.each([
    [{ paymentDate: '2026-12-16' }, 'treasury.invalid_payment_date'],
    [{ paymentDate: '2026-12-14' }, 'treasury.invalid_payment_date'],
    [{ medium: 'crypto' }, 'treasury.invalid_medium'],
    [{ operationNumber: null }, 'treasury.operation_number_required'],
    [{ operationNumber: 'con espacios' }, 'treasury.operation_number_required'],
    [{ bankFeeCents: -1 }, 'treasury.invalid_bank_fee'],
  ])('valida la ejecución %o', (overrides, code) => {
    const batch = approved();
    const id = batch.toProps().payments[0]!.id;
    expect(batch.registerExecution(id, { ...transfer, ...overrides }, context())).toMatchObject({
      error: { code },
    });
  });

  it('vuelve a revisar las cuotas al pagar', () => {
    const batch = approved();
    const id = batch.toProps().payments[0]!.id;
    expect(
      batch.registerExecution(id, transfer, context({ 'i-1': { status: 'on_hold', balanceCents: 50_000 } })),
    ).toMatchObject({
      error: { code: 'treasury.installment_not_payable' },
    });
    const missing = context();
    (missing.installments as Map<string, InstallmentState>).delete('i-2');
    expect(batch.registerExecution(id, transfer, missing)).toMatchObject({
      error: { code: 'treasury.installment_not_payable' },
    });
    expect(
      batch.registerExecution(id, transfer, context({ 'i-2': { status: 'open', balanceCents: 5_000 } })),
    ).toMatchObject({
      error: { code: 'treasury.amount_exceeds_balance' },
    });
  });

  it('pide un lote aprobado, un pago existente y abierto', () => {
    const draft = created();
    const id = draft.toProps().payments[0]!.id;
    expect(draft.registerExecution(id, transfer, context())).toMatchObject({
      error: { code: 'treasury.invalid_batch_status' },
    });
    const batch = approved();
    expect(batch.registerFailure('nope', 'motivo', NOW)).toMatchObject({
      error: { code: 'treasury.payment_not_found' },
    });
    const paymentId = batch.toProps().payments[0]!.id;
    expect(batch.registerFailure(paymentId, 'no', NOW)).toMatchObject({
      error: { code: 'treasury.invalid_reason' },
    });
    batch.registerExecution(paymentId, transfer, context());
    expect(batch.registerExecution(paymentId, transfer, context())).toMatchObject({
      error: { code: 'treasury.payment_closed' },
    });
  });

  it('restaura desde sus props', () => {
    const batch = approved();
    const copy = PaymentBatch.restore(batch.toProps());
    expect(copy.id).toBe('b-1');
    expect(copy.version).toBe(2);
  });
});

describe('cuentas bancarias de la empresa', () => {
  const base = {
    bankName: ' BCP ',
    kind: 'current',
    currency: 'PEN',
    accountNumber: '193-1234567-0-12',
    cci: '0021 9300 1234 5670 1234',
    accountingAccount: '1041',
  };

  it('crea y cambia una cuenta', () => {
    const created = newCompanyBankAccount('a-1', base);
    expect(created).toMatchObject({
      ok: true,
      value: { bankName: 'BCP', cci: '00219300123456701234', accountingAccount: '1041', isActive: true },
    });
    if (!created.ok) return;
    const changed = changeCompanyBankAccount(created.value, {
      bankName: 'Interbank',
      cci: null,
      accountingAccount: null,
      isActive: false,
    });
    expect(changed).toMatchObject({ ok: true, value: { bankName: 'Interbank', cci: null, isActive: false } });
    expect(
      changeCompanyBankAccount(created.value, {
        bankName: 'X',
        cci: null,
        accountingAccount: null,
        isActive: true,
      }),
    ).toMatchObject({ error: { code: 'treasury.invalid_bank_name' } });
  });

  it.each([
    [{ bankName: '' }, 'treasury.invalid_bank_name'],
    [{ cci: '123' }, 'treasury.invalid_cci'],
    [{ accountingAccount: '4011' }, 'treasury.invalid_accounting_account'],
    [{ kind: 'credit' }, 'treasury.invalid_account_kind'],
    [{ currency: 'EUR' }, 'treasury.invalid_currency'],
    [{ kind: 'detraction', currency: 'USD' }, 'treasury.invalid_currency'],
    [{ accountNumber: 'abc' }, 'treasury.invalid_account_number'],
  ])('rechaza %o', (overrides, code) => {
    expect(newCompanyBankAccount('a', { ...base, ...overrides })).toMatchObject({ error: { code } });
  });
});

describe('paymentStatusOf', () => {
  it.each([
    [100, 0, false, 'open'],
    [100, 40, false, 'partially_paid'],
    [100, 100, false, 'paid'],
    [100, 100, true, 'paid'],
    [100, 40, true, 'on_hold'],
  ] as const)('%i pagado %i retenida %s → %s', (amount, paid, held, status) => {
    expect(paymentStatusOf(amount, paid, held)).toBe(status);
  });
});
