import { describe, expect, it } from 'vitest';
import { bodyOf, initialValues } from '@/components/action/fields';
import { type Warehouse, documentFields, roundCents, warehouseFields } from './inventory';

const warehouse = {
  id: 'w1',
  code: 'ALM01',
  name: 'Principal',
  kind: 'central',
  ubigeoCode: null,
  address: null,
  sellsOnline: true,
  onlineBufferUnits: 2,
  priority: 100,
  isActive: true,
  locations: [],
} satisfies Warehouse;
const variants = [{ value: 'v1', label: 'POLO-M' }];

describe('inventory forms', () => {
  it('asks code and kind only for a new warehouse and keeps the settings when editing', () => {
    expect(
      warehouseFields()
        .map((field) => field.name)
        .slice(0, 2),
    ).toEqual(['code', 'kind']);
    const edit = warehouseFields(warehouse);
    expect(bodyOf(edit, initialValues(edit))).toEqual({
      name: 'Principal',
      ubigeoCode: null,
      address: null,
      priority: 100,
      onlineBufferUnits: 2,
      sellsOnline: true,
      isActive: true,
    });
  });

  it('offers only active warehouses and the adjustment types', () => {
    const fields = documentFields(
      'adjustment',
      [warehouse, { ...warehouse, id: 'w2', isActive: false }],
      variants,
    );
    expect(fields[0]?.options?.map((option) => option.value)).toEqual([
      'count_adjustment',
      'shrinkage',
      'damage',
      'theft',
      'internal_consumption',
    ]);
    expect(fields[1]?.options).toEqual([{ value: 'w1', label: 'ALM01 · Principal' }]);
  });

  it('sends a status change line from available to quarantine', () => {
    const fields = documentFields('status_change', [warehouse], variants);
    const values = initialValues(fields);
    Object.assign(values, { f0: 'w1', f1: 'Revisar' });
    const lines = values.f4 as Record<string, string>[];
    Object.assign(lines[0] ?? {}, { f0: 'v1', f1: '2' });
    expect(bodyOf(fields, values, { type: 'status_change' })).toEqual({
      type: 'status_change',
      warehouseId: 'w1',
      reason: 'Revisar',
      lines: [{ variantId: 'v1', quantity: 2, fromStatus: 'available', toStatus: 'quarantine' }],
    });
  });

  it('values an initial balance in céntimos without IGV', () => {
    const fields = documentFields('initial_balance', [warehouse], variants);
    expect(fields.find((field) => field.name === 'reason')?.required).toBe(false);
    const lines = fields.at(-1)?.fields?.map((field) => field.name);
    expect(lines).toEqual(['variantId', 'quantity', 'unitCostCents', 'toStatus']);
  });

  it('rounds the weighted average to the céntimo', () => {
    expect(roundCents(1999.6)).toBe(2000);
    expect(roundCents(null)).toBeNull();
  });
});
