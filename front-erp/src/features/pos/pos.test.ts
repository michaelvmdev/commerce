import { describe, expect, it } from 'vitest';
import {
  type CartLine,
  type PaymentDraft,
  basisPointsOf,
  cartTotal,
  lineAmounts,
  mediumText,
  paymentBalance,
  posTabs,
  registerFields,
  returnFields,
  saleBody,
  type Register,
  type Sale,
} from './pos';

const line = (patch: Partial<CartLine> = {}): CartLine => ({
  variantId: 'v-1',
  sku: 'POLO-M',
  name: 'Polo',
  unitPriceCents: 4_990,
  availableUnits: 10,
  quantity: 1,
  discountPercent: '',
  ...patch,
});

const payment = (patch: Partial<PaymentDraft> = {}): PaymentDraft => ({
  medium: 'cash',
  provider: '',
  amount: '',
  tendered: '',
  operationNumber: '',
  cardBrand: '',
  cardLast4: '',
  ...patch,
});

describe('basisPointsOf', () => {
  it('reads percents with up to two decimals', () => {
    expect(basisPointsOf('')).toBe(0);
    expect(basisPointsOf('5')).toBe(500);
    expect(basisPointsOf('12,5')).toBe(1_250);
    expect(basisPointsOf('0.25')).toBe(25);
    expect(basisPointsOf('100')).toBe(10_000);
    expect(basisPointsOf('100.01')).toBeNull();
    expect(basisPointsOf('1.234')).toBeNull();
    expect(basisPointsOf('-1')).toBeNull();
  });
});

describe('lineAmounts', () => {
  it('rounds the discount half up over price × quantity, like the ERP', () => {
    expect(lineAmounts(line({ quantity: 2, discountPercent: '5' }))).toEqual({
      grossCents: 9_980,
      discountCents: 499,
      totalCents: 9_481,
    });
    // 1 unidad de S/ 0.10 con 5 %: 0.5 céntimo → 1
    expect(lineAmounts(line({ unitPriceCents: 10, discountPercent: '5' })).discountCents).toBe(1);
    expect(cartTotal([line(), line({ variantId: 'v-2', quantity: 3 })])).toBe(19_960);
  });
});

describe('paymentBalance', () => {
  it('sums what is charged and gives change only from cash', () => {
    const balance = paymentBalance(9_481, [
      payment({ amount: '50', tendered: '100' }),
      payment({ medium: 'wallet', provider: 'yape', amount: '44.81', tendered: '60' }),
    ]);
    expect(balance).toEqual({ paidCents: 9_481, missingCents: 0, changeCents: 5_000 });
    expect(paymentBalance(1_000, [payment({ amount: '5' })]).missingCents).toBe(500);
  });
});

describe('saleBody', () => {
  it('omits the anonymous buyer and the fields that do not apply to each medium', () => {
    const body = saleBody({
      saleId: 's-1',
      invoiceKind: 'boleta',
      buyer: { documentType: 'dni', documentNumber: ' ', name: '', fiscalAddress: '', email: '' },
      lines: [line({ quantity: 2, discountPercent: '5' })],
      payments: [
        payment({ amount: '50', tendered: '100', operationNumber: 'x' }),
        payment({
          medium: 'card',
          provider: 'niubiz',
          amount: '44.81',
          operationNumber: ' 123 ',
          cardBrand: 'Visa',
          cardLast4: '4242',
        }),
      ],
    });
    expect(body).toEqual({
      saleId: 's-1',
      invoiceKind: 'boleta',
      lines: [{ variantId: 'v-1', quantity: 2, discountPercent: '5' }],
      payments: [
        { medium: 'cash', amountCents: 5_000, tenderedCents: 10_000 },
        {
          medium: 'card',
          provider: 'niubiz',
          amountCents: 4_481,
          operationNumber: '123',
          cardBrand: 'Visa',
          cardLast4: '4242',
        },
      ],
    });
  });

  it('sends the buyer of a factura', () => {
    const body = saleBody({
      saleId: 's-2',
      invoiceKind: 'factura',
      buyer: {
        documentType: 'ruc',
        documentNumber: '20100070970',
        name: 'Empresa SAC',
        fiscalAddress: 'Av. Lima 1',
        email: '',
      },
      lines: [line()],
      payments: [payment({ amount: '49.90' })],
    });
    expect(body.buyer).toEqual({
      documentType: 'ruc',
      documentNumber: '20100070970',
      name: 'Empresa SAC',
      fiscalAddress: 'Av. Lima 1',
    });
  });
});

describe('mediumText', () => {
  it('names the medium and its provider', () => {
    expect(mediumText('cash', null)).toBe('Efectivo');
    expect(mediumText('wallet', 'yape')).toBe('Billetera · Yape');
  });
});

describe('registerFields', () => {
  it('asks for the code only when creating', () => {
    const options = [{ value: 'w-1', label: 'ALM01' }];
    expect(registerFields(options).map((field) => field.name)).toEqual([
      'code',
      'name',
      'warehouseId',
      'isActive',
    ]);
    const register = { name: 'Caja 1', warehouse: { id: 'w-1' }, isActive: false } as Register;
    const fields = registerFields(options, register);
    expect(fields.map((field) => field.name)).toEqual(['name', 'warehouseId', 'isActive']);
    expect(fields.find((field) => field.name === 'warehouseId')?.defaultValue).toBe('w-1');
  });
});

describe('returnFields', () => {
  it('offers what is left to return and the non-cash payments to refund', () => {
    const sale = {
      lines: [
        { salesOrderLineId: 'l-1', sku: 'A', description: 'Polo', quantity: 2, quantityReturned: 1 },
        { salesOrderLineId: 'l-2', sku: 'B', description: 'Gorra', quantity: 1, quantityReturned: 1 },
      ],
      payments: [
        { id: 'p-1', medium: 'cash', provider: null, operationNumber: null },
        { id: 'p-2', medium: 'wallet', provider: 'yape', operationNumber: 'YP-1' },
      ],
    } as unknown as Sale;
    const fields = returnFields(sale, [{ value: 's-1', label: 'TUR-1' }], 's-1');
    expect(fields.find((field) => field.name === 'sessionId')?.defaultValue).toBe('s-1');
    expect(fields.find((field) => field.name === 'lines')?.defaultValue).toEqual([
      { salesOrderLineId: 'l-1', quantity: 1, toStatus: 'available' },
    ]);
    const refunds = fields.find((field) => field.name === 'refunds');
    expect(refunds?.emptyAs).toBe('omit');
    expect(refunds?.fields?.find((field) => field.name === 'paymentId')?.options).toEqual([
      { value: 'p-2', label: 'Billetera · Yape · YP-1' },
    ]);
  });
});

describe('posTabs', () => {
  it('marks the active tab', () => {
    expect(
      posTabs('sales')
        .filter((tab) => tab.active)
        .map((tab) => tab.href),
    ).toEqual(['/pos/ventas']);
  });
});
