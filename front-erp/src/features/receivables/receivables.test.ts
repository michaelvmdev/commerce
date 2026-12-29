import { describe, expect, it } from 'vitest';
import { bodyOf, initialValues } from '@/components/action/fields';
import {
  type ReceiptRow,
  SETTLEMENT_FIELDS,
  applyFields,
  collectionActionFields,
  receiptFields,
} from './receivables';

const receipt = (customer: ReceiptRow['customer']): ReceiptRow => ({ customer }) as ReceiptRow;

describe('receivables', () => {
  it('defaults a settlement to Culqi in soles with one charge row', () => {
    const values = initialValues(SETTLEMENT_FIELDS);
    expect(bodyOf(SETTLEMENT_FIELDS, values)).toMatchObject({
      provider: 'culqi',
      currency: 'PEN',
      items: [{ kind: 'charge' }],
    });
  });

  it('leaves a receipt without customer unidentified and picks the only account', () => {
    const fields = receiptFields(
      [{ value: 'c1', label: 'Andina' }],
      [{ value: 'a1', label: 'BCP' }],
      '2026-12-28',
    );
    const body = bodyOf(fields, initialValues(fields)) as Record<string, unknown>;
    expect(body).toMatchObject({ companyBankAccountId: 'a1', medium: 'transfer', receiptDate: '2026-12-28' });
    expect(body.customerId).toBeUndefined();
  });

  it('applies to the oldest installments when no row is given', () => {
    const identified = applyFields(
      receipt({ id: 'c1', name: 'Andina', documentNumber: '20600000005' }),
      [],
      [],
    );
    expect(identified.map((field) => field.name)).toEqual(['allocations']);
    expect(bodyOf(identified, initialValues(identified))).toEqual({});
    const unidentified = applyFields(receipt(null), [{ value: 'c1', label: 'Andina' }], []);
    expect(unidentified.map((field) => field.name)).toEqual(['customerId', 'allocations']);
  });

  it('records a call by default and mentions today in the promise help', () => {
    const fields = collectionActionFields('28/12/2026');
    expect(bodyOf(fields, initialValues(fields))).toMatchObject({ action: 'call' });
    expect(fields.find((field) => field.name === 'promiseDate')?.help).toContain('28/12/2026');
  });
});
