import { type PromotionProps } from './promotion';
import {
  compareAnnounced,
  describeBenefit,
  isAnnounced,
  isPubliclyVisible,
  toPublicPromotion,
} from './public-promotion';

const NOW = new Date('2026-12-14T15:00:00Z');

function promotion(overrides: Partial<PromotionProps> = {}): PromotionProps {
  return {
    id: 'promo-1',
    code: 'CYBER-POLOS',
    name: 'Cyber polos (interno)',
    publicName: '3x2 en polos',
    description: 'Lleva 3 y paga 2',
    promotionClass: 'product',
    trigger: 'automatic',
    priority: 0,
    startsAt: new Date('2026-12-01T05:00:00Z'),
    endsAt: new Date('2026-12-31T05:00:00Z'),
    exclusive: false,
    stopFurtherRules: false,
    combinesWithProduct: false,
    combinesWithOrder: true,
    usageLimitTotal: 1000,
    usageLimitPerCustomer: 2,
    maxApplicationsPerOrder: 3,
    maxDiscountCents: null,
    budgetCents: 500_000,
    minimumUnitsAvailable: 120,
    termsVersionId: 'terms-1',
    excludeDiscountedItems: true,
    conditionLogic: 'all',
    conditions: [],
    action: { type: 'buy_x_get_y', buy: 2, get: 1, getPercent: 100 },
    targets: [{ role: 'apply', kind: 'category', refId: 'cat-polos', exclude: false }],
    eligibility: { requiresAccount: false, firstOrderOnly: false, customerIds: [], ubigeoPrefixes: [] },
    status: 'active',
    approval: null,
    usedCount: 10,
    reservedCount: 2,
    budgetUsedCents: 1000,
    createdByStaffId: null,
    managedBy: null,
    version: 3,
    ...overrides,
  };
}

describe('describeBenefit', () => {
  it.each([
    [{ type: 'percentage_off', percent: 20 }, '20 % de descuento'],
    [{ type: 'amount_off_each', amountCents: 1000 }, 'S/ 10.00 de descuento por unidad'],
    [{ type: 'fixed_price', priceCents: 4990 }, 'A S/ 49.90 cada uno'],
    [{ type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 100 }, '2x1'],
    [{ type: 'buy_x_get_y', buy: 2, get: 1, getPercent: 100 }, '3x2'],
    [{ type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 50 }, 'Compra 1 y lleva 1 más con 50 % de descuento'],
    [{ type: 'percentage_off_order', percent: 10 }, '10 % de descuento en tu pedido'],
    [{ type: 'amount_off_order', amountCents: 300_000 }, 'S/ 3,000.00 de descuento en tu pedido'],
    [
      {
        type: 'tiered_order',
        tiers: [
          { minSubtotalCents: 50_000, amountCents: null, percent: 15 },
          { minSubtotalCents: 20_000, amountCents: null, percent: 5 },
        ],
      },
      'Hasta 15 % de descuento según el monto de tu pedido',
    ],
    [
      { type: 'tiered_order', tiers: [{ minSubtotalCents: 20_000, amountCents: 2000, percent: null }] },
      'Hasta S/ 20.00 de descuento según el monto de tu pedido',
    ],
    [{ type: 'tiered_order', tiers: [] }, 'Descuento según el monto de tu pedido'],
    [{ type: 'free_shipping', methodCodes: [] }, 'Envío gratis'],
    [
      { type: 'amount_off_shipping', amountCents: 500, methodCodes: ['standard'] },
      'S/ 5.00 de descuento en el envío',
    ],
  ] as const)('%j → %s', (action, text) => {
    expect(describeBenefit(action)).toBe(text);
  });
});

describe('isAnnounced', () => {
  it('anuncia las automáticas vigentes para cualquier cliente', () => {
    expect(isAnnounced(promotion(), NOW)).toBe(true);
    expect(
      isAnnounced(
        promotion({
          eligibility: {
            requiresAccount: true,
            firstOrderOnly: true,
            customerIds: [],
            ubigeoPrefixes: ['15'],
          },
        }),
        NOW,
      ),
    ).toBe(true);
  });

  it.each([
    ['por cupón', { trigger: 'coupon' as const }],
    ['del sistema', { managedBy: 'loyalty' }],
    ['pausada', { status: 'paused' as const }],
    ['en borrador', { status: 'draft' as const }],
    ['programada', { startsAt: new Date('2026-12-20T05:00:00Z') }],
    ['vencida', { endsAt: NOW }],
    [
      'de un segmento',
      {
        eligibility: {
          requiresAccount: true,
          firstOrderOnly: false,
          customerIds: [],
          ubigeoPrefixes: [],
          segmentIds: ['seg-1'],
        },
      },
    ],
    [
      'de una lista de clientes',
      {
        eligibility: {
          requiresAccount: true,
          firstOrderOnly: false,
          customerIds: ['c-1'],
          ubigeoPrefixes: [],
        },
      },
    ],
  ])('no anuncia una %s', (_label, overrides) => {
    expect(isAnnounced(promotion(overrides), NOW)).toBe(false);
  });
});

describe('isPubliclyVisible', () => {
  it.each([
    ['active', true],
    ['paused', true],
    ['archived', true],
    ['draft', false],
    ['pending_approval', false],
  ] as const)('estado %s → %s', (status, visible) => {
    expect(isPubliclyVisible(promotion({ status }))).toBe(visible);
  });

  it('nunca muestra las del sistema', () => {
    expect(isPubliclyVisible(promotion({ managedBy: 'marketing' }))).toBe(false);
  });
});

describe('toPublicPromotion', () => {
  const terms = { documentCode: 'promo_cyber', title: 'T&C Cyber polos', versionNumber: 2 };

  it('muestra lo que exige el DL 1044 sin datos internos', () => {
    const view = toPublicPromotion(
      promotion({
        conditions: [
          { type: 'min_subtotal', amountCents: 10_000 },
          { type: 'min_quantity', quantity: 3 },
        ],
      }),
      terms,
      NOW,
    );
    expect(view).toEqual({
      id: 'promo-1',
      name: '3x2 en polos',
      description: 'Lleva 3 y paga 2',
      promotionClass: 'product',
      trigger: 'automatic',
      benefit: '3x2',
      status: 'active',
      startsAt: new Date('2026-12-01T05:00:00Z'),
      endsAt: new Date('2026-12-31T05:00:00Z'),
      minimumUnitsAvailable: 120,
      conditionLogic: 'all',
      minimumSubtotalCents: 10_000,
      minimumQuantity: 3,
      tiers: [],
      requiresAccount: false,
      firstOrderOnly: false,
      restrictedAudience: false,
      restrictedDestinations: false,
      shippingMethodCodes: [],
      usageLimitPerCustomer: 2,
      maxApplicationsPerOrder: 3,
      maxDiscountCents: null,
      excludeDiscountedItems: true,
      appliesToSelectedProducts: true,
      exclusive: false,
      combinesWithProduct: false,
      combinesWithOrder: true,
      terms,
    });
    expect(view).not.toHaveProperty('code');
    expect(view).not.toHaveProperty('budgetCents');
    expect(view).not.toHaveProperty('usedCount');
  });

  it('ordena los escalones y marca destino, audiencia y métodos de envío', () => {
    const tiered = toPublicPromotion(
      promotion({
        action: {
          type: 'tiered_order',
          tiers: [
            { minSubtotalCents: 50_000, amountCents: null, percent: 15 },
            { minSubtotalCents: 20_000, amountCents: null, percent: 5 },
          ],
        },
        eligibility: {
          requiresAccount: false,
          firstOrderOnly: false,
          customerIds: [],
          ubigeoPrefixes: [],
          segmentIds: ['seg-1'],
        },
      }),
      null,
      NOW,
    );
    expect(tiered.tiers.map((tier) => tier.minSubtotalCents)).toEqual([20_000, 50_000]);
    expect(tiered).toMatchObject({ restrictedAudience: true, requiresAccount: true, terms: null });

    const shipping = toPublicPromotion(
      promotion({
        promotionClass: 'shipping',
        action: { type: 'free_shipping', methodCodes: ['standard'] },
        targets: [],
        eligibility: {
          requiresAccount: false,
          firstOrderOnly: true,
          customerIds: [],
          ubigeoPrefixes: ['15'],
        },
      }),
      null,
      NOW,
    );
    expect(shipping).toMatchObject({
      benefit: 'Envío gratis',
      shippingMethodCodes: ['standard'],
      restrictedDestinations: true,
      firstOrderOnly: true,
      requiresAccount: true,
      appliesToSelectedProducts: false,
    });
  });

  it.each([
    [{ startsAt: new Date('2026-12-20T05:00:00Z') }, 'upcoming'],
    [{ status: 'paused' as const }, 'paused'],
    [{ endsAt: NOW }, 'ended'],
    [{ status: 'archived' as const }, 'ended'],
  ])('estado público de %j → %s', (overrides, status) => {
    expect(toPublicPromotion(promotion(overrides), null, NOW).status).toBe(status);
  });
});

describe('compareAnnounced', () => {
  it('primero las que terminan antes, luego por prioridad y nombre', () => {
    const soon = promotion({ id: 'a', endsAt: new Date('2026-12-20T05:00:00Z') });
    const lowPriority = promotion({ id: 'b', priority: 0, publicName: 'Zapatos' });
    const highPriority = promotion({ id: 'c', priority: 10, publicName: 'Zapatos' });
    const alphabetical = promotion({ id: 'd', priority: 0, publicName: 'Abrigos' });
    const open = promotion({ id: 'e', endsAt: null });
    const sorted = [open, lowPriority, alphabetical, highPriority, soon].sort(compareAnnounced);
    expect(sorted.map((p) => p.id)).toEqual(['a', 'c', 'd', 'b', 'e']);
  });
});
