import { type IsoDate } from '@commerce/peru';

import { type DeclarationInput, dutiesOf, payDeclaration, registerDeclaration } from './customs-declaration';
import {
  checkOrders,
  type FileOrderRef,
  ImportFile,
  type ImportFileDetails,
  readDetails,
} from './import-file';
import {
  allocateCosts,
  costFromInvoice,
  type CostInvoiceRef,
  largestRemainder,
  type ReceivedLine,
} from './landed-cost';

const NOW = new Date('2026-12-26T15:00:00Z');
const TODAY = '2026-12-26' as IsoDate;

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? 'ok' : result.error!.code);

const order = (overrides: Partial<FileOrderRef> = {}): FileOrderRef => ({
  id: 'po-1',
  number: 'OC-000001',
  supplierId: 'sup-ext',
  warehouseId: 'w-1',
  status: 'sent',
  incoterm: 'FOB',
  importFileId: null,
  ...overrides,
});

const details = (overrides: Partial<ImportFileDetails> = {}): ImportFileDetails => ({
  incoterm: null,
  transportMode: 'sea',
  transportDocument: 'MAEU123456789',
  originCountry: 'cn',
  expectedArrival: '2027-02-15',
  notes: null,
  ...overrides,
});

const supplier = { id: 'sup-ext', country: 'CN', status: 'active' };

const openFile = (orders: FileOrderRef[] = [order()]) =>
  ImportFile.open({
    id: 'f-1',
    number: 'IMP-000001',
    supplier,
    orderIds: orders.map((o) => o.id),
    orders,
    details: details(),
    createdBy: 'u-1',
    now: NOW,
  });

describe('ImportFile', () => {
  it('abre el expediente con el almacén de las OC y el incoterm que traen', () => {
    const file = openFile();
    expect(file.ok && file.value.toProps()).toMatchObject({
      status: 'open',
      warehouseId: 'w-1',
      incoterm: 'FOB',
      originCountry: 'CN',
      orderIds: ['po-1'],
      version: 0,
    });
  });

  it('solo importa de un proveedor del exterior y activo', () => {
    const base = {
      id: 'f-1',
      number: 'IMP-000001',
      orderIds: ['po-1'],
      orders: [order()],
      createdBy: 'u-1',
      now: NOW,
    };
    expect(
      codeOf(ImportFile.open({ ...base, supplier: { ...supplier, country: 'PE' }, details: details() })),
    ).toBe('customs.supplier_not_foreign');
    expect(
      codeOf(ImportFile.open({ ...base, supplier: { ...supplier, status: 'blocked' }, details: details() })),
    ).toBe('customs.supplier_not_active');
  });

  it('valida las OC: del proveedor, vigentes, libres y al mismo almacén', () => {
    expect(codeOf(checkOrders('f-1', 'sup-ext', [], []))).toBe('customs.invalid_orders');
    expect(codeOf(checkOrders('f-1', 'sup-ext', ['po-x'], [order()]))).toBe('customs.order_mismatch');
    expect(codeOf(checkOrders('f-1', 'sup-ext', ['po-1'], [order({ supplierId: 'otro' })]))).toBe(
      'customs.order_mismatch',
    );
    expect(codeOf(checkOrders('f-1', 'sup-ext', ['po-1'], [order({ status: 'draft' })]))).toBe(
      'customs.order_not_eligible',
    );
    expect(codeOf(checkOrders('f-1', 'sup-ext', ['po-1'], [order({ importFileId: 'f-2' })]))).toBe(
      'customs.order_in_other_file',
    );
    expect(checkOrders('f-1', 'sup-ext', ['po-1'], [order({ importFileId: 'f-1' })]).ok).toBe(true);
    expect(
      codeOf(
        checkOrders('f-1', 'sup-ext', ['po-1', 'po-2'], [order(), order({ id: 'po-2', warehouseId: 'w-2' })]),
      ),
    ).toBe('customs.orders_other_warehouse');
    const twice = checkOrders('f-1', 'sup-ext', ['po-1', 'po-1'], [order()]);
    expect(twice.ok && twice.value.orderIds).toEqual(['po-1']);
  });

  it('valida los datos del transporte', () => {
    expect(codeOf(readDetails(details({ incoterm: 'XYZ' }), []))).toBe('customs.invalid_incoterm');
    expect(codeOf(readDetails(details({ transportMode: 'rail' }), []))).toBe('customs.invalid_transport');
    expect(codeOf(readDetails(details({ transportDocument: '¿?' }), []))).toBe(
      'customs.invalid_transport_document',
    );
    expect(codeOf(readDetails(details({ originCountry: 'CHN' }), []))).toBe('customs.invalid_country');
    expect(codeOf(readDetails(details({ expectedArrival: '2027-02-30' }), []))).toBe('customs.invalid_date');
    expect(codeOf(readDetails(details({ notes: 'x'.repeat(501) }), []))).toBe('customs.invalid_text');
    const mixed = readDetails(details(), [order(), order({ id: 'po-2', incoterm: 'CIF' })]);
    expect(mixed.ok && mixed.value.incoterm).toBeNull();
    const given = readDetails(details({ incoterm: 'cif', transportDocument: ' ', notes: ' hola ' }), [
      order(),
    ]);
    expect(given.ok && given.value).toMatchObject({
      incoterm: 'CIF',
      transportDocument: null,
      notes: 'hola',
    });
  });

  it('edita las OC solo antes de liquidar', () => {
    const opened = openFile();
    if (!opened.ok) throw new Error('no abrió');
    const file = opened.value;
    const orders = [order(), order({ id: 'po-2' })];
    expect(file.update({ details: details(), orderIds: ['po-1', 'po-2'], orders }).ok).toBe(true);
    expect(file.toProps()).toMatchObject({ orderIds: ['po-1', 'po-2'], version: 1 });
    expect(file.markLiquidated().ok).toBe(true);
    expect(codeOf(file.update({ details: details(), orderIds: ['po-1'], orders }))).toBe(
      'customs.file_liquidated',
    );
    // Las mismas OC (otro orden) no cuentan como cambio.
    expect(file.update({ details: details({ notes: 'llegó' }), orderIds: ['po-2', 'po-1'], orders }).ok).toBe(
      true,
    );
    expect(file.toProps()).toMatchObject({ status: 'liquidated', notes: 'llegó' });
    expect(file.ensureAcceptsCosts().ok).toBe(true);
  });

  it('anula sin DAM pagada ni liquidaciones, con motivo, y libera las OC', () => {
    const opened = openFile();
    if (!opened.ok) throw new Error('no abrió');
    const file = opened.value;
    expect(codeOf(file.cancel({ reason: 'x', hasPaidDeclaration: false, now: NOW }))).toBe(
      'customs.reason_required',
    );
    expect(codeOf(file.cancel({ reason: 'Proveedor no despachó', hasPaidDeclaration: true, now: NOW }))).toBe(
      'customs.declaration_paid',
    );
    expect(file.cancel({ reason: 'Proveedor no despachó', hasPaidDeclaration: false, now: NOW }).ok).toBe(
      true,
    );
    expect(file.toProps()).toMatchObject({
      status: 'cancelled',
      orderIds: [],
      cancelReason: 'Proveedor no despachó',
    });
    expect(codeOf(file.update({ details: details(), orderIds: null, orders: [] }))).toBe(
      'customs.invalid_file_status',
    );
    expect(codeOf(file.ensureAcceptsCosts())).toBe('customs.invalid_file_status');
    expect(codeOf(file.markLiquidated())).toBe('customs.invalid_file_status');
    expect(codeOf(file.cancel({ reason: 'otra vez', hasPaidDeclaration: false, now: NOW }))).toBe(
      'customs.invalid_file_status',
    );
  });
});

const damInput = (overrides: Partial<DeclarationInput> = {}): DeclarationInput => ({
  number: '118-2026-10-012345',
  declaredOn: '2026-12-20',
  customsAgentSupplierId: null,
  exchangeRate: '3.745',
  fobUsdCents: 1_000_000,
  freightUsdCents: 120_000,
  insuranceUsdCents: 15_000,
  adValoremCents: 255_000,
  iscCents: 0,
  igvCents: 720_000,
  ipmCents: 90_000,
  perceptionCents: 170_000,
  feesCents: 12_000,
  otherCents: 0,
  ...overrides,
});

const register = (overrides: Partial<DeclarationInput> = {}) =>
  registerDeclaration({
    id: 'd-1',
    importFileId: 'f-1',
    data: damInput(overrides),
    today: TODAY,
    createdBy: 'u-1',
    now: NOW,
  });

describe('DAM', () => {
  it('registra la DAM con su total y los derechos que van al costo', () => {
    const dam = register();
    expect(dam.ok && dam.value).toMatchObject({
      exchangeRate: '3.745000',
      totalCents: 255_000 + 720_000 + 90_000 + 170_000 + 12_000,
      status: 'registered',
    });
    expect(dam.ok && dutiesOf(dam.value)).toBe(267_000);
  });

  it('valida número, fecha, tipo de cambio y montos', () => {
    expect(codeOf(register({ number: '118-26-10-1' }))).toBe('customs.invalid_declaration');
    expect(codeOf(register({ declaredOn: '2026-12-27' }))).toBe('customs.invalid_declaration');
    expect(codeOf(register({ exchangeRate: '0' }))).toBe('customs.invalid_declaration');
    expect(codeOf(register({ igvCents: -1 }))).toBe('customs.invalid_declaration');
    expect(codeOf(register({ fobUsdCents: 0 }))).toBe('customs.invalid_declaration');
    expect(
      codeOf(register({ adValoremCents: 0, igvCents: 0, ipmCents: 0, perceptionCents: 0, feesCents: 0 })),
    ).toBe('customs.invalid_declaration');
  });

  it('paga en soles desde una cuenta activa de la empresa, una sola vez', () => {
    const dam = register();
    if (!dam.ok) throw new Error('no registró');
    const account = { id: 'cba-1', isActive: true, type: 'current', currency: 'PEN' };
    const pay = (paidOn: string, acc = account, operationNumber = 'OP-991') =>
      payDeclaration(dam.value, { paidOn, account: acc, operationNumber }, TODAY, 'u-2');
    expect(codeOf(pay('2026-12-19'))).toBe('customs.invalid_payment_date');
    expect(codeOf(pay('2026-12-27'))).toBe('customs.invalid_payment_date');
    expect(codeOf(pay('2026-12-22', { ...account, currency: 'USD' }))).toBe('customs.invalid_bank_account');
    expect(codeOf(pay('2026-12-22', { ...account, type: 'detraction' }))).toBe(
      'customs.invalid_bank_account',
    );
    expect(codeOf(pay('2026-12-22', { ...account, isActive: false }))).toBe('customs.invalid_bank_account');
    expect(codeOf(pay('2026-12-22', account, ' '))).toBe('customs.operation_number_required');
    const paid = pay('2026-12-22');
    expect(paid.ok && paid.value).toMatchObject({
      status: 'paid',
      paidOn: '2026-12-22',
      companyBankAccountId: 'cba-1',
      operationNumber: 'OP-991',
      paidBy: 'u-2',
      version: 1,
    });
    if (!paid.ok) return;
    expect(
      codeOf(
        payDeclaration(paid.value, { paidOn: '2026-12-22', account, operationNumber: 'X' }, TODAY, 'u-2'),
      ),
    ).toBe('customs.declaration_paid');
  });
});

const invoice = (overrides: Partial<CostInvoiceRef> = {}): CostInvoiceRef => ({
  id: 'si-1',
  number: 'EXT-INV-42',
  status: 'validated',
  approval: 'approved',
  currency: 'USD',
  exchangeRate: '3.750000',
  costBaseCents: 80_000,
  usedCents: 0,
  ...overrides,
});

const cost = (overrides: Partial<Parameters<typeof costFromInvoice>[0]> = {}) =>
  costFromInvoice({
    id: 'c-1',
    importFileId: 'f-1',
    concept: 'freight',
    description: 'Flete marítimo Shanghái-Callao',
    basis: 'weight',
    amountCents: null,
    invoice: invoice(),
    createdBy: 'u-1',
    now: NOW,
    ...overrides,
  });

describe('gastos', () => {
  it('toma de la factura lo que queda, con su equivalente en soles', () => {
    const all = cost();
    expect(all.ok && all.value).toMatchObject({
      currency: 'USD',
      amountCents: 80_000,
      exchangeRate: '3.750000',
      amountPenCents: 300_000,
      supplierInvoiceId: 'si-1',
      customsDeclarationId: null,
    });
    const pen = cost({ invoice: invoice({ currency: 'PEN', exchangeRate: null }), amountCents: 5_000 });
    expect(pen.ok && pen.value).toMatchObject({ amountPenCents: 5_000, exchangeRate: null });
  });

  it('no supera lo que queda de la base ni toma facturas que no valen', () => {
    expect(codeOf(cost({ invoice: invoice({ usedCents: 70_000 }), amountCents: 20_000 }))).toBe(
      'customs.amount_exceeds_invoice',
    );
    expect(codeOf(cost({ invoice: invoice({ usedCents: 80_000 }) }))).toBe('customs.amount_exceeds_invoice');
    expect(codeOf(cost({ invoice: invoice({ status: 'cancelled' }) }))).toBe('customs.invoice_not_valid');
    expect(codeOf(cost({ invoice: invoice({ approval: 'rejected' }) }))).toBe('customs.invoice_not_valid');
    expect(codeOf(cost({ invoice: invoice({ exchangeRate: null }) }))).toBe('customs.exchange_rate_missing');
    expect(codeOf(cost({ concept: 'customs_duties' }))).toBe('customs.invalid_concept');
    expect(codeOf(cost({ basis: 'volume' }))).toBe('customs.invalid_basis');
    expect(codeOf(cost({ description: 'x' }))).toBe('customs.invalid_description');
  });
});

const received = (overrides: Partial<ReceivedLine> = {}): ReceivedLine => ({
  variantId: 'v-1',
  sku: 'TOY-1',
  quantity: 100,
  valueCents: 300_000,
  unitWeightGrams: 500,
  ...overrides,
});

describe('reparto de gastos', () => {
  it('reparte por resto mayor: la suma cuadra al céntimo', () => {
    expect(largestRemainder(100, [1n, 1n, 1n])).toEqual([34, 33, 33]);
    expect(largestRemainder(10, [0n, 0n])).toEqual([0, 0]);
    expect(largestRemainder(7, [3n, 1n])).toEqual([5, 2]);
  });

  it('reparte cada gasto por su base', () => {
    const lines = [
      received(),
      received({ variantId: 'v-2', sku: 'TOY-2', quantity: 50, valueCents: 100_000, unitWeightGrams: 2_000 }),
    ];
    const result = allocateCosts(lines, [
      { id: 'value', amountPenCents: 40_000, basis: 'value' },
      { id: 'weight', amountPenCents: 30_000, basis: 'weight' },
      { id: 'units', amountPenCents: 3_000, basis: 'quantity' },
    ]);
    expect(result.ok && result.value).toEqual([
      {
        variantId: 'v-1',
        quantity: 100,
        valueCents: 300_000,
        weightGrams: 50_000,
        allocatedCents: 30_000 + 10_000 + 2_000,
        allocations: [
          { costId: 'value', cents: 30_000 },
          { costId: 'weight', cents: 10_000 },
          { costId: 'units', cents: 2_000 },
        ],
      },
      {
        variantId: 'v-2',
        quantity: 50,
        valueCents: 100_000,
        weightGrams: 100_000,
        allocatedCents: 10_000 + 20_000 + 1_000,
        allocations: [
          { costId: 'value', cents: 10_000 },
          { costId: 'weight', cents: 20_000 },
          { costId: 'units', cents: 1_000 },
        ],
      },
    ]);
  });

  it('exige lo recibido, gastos, peso y una base', () => {
    const anyCost = [{ id: 'c', amountPenCents: 100, basis: 'value' as const }];
    expect(codeOf(allocateCosts([], anyCost))).toBe('customs.nothing_received');
    expect(codeOf(allocateCosts([received()], []))).toBe('customs.nothing_to_liquidate');
    const noWeight = allocateCosts(
      [received({ unitWeightGrams: null })],
      [{ ...anyCost[0]!, basis: 'weight' }],
    );
    expect(codeOf(noWeight)).toBe('customs.weight_missing');
    expect(codeOf(allocateCosts([received({ valueCents: 0 })], anyCost))).toBe('customs.zero_basis');
    const withoutWeight = allocateCosts([received({ unitWeightGrams: null })], anyCost);
    expect(withoutWeight.ok && withoutWeight.value[0]?.weightGrams).toBeNull();
  });
});
