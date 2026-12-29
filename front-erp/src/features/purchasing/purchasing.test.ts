import { describe, expect, it } from 'vitest';
import { bodyOf, initialValues } from '@/components/action/fields';
import {
  type Order,
  type OrderLine,
  type Supplier,
  orderFields,
  receiptFields,
  supplierFields,
} from './purchasing';

const supplier = {
  id: 's1',
  documentType: 'ruc',
  documentNumber: '20131312955',
  legalName: 'Textiles Andinos SAC',
  tradeName: null,
  kind: 'goods',
  country: 'PE',
  fiscalAddress: null,
  ubigeoCode: null,
  paymentTermsDays: 30,
  currency: 'PEN',
  isPerceptionAgent: false,
  isWithholdingAgent: false,
  isGoodTaxpayer: true,
  email: null,
  phone: null,
  website: null,
  notes: null,
  status: 'active',
  contacts: [{ id: 'c1', name: 'Rosa Quispe', role: null, email: null, phone: null, isPrimary: true }],
  bankAccounts: [],
  createdAt: '2026-12-28T06:00:00Z',
  version: 2,
} satisfies Supplier;

const line = (overrides: Partial<OrderLine>): OrderLine => ({
  id: 'l1',
  lineNumber: 1,
  variantId: 'v1',
  sku: 'POLO-M',
  productName: 'Polo',
  description: 'Polo M',
  purchaseUomCode: 'CJA',
  uomFactor: 6,
  quantity: 12,
  quantityReceived: 0,
  quantityPending: 12,
  unitPrice: '84.000000',
  discountPercent: '5.00',
  taxCategory: 'gravado',
  lineTotalCents: 95760,
  expectedAt: null,
  ...overrides,
});

const order = {
  id: 'o1',
  number: 'OC-000002',
  status: 'approved',
  revision: 0,
  supplier: { id: 's1', legalName: 'Textiles Andinos SAC', documentNumber: '20131312955', status: 'active' },
  warehouse: { id: 'w1', code: 'ALM01', name: 'Principal' },
  currency: 'PEN',
  exchangeRate: null,
  paymentTermsDays: 30,
  expectedAt: null,
  deliveryAddress: null,
  notes: null,
  incoterm: null,
  subtotalCents: 0,
  taxCents: 0,
  totalCents: 0,
  totalPenCents: 0,
  lines: [
    line({}),
    line({ id: 'l2', lineNumber: 2, sku: 'POLO-L', quantityReceived: 4, quantityPending: 0 }),
  ],
  approval: null,
  statusReason: null,
  approvedAt: null,
  sentAt: null,
  closedAt: null,
  cancelledAt: null,
  createdBy: { name: null },
  createdAt: '2026-12-28T06:00:00Z',
  receipts: [],
  version: 3,
} satisfies Order;

describe('purchasing forms', () => {
  it('asks the document only for a new supplier', () => {
    const names = supplierFields().map((field) => field.name);
    expect(names).toContain('documentType');
    expect(supplierFields(supplier).map((field) => field.name)).not.toContain('documentType');
  });

  it('sends the current contacts back when editing a supplier, since the update replaces them', () => {
    const edit = supplierFields(supplier);
    const body = bodyOf(edit, initialValues(edit)) as Record<string, unknown>;
    expect(body).toMatchObject({ legalName: 'Textiles Andinos SAC', paymentTermsDays: 30, phone: null });
    expect(body.contacts).toEqual([expect.objectContaining({ name: 'Rosa Quispe', isPrimary: true })]);
  });

  it('prefills an order edit with trimmed prices and decimal strings', () => {
    const edit = orderFields([], [], [], order);
    const body = bodyOf(edit, initialValues(edit)) as { lines: Record<string, unknown>[] };
    expect(body).toMatchObject({ supplierId: 's1', warehouseId: 'w1', currency: 'PEN', exchangeRate: null });
    expect(body.lines[0]).toEqual({
      variantId: 'v1',
      quantity: 12,
      unitPrice: '84.00',
      discountPercent: '5.00',
      taxCategory: 'gravado',
      purchaseUomCode: 'CJA',
      uomFactor: 6,
    });
  });

  it('proposes a receipt row for each pending line in purchase units', () => {
    const fields = receiptFields(order);
    const body = bodyOf(fields, initialValues(fields)) as { lines: Record<string, unknown>[] };
    expect(body.lines).toEqual([
      expect.objectContaining({
        orderLineId: 'l1',
        quantityReceived: 12,
        quantityRejected: 0,
        toStatus: 'available',
      }),
    ]);
    const lines = fields.find((field) => field.name === 'lines');
    expect(lines?.fields?.[0]?.options).toEqual([{ value: 'l1', label: '1. POLO-M (faltan 12 CJA)' }]);
  });
});
