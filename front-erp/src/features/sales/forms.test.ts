import { describe, expect, it } from 'vitest';
import { bodyOf, initialValues } from '@/components/action/fields';
import {
  SHIP_TO_FIELDS,
  creditRequestFields,
  customerFields,
  quoteFields,
  type CustomerView,
  type QuoteView,
} from './b2b';
import { DELIVERY_FIELDS, carrierFields, dispatchFields } from './forms';

const carrier = { id: 'c1', code: 'RAP', name: 'Rápido', trackingUrlTemplate: null, isActive: true };

describe('dispatch and carriers', () => {
  it('offers only active carriers', () => {
    const fields = dispatchFields([carrier, { ...carrier, id: 'c2', name: 'Viejo', isActive: false }]);
    expect(fields[0]?.options).toEqual([{ value: 'c1', label: 'Rápido' }]);
  });

  it('omits the empty delivery fields', () => {
    expect(bodyOf(DELIVERY_FIELDS, initialValues(DELIVERY_FIELDS), { version: 2 })).toEqual({ version: 2 });
  });

  it('asks the code only when creating, and the status only when editing', () => {
    expect(carrierFields().map((field) => field.name)).toEqual(['code', 'name', 'trackingUrlTemplate']);
    const edit = carrierFields(carrier);
    expect(edit.map((field) => field.name)).toEqual(['name', 'trackingUrlTemplate', 'isActive']);
    expect(bodyOf(edit, initialValues(edit))).toEqual({
      name: 'Rápido',
      trackingUrlTemplate: null,
      isActive: true,
    });
  });
});

describe('b2b forms', () => {
  const customer = {
    legalName: 'Andina SAC',
    tradeName: null,
    fiscalAddress: 'Av. Lima 1',
    ubigeoCode: null,
    email: null,
    phone: null,
    isWithholdingAgent: true,
    isGoodTaxpayer: false,
    contacts: [{ id: 'x', name: 'Rosa', role: null, email: null, phone: null, isPrimary: true }],
    credit: null,
  } as unknown as CustomerView;

  it('sends the customer with its contacts (an empty list too)', () => {
    const edit = customerFields(customer);
    expect(bodyOf(edit, initialValues(edit))).toEqual({
      legalName: 'Andina SAC',
      fiscalAddress: 'Av. Lima 1',
      isWithholdingAgent: true,
      isGoodTaxpayer: false,
      contacts: [{ name: 'Rosa', isPrimary: true }],
    });
    const create = customerFields();
    expect(create[0]?.name).toBe('documentNumber');
    expect(bodyOf(create, initialValues(create)).contacts).toEqual([]);
  });

  it('requests credit in céntimos with 30 days by default', () => {
    const fields = creditRequestFields(null);
    const values = initialValues(fields);
    values.f0 = '5000';
    expect(bodyOf(fields, values)).toEqual({ limitCents: 500_000, termsDays: '30' });
  });

  it('prefills the quote lines with the discount in percent', () => {
    const quote = {
      validUntil: '2027-01-12',
      terms: null,
      lines: [{ variantId: 'v1', quantity: 3, discountBasisPoints: 550, description: 'Polo' }],
    } as unknown as QuoteView;
    const fields = quoteFields([{ value: 'v1', label: 'POLO' }], quote);
    expect(bodyOf(fields, initialValues(fields))).toEqual({
      lines: [{ variantId: 'v1', quantity: 3, discountPercent: 5.5, description: 'Polo' }],
      validUntil: '2027-01-12',
    });
  });

  it('nests the delivery address under shipTo', () => {
    const values = initialValues(SHIP_TO_FIELDS);
    Object.assign(values, { f0: 'Rosa', f1: '999', f2: '150116', f3: 'Av. Lima 1' });
    expect(bodyOf(SHIP_TO_FIELDS, values, { version: 1 })).toEqual({
      version: 1,
      shipTo: { recipientName: 'Rosa', phone: '999', ubigeoCode: '150116', addressLine1: 'Av. Lima 1' },
    });
  });
});
