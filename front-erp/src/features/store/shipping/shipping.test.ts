import { describe, expect, it } from 'vitest';
import { type ShippingMethod, type ShippingRate, methodFields, rateRange, zoneFields } from './shipping';

const formatMoney = (cents: number) => `S/ ${(cents / 100).toFixed(2)}`;

const rate = (patch: Partial<ShippingRate>): ShippingRate => ({
  methodId: 'm1',
  type: 'flat',
  minWeightGrams: null,
  maxWeightGrams: null,
  minOrderCents: null,
  maxOrderCents: null,
  priceCents: 1000,
  extraPerKgCents: null,
  transitDaysMin: 1,
  transitDaysMax: 3,
  validFrom: null,
  validTo: null,
  isActive: true,
  ...patch,
});

const method: ShippingMethod = {
  id: 'm1',
  code: 'standard',
  name: 'A domicilio',
  kind: 'home_delivery',
  description: null,
  cutoffTime: '14:00',
  preparationDays: 1,
  carrierCode: null,
  sortOrder: 10,
  isActive: true,
  requiresAddress: true,
  version: 2,
};

describe('tarifas de envío', () => {
  it('describe cada tipo de tarifa', () => {
    expect(rateRange(rate({}), formatMoney)).toBe('siempre');
    expect(
      rateRange(
        rate({ type: 'weight_based', minWeightGrams: 1000, maxWeightGrams: 5000, extraPerKgCents: 350 }),
        formatMoney,
      ),
    ).toBe('1 a 5 kg; + S/ 3.50 por kg o fracción sobre 1 kg');
    expect(rateRange(rate({ type: 'weight_based' }), formatMoney)).toBe('desde 0 kg');
    expect(rateRange(rate({ type: 'order_value', minOrderCents: 10000 }), formatMoney)).toBe(
      'pedido desde S/ 100.00',
    );
    expect(rateRange(rate({ type: 'order_value', maxOrderCents: 5000 }), formatMoney)).toBe(
      'pedido hasta S/ 50.00',
    );
    expect(rateRange(rate({ type: 'order_value', minOrderCents: 0, maxOrderCents: 5000 }), formatMoney)).toBe(
      'pedido de S/ 0.00 a S/ 50.00',
    );
    expect(rateRange(rate({ type: 'order_value' }), formatMoney)).toBe('cualquier monto');
  });

  it('deja fijo el tipo del método al editar', () => {
    expect(methodFields()[2]).toMatchObject({ name: 'kind', readOnly: false, defaultValue: 'home_delivery' });
    expect(methodFields(method)[2]).toMatchObject({ readOnly: true });
    expect(methodFields(method).find((field) => field.name === 'cutoffTime')?.defaultValue).toBe('14:00');
  });

  it('ofrece los métodos en las tarifas y precarga la zona', () => {
    const fields = zoneFields([method], {
      id: 'z1',
      code: 'LIMA',
      name: 'Lima',
      description: null,
      priority: 0,
      isActive: true,
      ubigeoPrefixes: ['1501'],
      rates: [rate({})],
      version: 1,
    });
    const rates = fields.find((field) => field.name === 'rates');
    expect(rates?.fields?.[0]?.options).toEqual([{ value: 'm1', label: 'A domicilio' }]);
    expect(rates?.defaultValue).toHaveLength(1);
    expect(fields.find((field) => field.name === 'ubigeoPrefixes')?.defaultValue).toEqual(['1501']);
  });
});
