import { describe, expect, it } from 'vitest';
import {
  type Promotion,
  type PromotionAction,
  describeAction,
  describeCondition,
  describeTarget,
  promotionFields,
} from './promotions';

const formatMoney = (cents: number) => `S/ ${(cents / 100).toFixed(2)}`;

const action = (patch: Partial<PromotionAction> & Pick<PromotionAction, 'type'>): PromotionAction => patch;

describe('beneficio legible', () => {
  it('describe las acciones de producto, pedido y envío', () => {
    expect(describeAction(action({ type: 'percentage_off', percent: 20 }), formatMoney)).toBe(
      '20 % de descuento',
    );
    expect(describeAction(action({ type: 'amount_off_each', amountCents: 500 }), formatMoney)).toBe(
      'S/ 5.00 menos por unidad',
    );
    expect(describeAction(action({ type: 'fixed_price', priceCents: 1990 }), formatMoney)).toBe(
      'A S/ 19.90 la unidad',
    );
    expect(
      describeAction(action({ type: 'buy_x_get_y', buy: 2, get: 1, getPercent: 100 }), formatMoney),
    ).toBe('3x2');
    expect(describeAction(action({ type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 50 }), formatMoney)).toBe(
      'Compra 1 y lleva 1 con 50 % de descuento',
    );
    expect(describeAction(action({ type: 'percentage_off_order', percent: 10 }), formatMoney)).toBe(
      '10 % de descuento en el pedido',
    );
    expect(describeAction(action({ type: 'amount_off_order', amountCents: 2000 }), formatMoney)).toBe(
      'S/ 20.00 de descuento en el pedido',
    );
    expect(
      describeAction(
        action({
          type: 'tiered_order',
          tiers: [
            { minSubtotalCents: 10000, amountCents: 1000, percent: null },
            { minSubtotalCents: 20000, amountCents: null, percent: 15 },
          ],
        }),
        formatMoney,
      ),
    ).toBe('desde S/ 100.00: S/ 10.00 · desde S/ 200.00: 15 %');
    expect(describeAction(action({ type: 'free_shipping', methodCodes: [] }), formatMoney)).toBe(
      'Envío gratis',
    );
    expect(
      describeAction(
        action({ type: 'amount_off_shipping', amountCents: 500, methodCodes: ['express'] }),
        formatMoney,
      ),
    ).toBe('S/ 5.00 menos en el envío (express)');
  });

  it('describe requisitos y filtros', () => {
    expect(describeCondition({ type: 'min_subtotal', amountCents: 15000 }, formatMoney)).toBe(
      'Compra desde S/ 150.00',
    );
    expect(describeCondition({ type: 'min_quantity', quantity: 3 }, formatMoney)).toBe('Desde 3 unidades');
    const names = new Map([['c1', 'Categoría: Polos']]);
    expect(describeTarget({ role: 'apply', kind: 'category', refId: 'c1', exclude: false }, names)).toBe(
      'Aplica a categoría: Categoría: Polos',
    );
    expect(describeTarget({ role: 'apply', kind: 'tag', refId: 'verano', exclude: true }, names)).toBe(
      'Excepto etiqueta: verano',
    );
  });
});

describe('formulario de promoción', () => {
  const options = { terms: [], targets: [], segments: [], shippingMethods: [] };

  it('pide el disparo solo al crear y arranca con valores prudentes', () => {
    const fields = promotionFields(options);
    expect(fields.find((field) => field.name === 'trigger')).toMatchObject({
      readOnly: false,
      defaultValue: 'automatic',
    });
    expect(fields.find((field) => field.name === 'excludeDiscountedItems')?.defaultValue).toBe(true);
    expect(fields.find((field) => field.name === 'action.type')?.options?.[0]?.label).toBe(
      'Producto · % de descuento en los productos',
    );
  });

  it('precarga la definición al editar', () => {
    const promotion = {
      code: 'P1',
      name: 'Uno',
      publicName: 'Uno',
      trigger: 'coupon',
      promotionClass: 'order',
      action: { type: 'tiered_order', tiers: [{ minSubtotalCents: 100, amountCents: 10, percent: null }] },
      conditions: [{ type: 'min_quantity', quantity: 2 }],
      targets: [],
      eligibility: {
        requiresAccount: true,
        firstOrderOnly: false,
        customerIds: [],
        ubigeoPrefixes: [],
        segmentIds: ['s1'],
      },
      startsAt: '2026-12-01T05:00:00.000Z',
      endsAt: null,
      conditionLogic: 'any',
    } as unknown as Promotion;
    const fields = promotionFields(options, promotion);
    const value = (name: string) => fields.find((field) => field.name === name)?.defaultValue;
    expect(fields.find((field) => field.name === 'trigger')?.readOnly).toBe(true);
    expect(value('promotionClass')).toBe('order');
    expect(value('action.type')).toBe('tiered_order');
    expect(value('action.tiers')).toHaveLength(1);
    expect(value('conditionLogic')).toBe('any');
    expect(value('eligibility.requiresAccount')).toBe(true);
    expect(value('eligibility.segmentIds')).toEqual(['s1']);
  });
});
