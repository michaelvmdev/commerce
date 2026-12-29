import { describe, expect, it } from 'vitest';
import {
  type ImportFile,
  costFields,
  declarationFields,
  fileFields,
  liquidationBlocker,
  paymentFields,
} from './customs';

const file = (patch: Partial<ImportFile> = {}): ImportFile =>
  ({
    status: 'open',
    ordersClosed: true,
    incoterm: 'FOB',
    transportMode: 'air',
    transportDocument: null,
    originCountry: 'CN',
    expectedArrival: null,
    notes: null,
    orders: [{ id: 'o-1', number: 'OC-000001' }],
    costs: [{ id: 'c-1', liquidation: null }],
    ...patch,
  }) as ImportFile;

describe('fileFields', () => {
  it('asks for the supplier and orders when opening', () => {
    const fields = fileFields({ suppliers: [{ value: 's-1', label: 'Shenzhen' }], orders: [] });
    expect(fields.slice(0, 2).map((field) => field.name)).toEqual(['supplierId', 'purchaseOrderIds']);
    expect(fields.find((field) => field.name === 'purchaseOrderIds')?.required).toBe(true);
  });

  it('keeps the own orders first when editing and hides them once liquidated', () => {
    const editing = fileFields({
      suppliers: [],
      orders: [
        { value: 'o-1', label: 'OC-000001 · otra etiqueta' },
        { value: 'o-2', label: 'OC-000002' },
      ],
      file: file(),
    });
    expect(editing.map((field) => field.name)).not.toContain('supplierId');
    const orders = editing.find((field) => field.name === 'purchaseOrderIds');
    expect(orders?.options).toEqual([
      { value: 'o-1', label: 'OC-000001' },
      { value: 'o-2', label: 'OC-000002' },
    ]);
    expect(orders?.defaultValue).toEqual(['o-1']);
    expect(editing.find((field) => field.name === 'transportMode')?.defaultValue).toBe('air');
    const liquidated = fileFields({ suppliers: [], orders: [], file: file({ status: 'liquidated' }) });
    expect(liquidated.map((field) => field.name)).not.toContain('purchaseOrderIds');
  });
});

describe('declarationFields', () => {
  it('shows the FOB, freight and insurance in dollars and only the FOB as required', () => {
    const fields = declarationFields([]);
    const usd = fields.filter((field) => field.currency === 'USD');
    expect(usd.map((field) => [field.name, field.required])).toEqual([
      ['fobUsdCents', true],
      ['freightUsdCents', false],
      ['insuranceUsdCents', false],
    ]);
    expect(fields.find((field) => field.name === 'igvCents')?.emptyAs).toBe('omit');
  });
});

describe('cost and payment fields', () => {
  it('offers the invoices and the accounts', () => {
    const invoices = [{ value: 'i-1', label: 'EXT-1' }];
    expect(costFields(invoices)[0]?.options).toBe(invoices);
    expect(costFields(invoices).find((field) => field.name === 'concept')?.options).not.toContainEqual(
      expect.objectContaining({ value: 'customs_duties' }),
    );
    expect(paymentFields([{ value: 'a-1', label: 'BCP' }]).map((field) => field.name)).toEqual([
      'paidOn',
      'companyBankAccountId',
      'operationNumber',
    ]);
  });
});

describe('liquidationBlocker', () => {
  it('says what is missing to liquidate', () => {
    expect(liquidationBlocker(file())).toBeNull();
    expect(liquidationBlocker(file({ ordersClosed: false }))).toMatch(/recibir/);
    expect(liquidationBlocker(file({ costs: [] }))).toMatch(/gastos/);
    expect(liquidationBlocker(file({ status: 'cancelled' }))).toMatch(/anulado/);
  });
});
