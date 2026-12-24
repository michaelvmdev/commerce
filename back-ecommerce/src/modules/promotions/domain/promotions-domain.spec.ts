import {
  checkCandidate,
  type CouponCodeRecord,
  GUEST_SHOPPER,
  normalizeCouponCode,
  type Shopper,
} from './eligibility';
import {
  effectiveStatus,
  Promotion,
  type PromotionDefinition,
  type PromotionProps,
  validateDefinition,
} from './promotion';
import { type EngineCandidate, type EngineLine, evaluatePromotions } from './promotion-engine';

const NOW = new Date('2026-12-14T15:00:00Z');
const LATER = new Date('2026-12-31T05:00:00Z');

function definition(overrides: Partial<PromotionDefinition> = {}): PromotionDefinition {
  return {
    code: 'promo-test',
    name: 'Promo de prueba',
    publicName: 'Promo de prueba',
    description: null,
    promotionClass: 'product',
    trigger: 'automatic',
    priority: 0,
    startsAt: new Date('2026-12-01T05:00:00Z'),
    endsAt: LATER,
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
    termsVersionId: 'terms-1',
    excludeDiscountedItems: false,
    conditionLogic: 'all',
    conditions: [],
    action: { type: 'percentage_off', percent: 20 },
    targets: [],
    eligibility: { requiresAccount: false, firstOrderOnly: false, customerIds: [], ubigeoPrefixes: [] },
    ...overrides,
  };
}

let sequence = 0;
function promotion(overrides: Partial<PromotionDefinition> & Partial<PromotionProps> = {}): PromotionProps {
  sequence += 1;
  return {
    ...definition({ code: `P${String(sequence).padStart(3, '0')}`, ...overrides }),
    id: `promo-${sequence}`,
    status: 'active',
    approval: null,
    usedCount: 0,
    reservedCount: 0,
    budgetUsedCents: 0,
    createdByStaffId: null,
    version: 0,
    ...overrides,
  };
}

const candidate = (props: PromotionProps, couponCode: string | null = null, capCents: number | null = null) =>
  ({ promotion: props, couponCode, capCents }) satisfies EngineCandidate;

function line(id: string, priceCents: number, quantity = 1, overrides: Partial<EngineLine> = {}): EngineLine {
  return {
    lineId: id,
    variantId: `v-${id}`,
    productId: `p-${id}`,
    categoryIds: ['polos'],
    brandId: null,
    tags: [],
    unitPriceCents: priceCents,
    quantity,
    discounted: false,
    ...overrides,
  };
}

const discountOf = (result: ReturnType<typeof evaluatePromotions>, lineId: string) =>
  result.lines.find((l) => l.lineId === lineId)!.discountCents;

describe('definición de promoción', () => {
  it('normaliza código, textos y deduce que la lista de clientes exige cuenta', () => {
    const result = validateDefinition(
      definition({
        code: ' cyber-polos_26 ',
        name: '  Cyber  ',
        description: '   ',
        eligibility: {
          requiresAccount: false,
          firstOrderOnly: false,
          customerIds: ['c1', 'c1'],
          ubigeoPrefixes: [],
        },
        targets: [
          { role: 'apply', kind: 'tag', refId: ' Verano ', exclude: false },
          { role: 'apply', kind: 'tag', refId: 'verano', exclude: false },
        ],
      }),
    );
    expect(result.ok && result.value).toMatchObject({
      code: 'CYBER-POLOS_26',
      name: 'Cyber',
      description: null,
      eligibility: { requiresAccount: true, customerIds: ['c1'] },
      targets: [{ refId: 'verano' }],
    });
  });

  it.each<[string, Partial<PromotionDefinition>, string]>([
    ['código inválido', { code: 'a' }, 'promotions.invalid_code'],
    ['nombre vacío', { name: ' ' }, 'promotions.invalid_name'],
    ['nombre público vacío', { publicName: '' }, 'promotions.invalid_name'],
    ['descripción larga', { description: 'x'.repeat(2001) }, 'promotions.invalid_description'],
    ['prioridad fuera de rango', { priority: 5000 }, 'promotions.invalid_priority'],
    ['fin antes del inicio', { endsAt: new Date('2026-11-01T00:00:00Z') }, 'promotions.invalid_dates'],
    ['límite no positivo', { usageLimitTotal: 0 }, 'promotions.invalid_limit'],
    [
      'acción de pedido en promo de producto',
      { action: { type: 'amount_off_order', amountCents: 3000 } },
      'promotions.action_class_mismatch',
    ],
    ['porcentaje > 100', { action: { type: 'percentage_off', percent: 120 } }, 'promotions.invalid_action'],
    ['monto 0', { action: { type: 'amount_off_each', amountCents: 0 } }, 'promotions.invalid_action'],
    [
      'precio fijo negativo',
      { action: { type: 'fixed_price', priceCents: -1 } },
      'promotions.invalid_action',
    ],
    [
      'compra X lleva Y sin get',
      { action: { type: 'buy_x_get_y', buy: 1, get: 0, getPercent: 100 } },
      'promotions.invalid_action',
    ],
    [
      'escalones no crecientes',
      {
        promotionClass: 'order',
        action: {
          type: 'tiered_order',
          tiers: [
            { minSubtotalCents: 40000, amountCents: 5000, percent: null },
            { minSubtotalCents: 20000, amountCents: 2000, percent: null },
          ],
        },
      },
      'promotions.invalid_action',
    ],
    [
      'escalones mezclados',
      {
        promotionClass: 'order',
        action: {
          type: 'tiered_order',
          tiers: [
            { minSubtotalCents: 20000, amountCents: 2000, percent: null },
            { minSubtotalCents: 40000, amountCents: null, percent: 10 },
          ],
        },
      },
      'promotions.invalid_action',
    ],
    [
      'sin escalones',
      { promotionClass: 'order', action: { type: 'tiered_order', tiers: [] } },
      'promotions.invalid_action',
    ],
    [
      'condición con monto 0',
      { conditions: [{ type: 'min_subtotal', amountCents: 0 }] },
      'promotions.invalid_condition',
    ],
    [
      'demasiadas condiciones',
      { conditions: Array.from({ length: 6 }, () => ({ type: 'min_quantity' as const, quantity: 2 })) },
      'promotions.invalid_condition',
    ],
    [
      'rol compra fuera de compra X lleva Y',
      { targets: [{ role: 'buy', kind: 'category', refId: 'x', exclude: false }] },
      'promotions.invalid_target',
    ],
    [
      'filtro vacío',
      { targets: [{ role: 'apply', kind: 'brand', refId: ' ', exclude: false }] },
      'promotions.invalid_target',
    ],
    [
      'demasiados filtros',
      {
        targets: Array.from({ length: 201 }, (_, i) => ({
          role: 'apply' as const,
          kind: 'product' as const,
          refId: `p${i}`,
          exclude: false,
        })),
      },
      'promotions.invalid_target',
    ],
    [
      'demasiados clientes',
      {
        eligibility: {
          requiresAccount: true,
          firstOrderOnly: false,
          customerIds: Array.from({ length: 501 }, (_, i) => `c${i}`),
          ubigeoPrefixes: [],
        },
      },
      'promotions.too_many_customers',
    ],
    [
      'segmentos que no son ids',
      {
        eligibility: {
          requiresAccount: false,
          firstOrderOnly: false,
          customerIds: [],
          ubigeoPrefixes: [],
          segmentIds: ['vip'],
        },
      },
      'promotions.invalid_eligibility',
    ],
    [
      'demasiados segmentos',
      {
        eligibility: {
          requiresAccount: false,
          firstOrderOnly: false,
          customerIds: [],
          ubigeoPrefixes: [],
          segmentIds: Array.from(
            { length: 21 },
            (_, i) => `0193a1b2-c3d4-7e5f-8a6b-${String(i).padStart(12, '0')}`,
          ),
        },
      },
      'promotions.invalid_eligibility',
    ],
  ])('rechaza %s', (_, overrides, code) => {
    const result = validateDefinition(definition(overrides));
    expect(!result.ok && result.error.code).toBe(code);
  });

  it('por segmento exige cuenta y normaliza los ids', () => {
    const id = '0193A1B2-C3D4-7E5F-8A6B-000000000001';
    const result = validateDefinition(
      definition({
        eligibility: {
          requiresAccount: false,
          firstOrderOnly: false,
          customerIds: [],
          ubigeoPrefixes: [],
          segmentIds: [id, id.toLowerCase()],
        },
      }),
    );
    expect(result.ok && result.value.eligibility).toMatchObject({
      requiresAccount: true,
      segmentIds: [id.toLowerCase()],
    });
  });

  it('acepta escalones por porcentaje crecientes', () => {
    const result = validateDefinition(
      definition({
        promotionClass: 'order',
        action: {
          type: 'tiered_order',
          tiers: [
            { minSubtotalCents: 20000, amountCents: null, percent: 5 },
            { minSubtotalCents: 40000, amountCents: null, percent: 10 },
          ],
        },
      }),
    );
    expect(result.ok).toBe(true);
  });
});

describe('ciclo de vida de la promoción', () => {
  const create = (overrides: Partial<PromotionDefinition> = {}) => {
    const result = Promotion.create({ id: 'p1', definition: definition(overrides), staffId: 's1' });
    if (!result.ok) throw new Error(result.error.code);
    return result.value;
  };

  it('nace en borrador, se activa, se pausa, se edita pausada y se archiva', () => {
    const promo = create();
    expect(promo.status).toBe('draft');
    expect(promo.code).toBe('PROMO-TEST');
    expect(promo.version).toBe(0);
    expect(promo.termsVersionId).toBe('terms-1');
    expect(promo.activate(NOW).ok).toBe(true);
    expect(promo.activate(NOW).ok).toBe(true);
    const editActive = promo.update(definition({ name: 'Otro' }));
    expect(!editActive.ok && editActive.error.code).toBe('promotions.not_editable');
    expect(promo.pause().ok).toBe(true);
    expect(promo.pause().ok).toBe(true);
    expect(promo.update(definition({ name: 'Otro' })).ok).toBe(true);
    expect(promo.snapshot().name).toBe('Otro');
    const trigger = promo.update(definition({ trigger: 'coupon' }));
    expect(!trigger.ok && trigger.error.code).toBe('promotions.trigger_locked');
    const invalidEdit = promo.update(definition({ code: '' }));
    expect(invalidEdit.ok).toBe(false);
    expect(promo.archive().ok).toBe(true);
    const reactivate = promo.activate(NOW);
    expect(!reactivate.ok && reactivate.error.code).toBe('promotions.archived');
  });

  it('no baja el límite de usos ni el presupuesto por debajo de lo ya usado', () => {
    const promo = Promotion.restore(
      promotion({ status: 'paused', usedCount: 8, reservedCount: 2, budgetUsedCents: 5000 }),
    );
    const props = promo.snapshot();
    const limit = promo.update({ ...props, usageLimitTotal: 9 });
    expect(!limit.ok && limit.error.code).toBe('promotions.limit_below_usage');
    const budget = promo.update({ ...props, budgetCents: 4000 });
    expect(!budget.ok && budget.error.code).toBe('promotions.limit_below_usage');
    expect(promo.update({ ...props, usageLimitTotal: 10, budgetCents: 5000 }).ok).toBe(true);
  });

  it('rechaza crear con una definición inválida', () => {
    expect(Promotion.create({ id: 'p', definition: definition({ code: '' }), staffId: 's' }).ok).toBe(false);
  });

  it('exige fecha de fin y términos (si es automática) para activar', () => {
    const promo = create({ endsAt: null, termsVersionId: null });
    const result = promo.activate(NOW);
    expect(!result.ok && result.error.details).toEqual({ missing: ['ends_at', 'terms'] });
    const coupon = create({ trigger: 'coupon', termsVersionId: null });
    expect(coupon.activate(NOW).ok).toBe(true);
  });

  it('no activa una promoción ya terminada ni pausa una que no está activa', () => {
    const promo = create();
    const ended = promo.activate(new Date('2027-01-01T00:00:00Z'));
    expect(!ended.ok && ended.error.code).toBe('promotions.already_ended');
    const pause = promo.pause();
    expect(!pause.ok && pause.error.code).toBe('promotions.not_active');
  });

  it('deriva programada y vencida de la vigencia', () => {
    const props = promotion();
    expect(effectiveStatus(props, new Date('2026-11-01T00:00:00Z'))).toBe('scheduled');
    expect(effectiveStatus(props, NOW)).toBe('active');
    expect(effectiveStatus(props, new Date('2027-01-01T00:00:00Z'))).toBe('expired');
    expect(effectiveStatus({ ...props, status: 'paused' }, NOW)).toBe('paused');
  });
});

describe('motor: descuentos de producto', () => {
  it('aplica un porcentaje solo a las líneas del filtro (categoría con subcategorías)', () => {
    const promo = promotion({
      targets: [{ role: 'apply', kind: 'category', refId: 'polos', exclude: false }],
    });
    const result = evaluatePromotions(
      [line('a', 5000, 2), line('b', 3000, 1, { categoryIds: ['tazas'] })],
      [candidate(promo)],
    );
    expect(discountOf(result, 'a')).toBe(2000);
    expect(discountOf(result, 'b')).toBe(0);
    expect(result.lines[0]!.unitDiscountsCents).toEqual([1000, 1000]);
    expect(result.lines[0]!.adjustments).toEqual([
      { promotionId: promo.id, couponCode: null, amountCents: 2000 },
    ]);
    expect(result.applied).toEqual([
      expect.objectContaining({ promotionId: promo.id, promotionClass: 'product', discountCents: 2000 }),
    ]);
    expect(result.discountCents).toBe(2000);
  });

  it('filtra por producto, variante, marca, etiqueta y exclusiones', () => {
    const lines = [
      line('a', 1000, 1, { brandId: 'acme', tags: ['Verano'] }),
      line('b', 1000, 1, { brandId: 'acme' }),
      line('c', 1000),
      line('d', 1000),
    ];
    const promo = promotion({
      action: { type: 'amount_off_each', amountCents: 100 },
      targets: [
        { role: 'apply', kind: 'brand', refId: 'acme', exclude: false },
        { role: 'apply', kind: 'product', refId: 'p-c', exclude: false },
        { role: 'apply', kind: 'variant', refId: 'v-d', exclude: false },
        { role: 'apply', kind: 'tag', refId: 'verano', exclude: true },
      ],
    });
    const result = evaluatePromotions(lines, [candidate(promo)]);
    expect(result.lines.map((l) => l.discountCents)).toEqual([0, 100, 100, 100]);
  });

  it('el monto fijo por unidad nunca deja el precio bajo cero y el precio fijo no sube precios', () => {
    const amount = promotion({ action: { type: 'amount_off_each', amountCents: 5000 } });
    expect(discountOf(evaluatePromotions([line('a', 3000)], [candidate(amount)]), 'a')).toBe(3000);
    const fixed = promotion({ action: { type: 'fixed_price', priceCents: 2990 } });
    const result = evaluatePromotions([line('a', 4500), line('b', 2500)], [candidate(fixed)]);
    expect(result.lines.map((l) => l.discountCents)).toEqual([1510, 0]);
  });

  it('con tope de aplicaciones descuenta las unidades más caras', () => {
    const promo = promotion({
      action: { type: 'amount_off_each', amountCents: 500 },
      maxApplicationsPerOrder: 2,
    });
    const result = evaluatePromotions([line('a', 1000, 2), line('b', 3000)], [candidate(promo)]);
    expect(result.lines.map((l) => l.discountCents)).toEqual([500, 500]);
  });

  it('excluye productos ya rebajados si la promoción lo indica', () => {
    const promo = promotion({ excludeDiscountedItems: true });
    const result = evaluatePromotions(
      [line('a', 1000, 1, { discounted: true }), line('b', 1000)],
      [candidate(promo)],
    );
    expect(result.lines.map((l) => l.discountCents)).toEqual([0, 200]);
  });

  it('aplica el tope de descuento (máximo por pedido o presupuesto) en proporción', () => {
    const promo = promotion({ action: { type: 'percentage_off', percent: 50 } });
    const result = evaluatePromotions([line('a', 3000), line('b', 1000)], [candidate(promo, null, 1000)]);
    expect(result.lines.map((l) => l.discountCents)).toEqual([750, 250]);
    expect(result.discountCents).toBe(1000);
  });
});

describe('motor: compra X lleva Y', () => {
  it('3x2 del doc 03: grupos por precio descendente, gratis la más barata, repartido en el grupo', () => {
    const promo = promotion({ action: { type: 'buy_x_get_y', buy: 2, get: 1, getPercent: 100 } });
    const result = evaluatePromotions(
      [line('A', 6000), line('B', 5000), line('C', 4000), line('D', 4500), line('E', 3000)],
      [candidate(promo)],
    );
    expect(result.discountCents).toBe(4500);
    // Grupo (60, 50, 45): S/ 45 repartidos en proporción 60:50:45.
    expect(result.lines.map((l) => l.discountCents)).toEqual([1742, 1452, 0, 1306, 0]);
  });

  it('2x1 repetible por cada grupo y limitado por aplicaciones por pedido', () => {
    const twoForOne = promotion({ action: { type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 100 } });
    expect(evaluatePromotions([line('a', 5000, 4)], [candidate(twoForOne)]).discountCents).toBe(10000);
    const once = promotion({
      action: { type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 100 },
      maxApplicationsPerOrder: 1,
    });
    const result = evaluatePromotions([line('a', 5000, 4)], [candidate(once)]);
    expect(result.discountCents).toBe(5000);
    expect(result.lines[0]!.unitDiscountsCents).toEqual([2500, 2500, 0, 0]);
  });

  it('segunda unidad al 50 %: el grupo incompleto no recibe nada', () => {
    const promo = promotion({ action: { type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 50 } });
    expect(evaluatePromotions([line('a', 5000, 3)], [candidate(promo)]).discountCents).toBe(2500);
  });

  it('compra A, lleva B gratis: conjuntos distintos', () => {
    const promo = promotion({
      action: { type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 100 },
      targets: [
        { role: 'buy', kind: 'product', refId: 'p-cafetera', exclude: false },
        { role: 'get', kind: 'product', refId: 'p-cafe', exclude: false },
      ],
    });
    const result = evaluatePromotions([line('cafetera', 30000), line('cafe', 2000, 2)], [candidate(promo)]);
    expect(result.discountCents).toBe(2000);
    expect(result.lines.map((l) => l.discountCents)).toEqual([1875, 125]);
    const noBuyer = evaluatePromotions([line('cafe', 2000, 2)], [candidate(promo, 'CAFE')]);
    expect(noBuyer.rejected[0]).toMatchObject({ code: 'promotions.no_eligible_items', couponCode: 'CAFE' });
    const onlyBuyer = evaluatePromotions([line('cafetera', 30000)], [candidate(promo, 'CAFE')]);
    expect(onlyBuyer.rejected[0]).toMatchObject({ code: 'promotions.no_benefit' });
  });
});

describe('motor: descuentos de pedido', () => {
  it('prorratea el monto fijo en proporción al importe (doc 03 §7.1)', () => {
    const promo = promotion({
      promotionClass: 'order',
      action: { type: 'amount_off_order', amountCents: 3000 },
    });
    const result = evaluatePromotions(
      [line('A', 10000), line('B', 6000), line('C', 4000)],
      [candidate(promo, 'VERANO30')],
    );
    expect(result.lines.map((l) => l.discountCents)).toEqual([1500, 900, 600]);
    expect(result.lines[0]!.adjustments[0]!.couponCode).toBe('VERANO30');
  });

  it('el resto mayor reparte los céntimos sin perder ninguno', () => {
    const promo = promotion({
      promotionClass: 'order',
      action: { type: 'amount_off_order', amountCents: 1000 },
    });
    const result = evaluatePromotions(
      [line('A', 1000), line('B', 1000), line('C', 1000)],
      [candidate(promo)],
    );
    expect(result.lines.map((l) => l.discountCents)).toEqual([334, 333, 333]);
  });

  it('el porcentaje de pedido se calcula sobre el subtotal después de los descuentos de producto', () => {
    const product = promotion({ priority: 0, combinesWithOrder: true });
    const order = promotion({
      promotionClass: 'order',
      action: { type: 'percentage_off_order', percent: 10 },
      combinesWithProduct: true,
    });
    const result = evaluatePromotions([line('a', 10000)], [candidate(order), candidate(product)]);
    expect(result.applied.map((a) => a.promotionId)).toEqual([product.id, order.id]);
    expect(result.discountCents).toBe(2000 + 800);
  });

  it('no regala más que el subtotal', () => {
    const promo = promotion({
      promotionClass: 'order',
      action: { type: 'amount_off_order', amountCents: 9000 },
    });
    expect(evaluatePromotions([line('a', 5000)], [candidate(promo)]).discountCents).toBe(5000);
  });

  it('mínimo no alcanzado: el cupón informa cuánto falta y la automática da un aviso', () => {
    const promo = promotion({
      promotionClass: 'order',
      publicName: 'S/ 30 desde S/ 200',
      action: { type: 'amount_off_order', amountCents: 3000 },
      conditions: [{ type: 'min_subtotal', amountCents: 20000 }],
    });
    const coupon = evaluatePromotions([line('a', 16760)], [candidate(promo, 'GASTA200')]);
    expect(coupon.rejected[0]).toMatchObject({
      code: 'promotions.minimum_not_reached',
      message: 'Requiere una compra mínima de S/ 200.00 (te faltan S/ 32.40)',
    });
    expect(coupon.hints).toEqual([]);
    const automatic = evaluatePromotions([line('a', 16760)], [candidate(promo)]);
    expect(automatic.hints).toEqual([
      expect.objectContaining({
        missingCents: 3240,
        message: 'Te faltan S/ 32.40 para obtener S/ 30 desde S/ 200',
      }),
    ]);
  });

  it('condiciones con lógica «cualquiera» y cantidad mínima', () => {
    const any = promotion({
      promotionClass: 'order',
      action: { type: 'amount_off_order', amountCents: 500 },
      conditionLogic: 'any',
      conditions: [
        { type: 'min_subtotal', amountCents: 100000 },
        { type: 'min_quantity', quantity: 3 },
      ],
    });
    expect(evaluatePromotions([line('a', 1000, 3)], [candidate(any)]).discountCents).toBe(500);
    const all = promotion({ conditions: [{ type: 'min_quantity', quantity: 3 }] });
    const result = evaluatePromotions([line('a', 1000, 2)], [candidate(all, 'TRES')]);
    expect(result.rejected[0]).toMatchObject({
      code: 'promotions.minimum_quantity_not_reached',
      details: { minimumQuantity: 3, missingQuantity: 1 },
    });
  });

  it('escalonada: solo el tramo más alto alcanzado, con aviso del siguiente', () => {
    const tiers = promotion({
      promotionClass: 'order',
      publicName: 'Gasta más, ahorra más',
      action: {
        type: 'tiered_order',
        tiers: [
          { minSubtotalCents: 20000, amountCents: 2000, percent: null },
          { minSubtotalCents: 40000, amountCents: 5000, percent: null },
          { minSubtotalCents: 60000, amountCents: 9000, percent: null },
        ],
      },
    });
    const middle = evaluatePromotions([line('a', 45000)], [candidate(tiers)]);
    expect(middle.discountCents).toBe(5000);
    expect(middle.hints).toEqual([expect.objectContaining({ missingCents: 15000 })]);
    const top = evaluatePromotions([line('a', 70000)], [candidate(tiers)]);
    expect(top.discountCents).toBe(9000);
    expect(top.hints).toEqual([]);
    const below = evaluatePromotions([line('a', 15000)], [candidate(tiers)]);
    expect(below.discountCents).toBe(0);
    expect(below.hints[0]!.missingCents).toBe(5000);
    const byPercent = promotion({
      promotionClass: 'order',
      action: { type: 'tiered_order', tiers: [{ minSubtotalCents: 10000, amountCents: null, percent: 10 }] },
    });
    expect(evaluatePromotions([line('a', 15000)], [candidate(byPercent)]).discountCents).toBe(1500);
  });
});

describe('motor: combinabilidad', () => {
  it('dos promociones de producto por las mismas unidades: gana la de mayor beneficio', () => {
    const small = promotion({ code: 'A-SMALL', action: { type: 'percentage_off', percent: 10 } });
    const big = promotion({ code: 'Z-BIG', action: { type: 'percentage_off', percent: 25 } });
    const result = evaluatePromotions([line('a', 10000)], [candidate(small, 'DIEZ'), candidate(big)]);
    expect(result.applied.map((a) => a.promotionId)).toEqual([big.id]);
    expect(result.discountCents).toBe(2500);
    expect(result.rejected).toEqual([
      expect.objectContaining({
        promotionId: small.id,
        couponCode: 'DIEZ',
        code: 'promotions.not_combinable',
      }),
    ]);
  });

  it('la de menor beneficio se queda con las unidades que la otra no toca', () => {
    const polos = promotion({
      action: { type: 'percentage_off', percent: 30 },
      targets: [{ role: 'apply', kind: 'category', refId: 'polos', exclude: false }],
    });
    const all = promotion({ action: { type: 'percentage_off', percent: 10 } });
    const result = evaluatePromotions(
      [line('polo', 10000), line('taza', 2000, 1, { categoryIds: ['tazas'] })],
      [candidate(all), candidate(polos)],
    );
    expect(result.lines.map((l) => l.discountCents)).toEqual([3000, 200]);
  });

  it('a mayor prioridad se evalúa antes, aunque dé menos', () => {
    const priority = promotion({ priority: 10, action: { type: 'percentage_off', percent: 10 } });
    const better = promotion({ priority: 0, action: { type: 'percentage_off', percent: 25 } });
    const result = evaluatePromotions([line('a', 10000)], [candidate(better), candidate(priority)]);
    expect(result.discountCents).toBe(1000);
  });

  it('se acumulan en la misma unidad si ambas combinan con producto', () => {
    const first = promotion({ combinesWithProduct: true, action: { type: 'percentage_off', percent: 50 } });
    const second = promotion({
      combinesWithProduct: true,
      action: { type: 'amount_off_each', amountCents: 1000 },
    });
    const result = evaluatePromotions([line('a', 10000)], [candidate(first), candidate(second)]);
    expect(result.discountCents).toBe(6000);
    expect(result.lines[0]!.adjustments).toHaveLength(2);
  });

  it('un cupón de pedido no toca unidades con una oferta que no combina con pedido', () => {
    const offer = promotion({
      publicName: '3x2 en polos',
      action: { type: 'buy_x_get_y', buy: 2, get: 1, getPercent: 100 },
      targets: [{ role: 'apply', kind: 'category', refId: 'polos', exclude: false }],
    });
    const coupon = promotion({
      promotionClass: 'order',
      combinesWithProduct: true,
      action: { type: 'percentage_off_order', percent: 10 },
    });
    const mixed = evaluatePromotions(
      [line('polo', 3000, 3), line('taza', 2000, 1, { categoryIds: ['tazas'] })],
      [candidate(offer), candidate(coupon, 'VERANO10')],
    );
    expect(mixed.lines.map((l) => l.discountCents)).toEqual([3000, 200]);
    const onlyPolos = evaluatePromotions(
      [line('polo', 3000, 3)],
      [candidate(offer), candidate(coupon, 'VERANO10')],
    );
    expect(onlyPolos.rejected[0]).toMatchObject({
      couponCode: 'VERANO10',
      code: 'promotions.not_combinable',
      message: 'No se puede combinar con la promoción 3x2 en polos',
    });
  });

  it('dos de pedido solo se combinan si ambas lo permiten', () => {
    const automatic = promotion({
      promotionClass: 'order',
      publicName: 'Navidad',
      action: { type: 'amount_off_order', amountCents: 2000 },
    });
    const coupon = promotion({
      promotionClass: 'order',
      combinesWithOrder: true,
      action: { type: 'amount_off_order', amountCents: 1000 },
    });
    const result = evaluatePromotions([line('a', 10000)], [candidate(automatic), candidate(coupon, 'MIL')]);
    expect(result.discountCents).toBe(2000);
    expect(result.rejected[0]).toMatchObject({ message: 'No se puede combinar con la promoción Navidad' });
    const both = evaluatePromotions(
      [line('a', 10000)],
      [candidate({ ...automatic, combinesWithOrder: true }), candidate(coupon, 'MIL')],
    );
    expect(both.discountCents).toBe(3000);
  });

  it('el mínimo de una de pedido se mide antes de los otros descuentos de pedido', () => {
    const coupon = promotion({
      promotionClass: 'order',
      combinesWithOrder: true,
      action: { type: 'percentage_off_order', percent: 10 },
    });
    const automatic = promotion({
      promotionClass: 'order',
      combinesWithOrder: true,
      action: { type: 'amount_off_order', amountCents: 500 },
      conditions: [{ type: 'min_subtotal', amountCents: 10000 }],
    });
    const result = evaluatePromotions([line('a', 10500)], [candidate(automatic), candidate(coupon, 'DIEZ')]);
    expect(result.applied.map((a) => a.promotionId)).toEqual([coupon.id, automatic.id]);
    expect(result.discountCents).toBe(1050 + 500);
  });

  it('«detener reglas» corta las de menor prioridad', () => {
    const stopper = promotion({ priority: 5, stopFurtherRules: true, combinesWithOrder: true });
    const lower = promotion({
      promotionClass: 'order',
      priority: 1,
      combinesWithProduct: true,
      action: { type: 'amount_off_order', amountCents: 500 },
    });
    const result = evaluatePromotions([line('a', 10000)], [candidate(stopper), candidate(lower, 'CINCO')]);
    expect(result.discountCents).toBe(2000);
    expect(result.rejected).toEqual([
      expect.objectContaining({ couponCode: 'CINCO', code: 'promotions.not_combinable' }),
    ]);
  });

  it('exclusiva: gana si da más que el resto junto; si no, se informa', () => {
    const regular = promotion({ action: { type: 'percentage_off', percent: 10 } });
    const exclusive = promotion({
      promotionClass: 'order',
      publicName: 'Cyber exclusivo',
      exclusive: true,
      action: { type: 'amount_off_order', amountCents: 3000 },
    });
    const wins = evaluatePromotions([line('a', 10000)], [candidate(regular, 'DIEZ'), candidate(exclusive)]);
    expect(wins.applied.map((a) => a.promotionId)).toEqual([exclusive.id]);
    expect(wins.rejected).toEqual([
      expect.objectContaining({
        couponCode: 'DIEZ',
        message: 'No se puede combinar con la promoción Cyber exclusivo',
      }),
    ]);
    const loses = evaluatePromotions([line('a', 50000)], [candidate(regular), candidate(exclusive, 'CYBER')]);
    expect(loses.applied.map((a) => a.promotionId)).toEqual([regular.id]);
    expect(loses.rejected[0]).toMatchObject({ couponCode: 'CYBER', code: 'promotions.not_combinable' });
    const minimum = promotion({
      promotionClass: 'order',
      exclusive: true,
      action: { type: 'amount_off_order', amountCents: 3000 },
      conditions: [{ type: 'min_subtotal', amountCents: 90000 }],
    });
    const ownReason = evaluatePromotions([line('a', 50000)], [candidate(minimum)]);
    expect(ownReason.rejected[0]!.code).toBe('promotions.minimum_not_reached');
    expect(ownReason.hints[0]!.missingCents).toBe(40000);
  });

  it('carrito vacío: el cupón no aplica a ningún producto', () => {
    const promo = promotion();
    expect(evaluatePromotions([], [candidate(promo, 'X')]).rejected[0]!.code).toBe(
      'promotions.no_eligible_items',
    );
  });
});

describe('elegibilidad y cupones', () => {
  const customer: Shopper = { customerId: 'c1', paidOrders: 0, usageByPromotion: new Map() };
  const code = (overrides: Partial<CouponCodeRecord> = {}): CouponCodeRecord => ({
    id: 'code-1',
    couponId: 'coupon-1',
    promotionId: 'promo',
    kind: 'generic',
    code: 'VERANO20',
    customerId: null,
    usedCount: 0,
    reservedCount: 0,
    usageLimitPerCode: null,
    isActive: true,
    expiresAt: null,
    ...overrides,
  });
  const problemOf = (
    props: PromotionProps,
    coupon: CouponCodeRecord | null = code(),
    shopper: Shopper = customer,
    now = NOW,
  ) => {
    const result = checkCandidate(props, coupon, shopper, now);
    return result.ok ? null : result.problem;
  };

  it('un miembro de alguno de los segmentos puede usarla', () => {
    const props = promotion({
      eligibility: {
        requiresAccount: true,
        firstOrderOnly: false,
        customerIds: [],
        ubigeoPrefixes: [],
        segmentIds: ['seg-a', 'seg-vip'],
      },
    });
    expect(problemOf(props, code(), { ...customer, segmentIds: new Set(['seg-vip']) })).toBeNull();
  });

  it('normaliza códigos', () => {
    expect(normalizeCouponCode(' vrn-7kq2 m9xp ')).toBe('VRN7KQ2M9XP');
    expect(normalizeCouponCode('ab')).toBeNull();
    expect(normalizeCouponCode('ÑANDÚ')).toBeNull();
  });

  it('devuelve la candidata con el menor tope entre máximo por pedido y presupuesto', () => {
    const props = promotion({ maxDiscountCents: 5000, budgetCents: 10000, budgetUsedCents: 7000 });
    const result = checkCandidate(props, code(), customer, NOW);
    expect(result.ok && result.candidate).toEqual({
      promotion: props,
      couponCode: 'VERANO20',
      capCents: 3000,
    });
    const automatic = checkCandidate(promotion(), null, GUEST_SHOPPER, NOW);
    expect(automatic.ok && automatic.candidate.capCents).toBeNull();
  });

  it.each<[string, () => ReturnType<typeof problemOf>, string, string?]>([
    [
      'código de otro cliente',
      () => problemOf(promotion(), code({ customerId: 'otro' })),
      'promotions.code_not_found',
      'El código no existe',
    ],
    [
      'código personal sin sesión',
      () => problemOf(promotion(), code({ customerId: 'c1' }), GUEST_SHOPPER),
      'promotions.login_required',
    ],
    ['código desactivado', () => problemOf(promotion(), code({ isActive: false })), 'promotions.inactive'],
    [
      'código vencido',
      () => problemOf(promotion(), code({ expiresAt: new Date('2026-12-10T12:00:00Z') })),
      'promotions.expired',
      'El código expiró el 10/12/2026',
    ],
    [
      'código usado',
      () => problemOf(promotion(), code({ usageLimitPerCode: 1, reservedCount: 1 })),
      'promotions.code_used_up',
    ],
    ['promoción pausada', () => problemOf(promotion({ status: 'paused' })), 'promotions.inactive'],
    [
      'antes del inicio',
      () => problemOf(promotion({ startsAt: new Date('2026-12-20T05:00:00Z') })),
      'promotions.not_started',
      'El código es válido desde el 20/12/2026',
    ],
    [
      'después del fin',
      () => problemOf(promotion(), code(), customer, new Date('2027-01-02T00:00:00Z')),
      'promotions.expired',
      'El código expiró el 31/12/2026',
    ],
    [
      'requiere cuenta',
      () =>
        problemOf(
          promotion({
            eligibility: {
              requiresAccount: true,
              firstOrderOnly: false,
              customerIds: [],
              ubigeoPrefixes: [],
            },
          }),
          null,
          GUEST_SHOPPER,
        ),
      'promotions.login_required',
    ],
    [
      'cliente fuera de la lista',
      () =>
        problemOf(
          promotion({
            eligibility: {
              requiresAccount: true,
              firstOrderOnly: false,
              customerIds: ['c9'],
              ubigeoPrefixes: [],
            },
          }),
        ),
      'promotions.code_not_found',
    ],
    [
      'no está en el segmento',
      () =>
        problemOf(
          promotion({
            eligibility: {
              requiresAccount: true,
              firstOrderOnly: false,
              customerIds: [],
              ubigeoPrefixes: [],
              segmentIds: ['seg-vip'],
            },
          }),
          code(),
          { ...customer, segmentIds: new Set(['seg-otro']) },
        ),
      'promotions.segment_only',
      'El código no está disponible para tu cuenta',
    ],
    [
      'sin segmentos cargados',
      () =>
        problemOf(
          promotion({
            eligibility: {
              requiresAccount: true,
              firstOrderOnly: false,
              customerIds: [],
              ubigeoPrefixes: [],
              segmentIds: ['seg-vip'],
            },
          }),
          null,
        ),
      'promotions.segment_only',
      'La promoción no está disponible para tu cuenta',
    ],
    [
      'no es su primera compra',
      () =>
        problemOf(
          promotion({
            eligibility: { requiresAccount: true, firstOrderOnly: true, customerIds: [], ubigeoPrefixes: [] },
          }),
          code(),
          { ...customer, paidOrders: 2 },
        ),
      'promotions.first_order_only',
    ],
    [
      'límite total',
      () => problemOf(promotion({ usageLimitTotal: 10, usedCount: 8, reservedCount: 2 })),
      'promotions.usage_limit_reached',
      'El código alcanzó su límite de usos',
    ],
    [
      'ya lo usó una vez',
      () => {
        const props = promotion({ usageLimitPerCustomer: 1 });
        return problemOf(props, code(), { ...customer, usageByPromotion: new Map([[props.id, 1]]) });
      },
      'promotions.already_used',
      'Ya usaste este código',
    ],
    [
      'ya la usó el máximo',
      () => {
        const props = promotion({ usageLimitPerCustomer: 3 });
        return problemOf(props, null, { ...customer, usageByPromotion: new Map([[props.id, 3]]) });
      },
      'promotions.already_used',
      'Ya usaste esta promoción 3 veces (el máximo)',
    ],
    [
      'presupuesto agotado',
      () => problemOf(promotion({ budgetCents: 1000, budgetUsedCents: 1000 }), null),
      'promotions.budget_exhausted',
      'La promoción se agotó',
    ],
    // Parámetro rest: con 4 parámetros Jest esperaría `done` en las filas sin mensaje.
  ])('rechaza: %s', (...row) => {
    const [, run, expectedCode, message] = row;
    const result = run();
    expect(result?.code).toBe(expectedCode);
    if (typeof message === 'string') expect(result?.message).toBe(message);
  });

  it('un invitado sin correo no tiene usos que contar; en el checkout cuentan los de su correo', () => {
    const props = promotion({ usageLimitPerCustomer: 1 });
    expect(problemOf(props, null, GUEST_SHOPPER)).toBeNull();
    expect(
      problemOf(props, null, { ...GUEST_SHOPPER, usageByPromotion: new Map([[props.id, 1]]) })?.code,
    ).toBe('promotions.already_used');
  });
});
