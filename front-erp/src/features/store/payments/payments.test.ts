import { describe, expect, it } from 'vitest';
import { bodyOf, initialValues } from '@/components/action/fields';
import { type ReturnReceipt, inspectionFields } from '@/features/returns/returns';
import { openDisputeFields, refundFields } from './payments';

describe('store payment forms', () => {
  it('refunds what is left by default and offers cancelling only when allowed', () => {
    const fields = refundFields(5990, true);
    const values = initialValues(fields);
    values.f1 = 'Producto agotado';
    expect(bodyOf(fields, values, { version: 2 })).toEqual({
      version: 2,
      amountCents: 5990,
      reason: 'Producto agotado',
      cancelOrder: false,
    });
    expect(refundFields(5990, false).map((field) => field.name)).toEqual(['amountCents', 'reason']);
  });

  it('opens a dispute for the charged amount', () => {
    const fields = openDisputeFields(4990);
    expect(bodyOf(fields, initialValues(fields), { version: 1 })).toEqual({ version: 1, amountCents: 4990 });
  });

  it('sends a defect to quarantine', () => {
    const receipt = {
      reason: { isDefect: true },
      items: [{ id: 'i1', sku: 'X', quantity: 1 }],
    } as unknown as ReturnReceipt;
    const fields = inspectionFields(receipt);
    expect(bodyOf(fields, initialValues(fields)).items).toEqual([
      { itemId: 'i1', condition: 'defective', accepted: true, destination: 'quarantine' },
    ]);
  });
});
