import {
  type PromotionDefinition,
  type PromotionProps,
  validateDefinition,
  isUbigeoPrefix,
} from './promotion';
import { type EngineCandidate, evaluatePromotions } from './promotion-engine';
import { evaluateShippingPromotions, type ShippingPromotionInput } from './shipping-promotions';

const LATER = new Date('2026-12-31T05:00:00Z');

function definition(overrides: Partial<PromotionDefinition> = {}): PromotionDefinition {
  return {
    code: 'ENVIO',
    name: 'Envío gratis',
    publicName: 'Envío gratis',
    description: null,
    promotionClass: 'shipping',
    trigger: 'automatic',
    priority: 0,
    startsAt: new Date('2026-12-01T05:00:00Z'),
    endsAt: LATER,
    exclusive: false,
    stopFurtherRules: false,
    combinesWithProduct: true,
    combinesWithOrder: true,
    usageLimitTotal: null,
    usageLimitPerCustomer: null,
    maxApplicationsPerOrder: null,
    maxDiscountCents: null,
    budgetCents: null,
    minimumUnitsAvailable: null,
    termsVersionId: 'terms-1',
    excludeDiscountedItems: false,
    conditionLogic: 'all',
    conditions: [],
    action: { type: 'free_shipping', methodCodes: [] },
    targets: [],
    eligibility: { requiresAccount: false, firstOrderOnly: false, customerIds: [], ubigeoPrefixes: [] },
    ...overrides,
  };
}

let sequence = 0;
function promotion(overrides: Partial<PromotionDefinition> = {}): PromotionProps {
  sequence += 1;
  return {
    ...definition({ code: `E${sequence}`, publicName: `Envío ${sequence}`, ...overrides }),
    id: `ship-${sequence}`,
    status: 'active',
    approval: null,
    usedCount: 0,
    reservedCount: 0,
    budgetUsedCents: 0,
    createdByStaffId: null,
    version: 0,
  };
}

const candidate = (props: PromotionProps, couponCode: string | null = null, capCents: number | null = null) =>
  ({ promotion: props, couponCode, capCents }) satisfies EngineCandidate;

const OFFERS = [
  { methodId: 'm-std', methodCode: 'standard', priceCents: 1000 },
  { methodId: 'm-exp', methodCode: 'express', priceCents: 2500 },
];

const input = (overrides: Partial<ShippingPromotionInput> = {}): ShippingPromotionInput => ({
  candidates: [],
  ubigeoCode: '150122',
  offers: OFFERS,
  selectedMethodId: null,
  merchandiseCents: 20000,
  units: 2,
  applied: [],
  ...overrides,
});

describe('promociones de envío: definición', () => {
  it('normaliza los métodos y los prefijos de destino', () => {
    const result = validateDefinition(
      definition({
        action: {
          type: 'amount_off_shipping',
          amountCents: 500,
          methodCodes: [' Express', 'standard', 'express'],
        },
        eligibility: {
          requiresAccount: false,
          firstOrderOnly: false,
          customerIds: [],
          ubigeoPrefixes: ['1501', '07', '07'],
        },
      }),
    );
    expect(result.ok && result.value.action).toEqual({
      type: 'amount_off_shipping',
      amountCents: 500,
      methodCodes: ['express', 'standard'],
    });
    expect(result.ok && result.value.eligibility.ubigeoPrefixes).toEqual(['07', '1501']);
  });

  it.each<[string, Partial<PromotionDefinition>, string]>([
    ['acción de envío en clase pedido', { promotionClass: 'order' }, 'promotions.action_class_mismatch'],
    [
      'acción de pedido en clase envío',
      { action: { type: 'amount_off_order', amountCents: 100 } },
      'promotions.action_class_mismatch',
    ],
    [
      'monto no positivo',
      { action: { type: 'amount_off_shipping', amountCents: 0, methodCodes: [] } },
      'promotions.invalid_action',
    ],
    [
      'código de método inválido',
      { action: { type: 'free_shipping', methodCodes: ['x'] } },
      'promotions.invalid_action',
    ],
    [
      'con filtros de productos',
      { targets: [{ role: 'apply', kind: 'tag', refId: 'verano', exclude: false }] },
      'promotions.invalid_target',
    ],
    [
      'prefijo inválido',
      {
        eligibility: {
          requiresAccount: false,
          firstOrderOnly: false,
          customerIds: [],
          ubigeoPrefixes: ['99'],
        },
      },
      'promotions.invalid_eligibility',
    ],
    [
      'destino en una promoción de pedido',
      {
        promotionClass: 'order',
        action: { type: 'amount_off_order', amountCents: 100 },
        eligibility: {
          requiresAccount: false,
          firstOrderOnly: false,
          customerIds: [],
          ubigeoPrefixes: ['15'],
        },
      },
      'promotions.invalid_eligibility',
    ],
  ])('rechaza: %s', (_name: string, overrides: Partial<PromotionDefinition>, code: string) => {
    const result = validateDefinition(definition(overrides));
    expect(result.ok ? null : result.error.code).toBe(code);
  });

  it.each([
    ['15', true],
    ['1501', true],
    ['150122', true],
    ['00', false],
    ['1500', false],
    ['26', false],
    ['1', false],
  ])('prefijo %s: %s', (prefix: string, expected: boolean) => {
    expect(isUbigeoPrefix(prefix)).toBe(expected);
  });

  it('el motor de producto y pedido ignora las de envío', () => {
    const result = evaluatePromotions(
      [
        {
          lineId: 'l1',
          variantId: 'v1',
          productId: 'p1',
          categoryIds: [],
          brandId: null,
          tags: [],
          unitPriceCents: 5000,
          quantity: 1,
          discounted: false,
        },
      ],
      [candidate(promotion())],
    );
    expect(result).toMatchObject({ applied: [], rejected: [], discountCents: 0 });
  });
});

describe('promociones de envío: evaluación', () => {
  it('sin promociones elige el método más barato', () => {
    expect(evaluateShippingPromotions(input())).toEqual({
      offers: OFFERS.map((offer) => ({ ...offer, discountCents: 0, promotionId: null, couponCode: null })),
      selectedMethodId: 'm-std',
      applied: null,
      rejected: [],
      hints: [],
    });
    expect(evaluateShippingPromotions(input({ offers: [] })).selectedMethodId).toBeNull();
  });

  it('envío gratis desde un monto, con aviso de cuánto falta', () => {
    const free = promotion({
      publicName: 'Envío gratis desde S/ 149',
      conditions: [{ type: 'min_subtotal', amountCents: 14900 }],
      action: { type: 'free_shipping', methodCodes: ['standard'] },
    });
    const short = evaluateShippingPromotions(
      input({ candidates: [candidate(free)], merchandiseCents: 10000 }),
    );
    expect(short.applied).toBeNull();
    expect(short.rejected[0]).toMatchObject({ code: 'promotions.minimum_not_reached' });
    expect(short.hints).toEqual([
      {
        promotionId: free.id,
        publicName: 'Envío gratis desde S/ 149',
        missingCents: 4900,
        message: 'Te faltan S/ 49.00 para obtener Envío gratis desde S/ 149',
      },
    ]);
    const reached = evaluateShippingPromotions(input({ candidates: [candidate(free)] }));
    expect(reached.applied).toEqual({
      promotionId: free.id,
      code: free.code,
      publicName: 'Envío gratis desde S/ 149',
      promotionClass: 'shipping',
      couponCode: null,
      discountCents: 1000,
    });
    expect(reached.offers.map((o) => o.discountCents)).toEqual([1000, 0]);
    // Un cupón sin el mínimo no genera aviso.
    expect(
      evaluateShippingPromotions(input({ candidates: [candidate(free, 'ENVIO')], merchandiseCents: 100 }))
        .hints,
    ).toEqual([]);
  });

  it('no se combinan entre sí: por método gana la de mayor descuento', () => {
    const five = promotion({ action: { type: 'amount_off_shipping', amountCents: 500, methodCodes: [] } });
    const expressOnly = promotion({ action: { type: 'free_shipping', methodCodes: ['express'] } });
    const result = evaluateShippingPromotions(
      input({ candidates: [candidate(five), candidate(expressOnly)], selectedMethodId: 'm-exp' }),
    );
    expect(result.offers.map((o) => [o.methodCode, o.discountCents, o.promotionId])).toEqual([
      ['standard', 500, five.id],
      ['express', 2500, expressOnly.id],
    ]);
    expect(result.selectedMethodId).toBe('m-exp');
    expect(result.applied?.promotionId).toBe(expressOnly.id);
    expect(result.rejected).toEqual([
      expect.objectContaining({ promotionId: five.id, code: 'promotions.not_combinable' }),
    ]);
    // Sin elección: el más barato ya con descuento (express gratis), y la otra aplica a otro método.
    const cheapest = evaluateShippingPromotions(
      input({
        candidates: [
          candidate(expressOnly),
          candidate(
            promotion({
              action: { type: 'amount_off_shipping', amountCents: 100, methodCodes: ['standard'] },
            }),
          ),
        ],
      }),
    );
    expect(cheapest.selectedMethodId).toBe('m-exp');
    expect(cheapest.rejected).toEqual([expect.objectContaining({ code: 'promotions.method_not_eligible' })]);
  });

  it('respeta el destino, el método, el tope y el precio cero', () => {
    const limaOnly = promotion({
      eligibility: { requiresAccount: false, firstOrderOnly: false, customerIds: [], ubigeoPrefixes: ['15'] },
    });
    const outside = evaluateShippingPromotions(
      input({ candidates: [candidate(limaOnly)], ubigeoCode: '040101' }),
    );
    expect(outside.rejected[0]?.code).toBe('promotions.destination_not_eligible');

    const sameDay = promotion({ action: { type: 'free_shipping', methodCodes: ['same-day'] } });
    expect(evaluateShippingPromotions(input({ candidates: [candidate(sameDay)] })).rejected[0]?.code).toBe(
      'promotions.method_not_eligible',
    );

    const capped = evaluateShippingPromotions(input({ candidates: [candidate(promotion(), null, 300)] }));
    expect(capped.offers.map((o) => o.discountCents)).toEqual([300, 300]);

    const free = evaluateShippingPromotions(
      input({
        candidates: [candidate(promotion())],
        offers: [{ methodId: 'm0', methodCode: 'standard', priceCents: 0 }],
      }),
    );
    expect(free.rejected[0]?.code).toBe('promotions.no_benefit');

    const noDestination = evaluateShippingPromotions(
      input({ candidates: [candidate(promotion(), 'ENVIO')], ubigeoCode: null, offers: [] }),
    );
    expect(noDestination.rejected[0]).toMatchObject({
      couponCode: 'ENVIO',
      code: 'promotions.shipping_not_selected',
    });
  });

  it('exclusivas: no conviven con otras clases', () => {
    const exclusiveOrder = promotion({ promotionClass: 'order', exclusive: true, publicName: 'Cyber' });
    const blocked = evaluateShippingPromotions(
      input({ candidates: [candidate(promotion())], applied: [exclusiveOrder] }),
    );
    expect(blocked.rejected[0]).toMatchObject({
      code: 'promotions.not_combinable',
      message: 'No se puede combinar con la promoción Cyber',
    });
    const productPromo = promotion({ promotionClass: 'product', publicName: '2x1' });
    const exclusiveShipping = evaluateShippingPromotions(
      input({ candidates: [candidate(promotion({ exclusive: true }))], applied: [productPromo] }),
    );
    expect(exclusiveShipping.rejected[0]?.message).toBe('No se puede combinar con la promoción 2x1');
    expect(
      evaluateShippingPromotions(input({ candidates: [candidate(promotion({ exclusive: true }))] })).applied,
    ).not.toBeNull();
  });
});
