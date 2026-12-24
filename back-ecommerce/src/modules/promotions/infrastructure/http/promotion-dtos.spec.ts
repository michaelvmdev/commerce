import { type ActionDto, type PromotionDefinitionDto, toDefinition } from './promotion-dtos';

const base = (action: ActionDto): PromotionDefinitionDto => ({
  code: 'PROMO',
  name: 'Promo',
  publicName: 'Promo',
  promotionClass: 'product',
  trigger: 'coupon',
  startsAt: new Date('2026-12-01T00:00:00Z'),
  action,
});

describe('toDefinition (DTO → dominio)', () => {
  it('completa los valores por defecto', () => {
    expect(toDefinition(base({ type: 'percentage_off', percent: 10 }))).toEqual({
      code: 'PROMO',
      name: 'Promo',
      publicName: 'Promo',
      description: null,
      promotionClass: 'product',
      trigger: 'coupon',
      priority: 0,
      startsAt: new Date('2026-12-01T00:00:00Z'),
      endsAt: null,
      exclusive: false,
      stopFurtherRules: false,
      combinesWithProduct: false,
      combinesWithOrder: false,
      usageLimitTotal: null,
      usageLimitPerCustomer: null,
      maxApplicationsPerOrder: null,
      maxDiscountCents: null,
      budgetCents: null,
      minimumUnitsAvailable: null,
      termsVersionId: null,
      excludeDiscountedItems: true,
      conditionLogic: 'all',
      conditions: [],
      action: { type: 'percentage_off', percent: 10 },
      targets: [],
      eligibility: {
        requiresAccount: false,
        firstOrderOnly: false,
        customerIds: [],
        ubigeoPrefixes: [],
        segmentIds: [],
      },
    });
  });

  it('respeta lo enviado: condiciones, filtros y elegibilidad', () => {
    const definition = toDefinition({
      ...base({ type: 'amount_off_order', amountCents: 1500 }),
      description: 'Solo hoy',
      priority: 5,
      endsAt: new Date('2026-12-31T00:00:00Z'),
      exclusive: true,
      stopFurtherRules: true,
      combinesWithProduct: true,
      combinesWithOrder: true,
      usageLimitTotal: 100,
      usageLimitPerCustomer: 1,
      maxApplicationsPerOrder: 2,
      maxDiscountCents: 5000,
      budgetCents: 100000,
      minimumUnitsAvailable: 10,
      termsVersionId: '0193a1b2-c3d4-7e5f-8a6b-000000000001',
      excludeDiscountedItems: false,
      conditionLogic: 'any',
      conditions: [
        { type: 'min_subtotal', amountCents: 10000 },
        { type: 'min_quantity', quantity: 3 },
      ],
      targets: [
        { kind: 'tag', refId: 'verano' },
        { role: 'get', kind: 'brand', refId: 'b1', exclude: true },
      ],
      eligibility: { firstOrderOnly: true, customerIds: ['c1'], ubigeoPrefixes: ['15'] },
    });
    expect(definition).toMatchObject({
      description: 'Solo hoy',
      priority: 5,
      exclusive: true,
      excludeDiscountedItems: false,
      conditionLogic: 'any',
      conditions: [
        { type: 'min_subtotal', amountCents: 10000 },
        { type: 'min_quantity', quantity: 3 },
      ],
      targets: [
        { role: 'apply', kind: 'tag', refId: 'verano', exclude: false },
        { role: 'get', kind: 'brand', refId: 'b1', exclude: true },
      ],
      eligibility: {
        requiresAccount: false,
        firstOrderOnly: true,
        customerIds: ['c1'],
        ubigeoPrefixes: ['15'],
        segmentIds: [],
      },
    });
  });

  it.each<[ActionDto, unknown]>([
    [
      { type: 'percentage_off_order', percent: 5 },
      { type: 'percentage_off_order', percent: 5 },
    ],
    [
      { type: 'amount_off_each', amountCents: 300 },
      { type: 'amount_off_each', amountCents: 300 },
    ],
    [
      { type: 'fixed_price', priceCents: 990 },
      { type: 'fixed_price', priceCents: 990 },
    ],
    [
      { type: 'buy_x_get_y', buy: 2, get: 1 },
      { type: 'buy_x_get_y', buy: 2, get: 1, getPercent: 100 },
    ],
    [
      { type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 50 },
      { type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 50 },
    ],
    [
      {
        type: 'tiered_order',
        tiers: [
          { minSubtotalCents: 10000, amountCents: 1000 },
          { minSubtotalCents: 20000, percent: 10 },
        ],
      },
      {
        type: 'tiered_order',
        tiers: [
          { minSubtotalCents: 10000, amountCents: 1000, percent: null },
          { minSubtotalCents: 20000, amountCents: null, percent: 10 },
        ],
      },
    ],
    [{ type: 'tiered_order' }, { type: 'tiered_order', tiers: [] }],
    [{ type: 'free_shipping' }, { type: 'free_shipping', methodCodes: [] }],
    [
      { type: 'amount_off_shipping', amountCents: 500, methodCodes: ['express'] },
      { type: 'amount_off_shipping', amountCents: 500, methodCodes: ['express'] },
    ],
    [{ type: 'amount_off_shipping' }, { type: 'amount_off_shipping', amountCents: NaN, methodCodes: [] }],
  ])('acción %o', (action: ActionDto, expected: unknown) => {
    expect(toDefinition(base(action)).action).toEqual(expected);
  });

  it('los campos que faltan llegan como NaN para que el dominio los rechace', () => {
    const missing = (action: ActionDto) =>
      Object.values(toDefinition(base(action)).action).filter(Number.isNaN);
    expect(missing({ type: 'percentage_off' })).toHaveLength(1);
    expect(missing({ type: 'amount_off_order' })).toHaveLength(1);
    expect(missing({ type: 'fixed_price' })).toHaveLength(1);
    expect(missing({ type: 'buy_x_get_y' })).toHaveLength(2);
    const conditions = toDefinition({
      ...base({ type: 'percentage_off', percent: 10 }),
      conditions: [{ type: 'min_subtotal' }, { type: 'min_quantity' }],
    }).conditions;
    expect(conditions).toEqual([
      { type: 'min_subtotal', amountCents: Number.NaN },
      { type: 'min_quantity', quantity: Number.NaN },
    ]);
  });
});
