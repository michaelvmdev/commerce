import { unwrap } from '@commerce/kernel';
import {
  agingBucket,
  allocateReceipt,
  blockingOffset,
  checkBancarizacion,
  CustomerReceipt,
  daysBetween,
  dunningKey,
  dunningMessage,
  type DunningStep,
  type OpenInstallment,
  paidStatus,
  planDunning,
  type ReceiptInput,
  validateCollectionAction,
} from './customer-collections';

const TODAY = '2027-02-10';
const CUSTOMER = '0193a1b2-c3d4-7e5f-8a6b-0000000000c1';

const input = (overrides: Partial<ReceiptInput> = {}): ReceiptInput => ({
  customerId: CUSTOMER,
  companyBankAccountId: null,
  medium: 'transfer',
  operationNumber: ' OP-123 ',
  receiptDate: '2027-02-09',
  amountCents: 50_000,
  notes: '  Pago de enero ',
  ...overrides,
});

const register = (overrides: Partial<ReceiptInput> = {}) =>
  CustomerReceipt.register({
    id: 'r1',
    number: 'COB-000001',
    receipt: input(overrides),
    createdByUserId: 'u1',
    today: TODAY,
  });

const open = (
  id: string,
  dueDate: string,
  balanceCents: number,
  invoiceNumber = 'F002-1',
): OpenInstallment => ({
  installmentId: id,
  receivableId: `rec-${invoiceNumber}`,
  invoiceNumber,
  installmentNumber: 1,
  dueDate,
  balanceCents,
  invoiceTotalCents: balanceCents,
});

describe('cobro de cliente', () => {
  it('registra con datos limpios y se identifica y aplica', () => {
    const receipt = unwrap(register({ customerId: null }));
    expect(receipt.snapshot()).toMatchObject({
      operationNumber: 'OP-123',
      notes: 'Pago de enero',
      appliedCents: 0,
    });
    expect(receipt.status).toBe('unidentified');
    expect(receipt.id).toBe('r1');
    expect(receipt.customerId).toBeNull();
    const before = receipt.apply([]);
    expect(!before.ok && before.error.code).toBe('receivables.receipt_unidentified');
    unwrap(receipt.identify(CUSTOMER));
    unwrap(receipt.identify(CUSTOMER));
    expect(receipt.version).toBe(1);
    const other = receipt.identify('otro');
    expect(!other.ok && other.error.code).toBe('receivables.receipt_identified');
    expect(receipt.status).toBe('identified');
    unwrap(receipt.apply([]));
    expect(receipt.version).toBe(1);
    unwrap(receipt.apply([{ installmentId: 'i1', receivableId: 'x', amountCents: 20_000 }]));
    expect(receipt.status).toBe('partially_applied');
    expect(receipt.availableCents).toBe(30_000);
    const over = receipt.apply([{ installmentId: 'i1', receivableId: 'x', amountCents: 30_001 }]);
    expect(!over.ok && over.error.code).toBe('receivables.amount_exceeds_receipt');
    unwrap(receipt.apply([{ installmentId: 'i2', receivableId: 'x', amountCents: 30_000 }]));
    expect(receipt.status).toBe('applied');
  });

  it('valida medio, monto, fecha, operación y notas', () => {
    const code = (overrides: Partial<ReceiptInput>) => {
      const result = register(overrides);
      return !result.ok && result.error.code;
    };
    expect(code({ medium: 'yape' })).toBe('receivables.invalid_medium');
    expect(code({ amountCents: 0 })).toBe('receivables.invalid_amount');
    expect(code({ amountCents: 1.5 })).toBe('receivables.invalid_amount');
    expect(code({ receiptDate: '2027-02-11' })).toBe('receivables.invalid_receipt_date');
    expect(code({ receiptDate: '2026-01-01' })).toBe('receivables.invalid_receipt_date');
    expect(code({ receiptDate: '10/02/2027' })).toBe('receivables.invalid_receipt_date');
    expect(code({ operationNumber: 'OP 1' })).toBe('receivables.invalid_operation_number');
    expect(code({ operationNumber: null })).toBe('receivables.operation_number_required');
    expect(code({ notes: 'x'.repeat(501) })).toBe('receivables.invalid_notes');
    const cash = unwrap(register({ medium: 'cash', operationNumber: '  ', notes: null }));
    expect(cash.snapshot()).toMatchObject({ operationNumber: null, notes: null });
  });
});

describe('aplicación a cuotas', () => {
  const installments = [
    open('b', '2027-02-01', 30_000, 'F002-2'),
    open('a', '2027-01-15', 10_000),
    open('c', '2027-03-01', 5_000),
  ];

  it('sin indicar: la más antigua primero y lo que sobra queda en el cobro', () => {
    expect(
      unwrap(allocateReceipt(35_000, installments, null)).map((a) => [a.installmentId, a.amountCents]),
    ).toEqual([
      ['a', 10_000],
      ['b', 25_000],
    ]);
    expect(
      unwrap(allocateReceipt(100_000, [...installments, open('z', '2027-04-01', 0)], null)),
    ).toHaveLength(3);
    expect(unwrap(allocateReceipt(0, installments, null))).toEqual([]);
    const tie = [open('y', '2027-01-15', 100, 'F002-9'), open('x', '2027-01-15', 100, 'F002-3')];
    expect(unwrap(allocateReceipt(100, tie, null))[0]!.installmentId).toBe('x');
    const sameInvoice = [
      { ...open('k2', '2027-01-15', 100), installmentNumber: 2 },
      { ...open('k1', '2027-01-15', 100), installmentNumber: 1 },
    ];
    expect(unwrap(allocateReceipt(100, sameInvoice, null))[0]!.installmentId).toBe('k1');
  });

  it('las cuotas indicadas: del cliente, sin repetir, hasta su saldo y lo disponible', () => {
    expect(
      unwrap(allocateReceipt(20_000, installments, [{ installmentId: 'c', amountCents: 5_000 }])),
    ).toEqual([{ installmentId: 'c', receivableId: 'rec-F002-1', amountCents: 5_000 }]);
    const code = (available: number, requested: { installmentId: string; amountCents: number }[]) => {
      const result = allocateReceipt(available, installments, requested);
      return !result.ok && result.error.code;
    };
    expect(code(20_000, [{ installmentId: 'x', amountCents: 1 }])).toBe('receivables.installment_not_open');
    expect(
      code(20_000, [
        { installmentId: 'a', amountCents: 1 },
        { installmentId: 'a', amountCents: 1 },
      ]),
    ).toBe('receivables.installment_not_open');
    expect(code(20_000, [{ installmentId: 'a', amountCents: 10_001 }])).toBe(
      'receivables.amount_exceeds_balance',
    );
    expect(code(20_000, [{ installmentId: 'a', amountCents: 0 }])).toBe('receivables.amount_exceeds_balance');
    expect(code(9_000, [{ installmentId: 'a', amountCents: 10_000 }])).toBe(
      'receivables.amount_exceeds_receipt',
    );
  });

  it('bancarización y estado por lo pagado', () => {
    expect(checkBancarizacion('transfer', 10_000_000, [], null).ok).toBe(true);
    expect(checkBancarizacion('cash', 10_000, [50_000], 200_000).ok).toBe(true);
    expect(checkBancarizacion('cash', 10_000, [], null).ok).toBe(false);
    expect(checkBancarizacion('cash', 200_000, [], 200_000).ok).toBe(false);
    const big = checkBancarizacion('cash', 10_000, [250_000], 200_000);
    expect(!big.ok && big.error.code).toBe('receivables.bancarizacion_required');
    expect([paidStatus(100, 0), paidStatus(100, 40), paidStatus(100, 100)]).toEqual([
      'open',
      'partially_paid',
      'paid',
    ]);
  });
});

describe('secuencia de cobranza', () => {
  const step = (
    id: string,
    offsetDays: number,
    action: string,
    channel = 'email',
    blocksCredit = false,
  ): DunningStep => ({
    id,
    offsetDays,
    action,
    channel,
    blocksCredit,
  });
  const steps = [
    step('s-3', -3, 'reminder'),
    step('s0', 0, 'notice'),
    step('s7', 7, 'notice'),
    step('s7c', 7, 'call', 'phone'),
    step('s15', 15, 'block_credit', 'email', true),
    step('s30', 30, 'formal_letter', 'email', true),
  ];
  const candidate = (receivableId: string, oldestDueDate: string, customerId = CUSTOMER) => ({
    receivableId,
    customerId,
    oldestDueDate,
  });

  it('el último tramo que corresponde, solo por correo y una vez; los que bloquean retienen', () => {
    const plan = planDunning(
      steps,
      [
        candidate('r-future', '2027-03-01'),
        candidate('r-soon', '2027-02-12'),
        candidate('r-7', '2027-02-02', 'c2'),
        candidate('r-16', '2027-01-25', 'c3'),
        candidate('r-40', '2027-01-01', 'c3'),
      ],
      new Set([dunningKey('r-40', 's30')]),
      TODAY,
    );
    expect(plan.actions.map((a) => [a.receivableId, a.step.id, a.daysFromDue])).toEqual([
      ['r-soon', 's-3', -2],
      ['r-7', 's7', 8],
      ['r-16', 's15', 16],
    ]);
    expect(plan.holds).toEqual(['c3']);
    expect(blockingOffset(steps)).toBe(15);
    expect(blockingOffset(steps.slice(0, 3))).toBeNull();
  });

  it('el correo cambia por tramo y escapa el HTML', () => {
    const letter = (daysFromDue: number, action = 'notice') =>
      dunningMessage({
        customerName: 'Andina <SAC>',
        invoiceNumber: 'F002-1',
        dueDate: '2027-01-15',
        balanceCents: 1_234_567,
        daysFromDue,
        action,
      });
    expect(letter(-3).subject).toBe('Recordatorio: la factura F002-1 vence el 2027-01-15');
    expect(letter(-3).text).toContain('S/ 12,345.67');
    expect(letter(0).subject).toBe('Hoy vence la factura F002-1');
    expect(letter(8).subject).toBe('La factura F002-1 está vencida hace 8 días');
    expect(letter(16, 'block_credit').text).toContain('línea de crédito queda suspendida');
    expect(letter(31, 'formal_letter').subject).toBe(
      'Carta de cobranza: factura F002-1 vencida hace 31 días',
    );
    expect(letter(8).html).toContain('Andina &#60;SAC&#62;');
  });
});

describe('gestiones y antigüedad', () => {
  const action = (overrides: Partial<Parameters<typeof validateCollectionAction>[0]> = {}) =>
    validateCollectionAction(
      {
        action: 'call',
        contactName: ' Rosa ',
        result: ' Pagará el viernes ',
        promiseDate: null,
        promiseAmountCents: null,
        ...overrides,
      },
      50_000,
      TODAY,
    );

  it('valida y normaliza la gestión y la promesa de pago', () => {
    expect(unwrap(action())).toEqual({
      action: 'call',
      channel: 'phone',
      contactName: 'Rosa',
      result: 'Pagará el viernes',
      promiseDate: null,
      promiseAmountCents: null,
    });
    expect(
      unwrap(
        action({ action: 'note', contactName: null, promiseDate: '2027-02-12', promiseAmountCents: 50_000 }),
      ),
    ).toMatchObject({
      channel: 'internal',
      contactName: null,
      promiseDate: '2027-02-12',
    });
    const code = (overrides: Parameters<typeof action>[0]) => {
      const result = action(overrides);
      return !result.ok && result.error.code;
    };
    expect(code({ action: 'sms' })).toBe('receivables.invalid_collection_action');
    expect(code({ result: 'ok' })).toBe('receivables.invalid_collection_action');
    expect(code({ contactName: 'x'.repeat(161) })).toBe('receivables.invalid_collection_action');
    expect(code({ promiseDate: '2027-02-12' })).toBe('receivables.invalid_promise');
    expect(code({ promiseDate: '2027-02-09', promiseAmountCents: 1 })).toBe('receivables.invalid_promise');
    expect(code({ promiseDate: '2027-12-31', promiseAmountCents: 1 })).toBe('receivables.invalid_promise');
    expect(code({ promiseDate: '2027-02-12', promiseAmountCents: 50_001 })).toBe(
      'receivables.invalid_promise',
    );
    expect(code({ promiseDate: '2027-02-12', promiseAmountCents: 0 })).toBe('receivables.invalid_promise');
  });

  it('tramos de antigüedad y días entre fechas', () => {
    expect(daysBetween('2027-02-01', TODAY)).toBe(9);
    expect(
      ['2027-02-10', '2027-02-01', '2027-01-01', '2026-12-10', '2026-11-01'].map((d) =>
        agingBucket(d, TODAY),
      ),
    ).toEqual(['current', 'd1_30', 'd31_60', 'd61_90', 'over_90']);
  });
});
