import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '@/lib/server/backend';
import type { SupplierRow } from './purchasing';
import {
  activeSuppliers,
  activeWarehouseOptions,
  invoiceableOrderOptions,
  isForeignSupplier,
  supplierOptions,
} from './options';

vi.mock('@/lib/server/backend', () => ({
  apiFetch: vi.fn(),
  withQuery: (path: string) => path,
}));

const fetchMock = vi.mocked(apiFetch);

describe('purchasing options', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('lists the active suppliers, or none when the ERP fails', async () => {
    const supplier = { id: 's1', legalName: 'Textiles', documentNumber: '20100000001' } as SupplierRow;
    fetchMock.mockResolvedValueOnce({ items: [supplier] });
    const suppliers = await activeSuppliers();
    expect(supplierOptions(suppliers)).toEqual([{ value: 's1', label: 'Textiles · 20100000001' }]);
    fetchMock.mockRejectedValueOnce(new Error('down'));
    expect(await activeSuppliers()).toEqual([]);
  });

  it('tells foreign suppliers apart', () => {
    const of = (patch: Partial<SupplierRow>) =>
      ({ documentType: 'ruc', kind: 'goods', ...patch }) as SupplierRow;
    expect(isForeignSupplier(of({}))).toBe(false);
    expect(isForeignSupplier(of({ documentType: 'foreign_tax_id' }))).toBe(true);
    expect(isForeignSupplier(of({ kind: 'non_domiciled' }))).toBe(true);
    expect(isForeignSupplier(of({ kind: 'import' }))).toBe(true);
  });

  it('offers only active warehouses', async () => {
    fetchMock.mockResolvedValueOnce([
      { id: 'w1', code: 'ALM01', name: 'Central', isActive: true },
      { id: 'w2', code: 'ALM02', name: 'Cerrado', isActive: false },
    ]);
    expect(await activeWarehouseOptions()).toEqual([{ value: 'w1', label: 'ALM01 · Central' }]);
  });

  it('offers only the orders that can still be invoiced', async () => {
    const order = (id: string, status: string) => ({
      id,
      status,
      number: `OC-${id}`,
      supplier: { legalName: 'Textiles' },
    });
    fetchMock.mockResolvedValueOnce({
      items: [order('1', 'sent'), order('2', 'draft'), order('3', 'closed_short')],
    });
    expect((await invoiceableOrderOptions()).map((option) => option.value)).toEqual(['1', '3']);
    fetchMock.mockRejectedValueOnce(new Error('down'));
    expect(await invoiceableOrderOptions()).toEqual([]);
  });
});
