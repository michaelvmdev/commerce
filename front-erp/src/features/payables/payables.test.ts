import { describe, expect, it } from 'vitest';
import { bodyOf, initialValues } from '@/components/action/fields';
import { type Invoice, canDisconform, foreignInvoiceFields, xmlInvoiceFields } from './payables';

const invoice = (overrides: Partial<Invoice>): Invoice =>
  ({
    status: 'validated',
    conformity: 'pending',
    conformityDeadline: '2027-01-08',
    ...overrides,
  }) as Invoice;

describe('payables', () => {
  it('allows the disconformity only while pending and within the deadline', () => {
    expect(canDisconform(invoice({}), '2027-01-08')).toBe(true);
    expect(canDisconform(invoice({}), '2027-01-09')).toBe(false);
    expect(canDisconform(invoice({ conformity: 'presumed' }), '2027-01-02')).toBe(false);
    expect(canDisconform(invoice({ status: 'cancelled' }), '2027-01-02')).toBe(false);
    expect(canDisconform(invoice({ conformityDeadline: null }), '2027-01-02')).toBe(false);
  });

  it('uploads the XML as a file field', () => {
    const fields = xmlInvoiceFields([{ value: 'o1', label: 'OC-000001' }]);
    expect(fields[0]).toMatchObject({ name: 'file', kind: 'file', required: true });
  });

  it('defaults a foreign invoice to dollars and keeps quantities as decimal strings', () => {
    const fields = foreignInvoiceFields([], []);
    const values = { ...initialValues(fields) };
    const body = bodyOf(fields, values) as Record<string, unknown>;
    expect(body.currency).toBe('USD');
    const lines = fields.find((field) => field.name === 'lines');
    expect(lines?.fields?.map((field) => field.kind ?? 'text')).toEqual(['text', 'text', 'text']);
  });
});
