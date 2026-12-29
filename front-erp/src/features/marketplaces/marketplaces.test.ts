import { describe, expect, it } from 'vitest';
import { type MarketplaceAccount, accountFields, editListingFields, manualOrderFields } from './marketplaces';

describe('accountFields', () => {
  it('asks for code and provider only when creating', () => {
    expect(accountFields().map((field) => field.name)).toEqual([
      'code',
      'provider',
      'name',
      'stockBufferUnits',
      'settlementDays',
      'isActive',
    ]);
    const account = {
      name: 'Mercado Libre',
      stockBufferUnits: 3,
      settlementDays: 10,
      isActive: false,
    } as MarketplaceAccount;
    const fields = accountFields(account);
    expect(fields.map((field) => field.name)).not.toContain('code');
    expect(fields.find((field) => field.name === 'stockBufferUnits')?.defaultValue).toBe(3);
    expect(fields.find((field) => field.name === 'isActive')?.defaultValue).toBe(false);
  });
});

describe('editListingFields', () => {
  it('nulls an empty listing id', () => {
    const fields = editListingFields({
      externalSku: 'A-1',
      externalListingId: null,
      status: 'paused',
    } as never);
    expect(fields.find((field) => field.name === 'externalListingId')?.emptyAs).toBe('null');
    expect(fields.find((field) => field.name === 'status')?.defaultValue).toBe('paused');
  });
});

describe('manualOrderFields', () => {
  it('nests everything under order and offers the published SKUs', () => {
    const fields = manualOrderFields([{ value: 'A-1', label: 'A-1 · Polo' }]);
    expect(fields.every((field) => field.name.startsWith('order.'))).toBe(true);
    const lines = fields.find((field) => field.name === 'order.lines');
    expect(lines?.fields?.[0]?.options).toEqual([{ value: 'A-1', label: 'A-1 · Polo' }]);
    expect(lines?.fields?.find((field) => field.name === 'discountCents')?.defaultValue).toBe(0);
  });
});
