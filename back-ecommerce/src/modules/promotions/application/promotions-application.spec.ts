import {
  ConcurrencyConflictError,
  type DomainError,
  FixedClock,
  type IdGenerator,
  type Result,
} from '@commerce/kernel';

import { type CouponCodeRecord, type Shopper } from '../domain/eligibility';
import { Promotion, type PromotionDefinition, type PromotionProps } from '../domain/promotion';
import {
  ChangePromotionCommand,
  ChangePromotionHandler,
  CreateCouponCodeCommand,
  CreateCouponCodeHandler,
  CreatePromotionCommand,
  CreatePromotionHandler,
  GetPromotionHandler,
  GetPromotionQuery,
  ListPromotionsHandler,
  ListPromotionsQuery,
  SetCouponCodeActiveCommand,
  SetCouponCodeActiveHandler,
} from './commands';
import {
  type CouponCodeRepository,
  type CouponCodeView,
  type NewCouponCode,
  type ProductFacts,
  type PromotionQueries,
  type PromotionRepository,
} from './ports';
import { PromotionEvaluator } from './promotion-evaluator';

const NOW = new Date('2026-12-14T15:00:00Z');

function definition(overrides: Partial<PromotionDefinition> = {}): PromotionDefinition {
  return {
    code: 'NAVIDAD',
    name: 'Navidad',
    publicName: 'Navidad 10 %',
    description: null,
    promotionClass: 'order',
    trigger: 'coupon',
    priority: 0,
    startsAt: new Date('2026-12-01T05:00:00Z'),
    endsAt: new Date('2026-12-31T05:00:00Z'),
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
    excludeDiscountedItems: false,
    conditionLogic: 'all',
    conditions: [],
    action: { type: 'percentage_off_order', percent: 10 },
    targets: [],
    eligibility: { requiresAccount: false, firstOrderOnly: false, customerIds: [], ubigeoPrefixes: [] },
    ...overrides,
  };
}

class InMemoryPromotions implements PromotionRepository, CouponCodeRepository, PromotionQueries {
  readonly rows = new Map<string, PromotionProps>();
  readonly codes: (CouponCodeRecord & { createdAt: Date })[] = [];
  readonly terms = new Set(['terms-1']);
  readonly customers = new Set(['customer-1']);
  readonly facts = new Map<string, ProductFacts>();
  shopperData: Omit<Shopper, 'customerId'> = { paidOrders: 0, usageByPromotion: new Map() };

  findById(id: string): Promise<Promotion | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : Promotion.restore(row));
  }
  save(promotion: Promotion, expectedVersion: number | null): Promise<'saved' | 'code_taken'> {
    const props = promotion.snapshot();
    if ([...this.rows.values()].some((row) => row.code === props.code && row.id !== props.id)) {
      return Promise.resolve('code_taken');
    }
    const stored = this.rows.get(props.id);
    if (expectedVersion !== null && stored?.version !== expectedVersion) {
      throw new ConcurrencyConflictError('Promotion', props.id);
    }
    this.rows.set(props.id, { ...props, version: expectedVersion === null ? 0 : expectedVersion + 1 });
    return Promise.resolve('saved');
  }
  create(code: NewCouponCode): Promise<'created' | 'code_taken'> {
    if (this.codes.some((existing) => existing.code === code.code)) return Promise.resolve('code_taken');
    this.codes.push({
      id: code.codeId,
      couponId: code.couponId,
      promotionId: code.promotionId,
      kind: code.kind,
      code: code.code,
      customerId: code.customerId,
      usedCount: 0,
      reservedCount: 0,
      usageLimitPerCode: code.usageLimitPerCode,
      isActive: true,
      expiresAt: code.expiresAt,
      createdAt: NOW,
    });
    return Promise.resolve('created');
  }
  setActive(promotionId: string, codeId: string, isActive: boolean): Promise<boolean> {
    const index = this.codes.findIndex((code) => code.id === codeId && code.promotionId === promotionId);
    if (index < 0) return Promise.resolve(false);
    this.codes[index] = { ...this.codes[index]!, isActive };
    return Promise.resolve(true);
  }
  activeAutomatic(): Promise<PromotionProps[]> {
    return Promise.resolve(
      [...this.rows.values()].filter((p) => p.trigger === 'automatic' && p.status === 'active'),
    );
  }
  couponCodes(codes: readonly string[]): Promise<{ code: CouponCodeRecord; promotion: PromotionProps }[]> {
    return Promise.resolve(
      this.codes
        .filter((code) => codes.includes(code.code))
        .map((code) => ({ code, promotion: this.rows.get(code.promotionId)! })),
    );
  }
  shopper({ customerId }: { customerId: string | null }): Promise<Shopper> {
    return Promise.resolve({ customerId, ...this.shopperData });
  }
  productFacts(): Promise<Map<string, ProductFacts>> {
    return Promise.resolve(this.facts);
  }
  list(): Promise<{ items: never[]; total: number }> {
    return Promise.resolve({ items: [], total: this.rows.size });
  }
  couponCodesOf(promotionId: string): Promise<CouponCodeView[]> {
    return Promise.resolve(this.codes.filter((code) => code.promotionId === promotionId));
  }
  publishedTermsExist(id: string): Promise<boolean> {
    return Promise.resolve(this.terms.has(id));
  }
  customerExists(id: string): Promise<boolean> {
    return Promise.resolve(this.customers.has(id));
  }
}

function setup() {
  const clock = new FixedClock(NOW);
  let counter = 0;
  const ids: IdGenerator = { next: () => `id-${++counter}` };
  const store = new InMemoryPromotions();
  return {
    store,
    create: new CreatePromotionHandler(store, store, ids),
    change: new ChangePromotionHandler(store, store, clock),
    createCode: new CreateCouponCodeHandler(store, store, store, ids),
    setActive: new SetCouponCodeActiveHandler(store),
    list: new ListPromotionsHandler(store, clock),
    get: new GetPromotionHandler(store, store, clock),
    evaluator: new PromotionEvaluator(store),
  };
}

function value<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(`Se esperaba ok: ${result.error.code}`);
  return result.value;
}

const codeOf = <T>(result: Result<T, DomainError>) => (result.ok ? undefined : result.error.code);

describe('backoffice de promociones', () => {
  it('crea en borrador, edita, activa, pausa y archiva con la versión que vio el usuario', async () => {
    const t = setup();
    const created = value(await t.create.execute(new CreatePromotionCommand(definition(), 'staff-1')));
    expect(created).toEqual({ id: 'id-1', version: 0 });
    expect(codeOf(await t.create.execute(new CreatePromotionCommand(definition(), 'staff-1')))).toBe(
      'promotions.code_taken',
    );

    const updated = value(
      await t.change.execute(
        new ChangePromotionCommand(created.id, 0, {
          kind: 'update',
          definition: definition({ name: 'Navidad 2026' }),
        }),
      ),
    );
    expect(updated.version).toBe(1);
    expect(codeOf(await t.change.execute(new ChangePromotionCommand(created.id, 0, { kind: 'pause' })))).toBe(
      'promotions.version_mismatch',
    );
    expect(
      value(await t.change.execute(new ChangePromotionCommand(created.id, 1, { kind: 'activate' }))).version,
    ).toBe(2);
    expect(
      codeOf(await t.change.execute(new ChangePromotionCommand(created.id, 2, { kind: 'activate' }))),
    ).toBe(undefined);
    value(await t.change.execute(new ChangePromotionCommand(created.id, 3, { kind: 'pause' })));
    value(await t.change.execute(new ChangePromotionCommand(created.id, 4, { kind: 'archive' })));
    const detail = value(await t.get.execute(new GetPromotionQuery(created.id)));
    expect(detail).toMatchObject({
      name: 'Navidad 2026',
      status: 'archived',
      effectiveStatus: 'archived',
      couponCodes: [],
    });
    expect(
      await t.list.execute(new ListPromotionsQuery({ text: null, status: null, page: 1, pageSize: 20 })),
    ).toEqual({
      items: [],
      total: 1,
    });
  });

  it('rechaza definiciones inválidas, T&C no publicados y promociones inexistentes', async () => {
    const t = setup();
    expect(codeOf(await t.create.execute(new CreatePromotionCommand(definition({ code: '' }), 's')))).toBe(
      'promotions.invalid_code',
    );
    expect(
      codeOf(await t.create.execute(new CreatePromotionCommand(definition({ termsVersionId: 'nope' }), 's'))),
    ).toBe('promotions.terms_not_found');
    const ok = value(
      await t.create.execute(new CreatePromotionCommand(definition({ termsVersionId: 'terms-1' }), 's')),
    );
    expect(
      codeOf(
        await t.change.execute(
          new ChangePromotionCommand(ok.id, 0, {
            kind: 'update',
            definition: definition({ termsVersionId: 'x' }),
          }),
        ),
      ),
    ).toBe('promotions.terms_not_found');
    expect(
      codeOf(
        await t.change.execute(
          new ChangePromotionCommand(ok.id, 0, {
            kind: 'update',
            definition: definition({ priority: 9999 }),
          }),
        ),
      ),
    ).toBe('promotions.invalid_priority');
    expect(codeOf(await t.change.execute(new ChangePromotionCommand('nope', 0, { kind: 'pause' })))).toBe(
      'promotions.not_found',
    );
    expect(codeOf(await t.get.execute(new GetPromotionQuery('nope')))).toBe('promotions.not_found');

    // Renombrar el código a uno que ya existe.
    value(await t.create.execute(new CreatePromotionCommand(definition({ code: 'OTRA' }), 's')));
    expect(
      codeOf(
        await t.change.execute(
          new ChangePromotionCommand(ok.id, 0, { kind: 'update', definition: definition({ code: 'OTRA' }) }),
        ),
      ),
    ).toBe('promotions.code_taken');
  });

  it('administra los códigos de una promoción por cupón', async () => {
    const t = setup();
    const promo = value(await t.create.execute(new CreatePromotionCommand(definition(), 's')));
    const generic = value(
      await t.createCode.execute(new CreateCouponCodeCommand(promo.id, 'navidad-10', null, 100, null)),
    );
    expect(generic.code).toBe('NAVIDAD10');
    const personal = value(
      await t.createCode.execute(new CreateCouponCodeCommand(promo.id, 'PERDON-ROSA', 'customer-1', 1, null)),
    );
    expect(t.store.codes.find((code) => code.id === personal.id)?.kind).toBe('customer_bound');

    const cases: [CreateCouponCodeCommand, string][] = [
      [new CreateCouponCodeCommand(promo.id, '¿?', null, null, null), 'promotions.invalid_coupon_code'],
      [new CreateCouponCodeCommand(promo.id, 'VALIDO', null, 0, null), 'promotions.invalid_limit'],
      [new CreateCouponCodeCommand('nope', 'VALIDO', null, null, null), 'promotions.not_found'],
      [new CreateCouponCodeCommand(promo.id, 'VALIDO', 'nadie', null, null), 'promotions.customer_not_found'],
      [new CreateCouponCodeCommand(promo.id, 'NAVIDAD10', null, null, null), 'promotions.coupon_code_taken'],
    ];
    for (const [command, code] of cases) expect(codeOf(await t.createCode.execute(command))).toBe(code);

    const automatic = value(
      await t.create.execute(
        new CreatePromotionCommand(definition({ code: 'AUTO', trigger: 'automatic' }), 's'),
      ),
    );
    expect(
      codeOf(
        await t.createCode.execute(new CreateCouponCodeCommand(automatic.id, 'AUTO1', null, null, null)),
      ),
    ).toBe('promotions.not_coupon_trigger');

    expect(
      value(await t.setActive.execute(new SetCouponCodeActiveCommand(promo.id, generic.id, false))),
    ).toBeUndefined();
    expect(
      codeOf(await t.setActive.execute(new SetCouponCodeActiveCommand(automatic.id, generic.id, true))),
    ).toBe('promotions.coupon_code_not_found');
    const detail = value(await t.get.execute(new GetPromotionQuery(promo.id)));
    expect(detail.couponCodes.map((code) => [code.code, code.isActive])).toEqual([
      ['NAVIDAD10', false],
      ['PERDONROSA', true],
    ]);

    value(await t.change.execute(new ChangePromotionCommand(promo.id, 0, { kind: 'archive' })));
    expect(
      codeOf(await t.createCode.execute(new CreateCouponCodeCommand(promo.id, 'TARDE', null, null, null))),
    ).toBe('promotions.archived');
  });
});

describe('evaluador de promociones', () => {
  const line = {
    lineId: 'l1',
    variantId: 'v1',
    productId: 'p1',
    unitPriceCents: 10000,
    quantity: 1,
    compareAtPriceCents: null,
  };

  async function active(t: ReturnType<typeof setup>, overrides: Partial<PromotionDefinition>, code?: string) {
    const created = value(
      await t.create.execute(
        new CreatePromotionCommand(definition({ termsVersionId: 'terms-1', ...overrides }), 's'),
      ),
    );
    value(await t.change.execute(new ChangePromotionCommand(created.id, 0, { kind: 'activate' })));
    if (code !== undefined)
      value(await t.createCode.execute(new CreateCouponCodeCommand(created.id, code, null, null, null)));
    return created.id;
  }

  it('informa cada código: aplicado, inválido, repetido de la misma promoción o sin beneficio', async () => {
    const t = setup();
    const id = await active(t, { code: 'DIEZ' }, 'DIEZ');
    value(await t.createCode.execute(new CreateCouponCodeCommand(id, 'DIEZB', null, null, null)));
    await active(
      t,
      {
        code: 'TAZAS',
        promotionClass: 'product',
        action: { type: 'percentage_off', percent: 50 },
        targets: [{ role: 'apply', kind: 'category', refId: 'tazas', exclude: false }],
      },
      'TAZAS',
    );
    await active(
      t,
      {
        code: 'PRIMERA',
        eligibility: { requiresAccount: true, firstOrderOnly: true, customerIds: [], ubigeoPrefixes: [] },
      },
      'PRIMERA',
    );
    t.store.facts.set('p1', { categoryIds: ['polos'], brandId: null, tags: [] });

    const evaluation = await t.evaluator.evaluate({
      lines: [line],
      couponCodes: ['diez', 'DIEZB', 'TAZAS', 'PRIMERA', '¡!'],
      customerId: null,
      now: NOW,
      shipping: null,
    });
    expect(evaluation.coupons.map((c) => [c.code, c.status, c.reason])).toEqual([
      ['DIEZ', 'applied', null],
      ['DIEZB', 'invalid', 'promotions.duplicate_promotion'],
      ['TAZAS', 'not_applied', 'promotions.no_eligible_items'],
      ['PRIMERA', 'invalid', 'promotions.login_required'],
      ['¡!', 'invalid', 'promotions.code_not_found'],
    ]);
    expect(evaluation.result.discountCents).toBe(1000);
  });

  it('usa el historial del cliente (primera compra) y las automáticas vigentes', async () => {
    const t = setup();
    await active(t, {
      code: 'AUTO',
      trigger: 'automatic',
      action: { type: 'amount_off_order', amountCents: 500 },
    });
    await active(
      t,
      {
        code: 'PRIMERA',
        eligibility: { requiresAccount: true, firstOrderOnly: true, customerIds: [], ubigeoPrefixes: [] },
      },
      'PRIMERA',
    );
    t.store.shopperData = { paidOrders: 1, usageByPromotion: new Map() };
    const evaluation = await t.evaluator.evaluate({
      lines: [line],
      couponCodes: ['PRIMERA'],
      customerId: 'customer-1',
      now: NOW,
      shipping: null,
    });
    expect(evaluation.coupons[0]).toMatchObject({ status: 'invalid', reason: 'promotions.first_order_only' });
    expect(evaluation.result.applied.map((a) => a.code)).toEqual(['AUTO']);
    const empty = await t.evaluator.evaluate({
      lines: [],
      couponCodes: [],
      customerId: null,
      now: NOW,
      shipping: null,
    });
    expect(empty.result.discountCents).toBe(0);
  });

  it('un código de una promoción que ya no es por cupón se trata como inexistente', async () => {
    const t = setup();
    const id = await active(t, {}, 'VIEJO');
    t.store.rows.set(id, { ...t.store.rows.get(id)!, trigger: 'automatic' });
    const evaluation = await t.evaluator.evaluate({
      lines: [line],
      couponCodes: ['VIEJO'],
      customerId: null,
      now: NOW,
      shipping: null,
    });
    expect(evaluation.coupons[0]!.reason).toBe('promotions.code_not_found');
  });

  it('el cupón válido que no supera a una exclusiva queda sin aplicar con su motivo', async () => {
    const t = setup();
    await active(t, {
      code: 'EXCL',
      trigger: 'automatic',
      exclusive: true,
      action: { type: 'amount_off_order', amountCents: 5000 },
    });
    await active(t, { code: 'CUPON' }, 'CUPON');
    const evaluation = await t.evaluator.evaluate({
      lines: [line],
      couponCodes: ['CUPON'],
      customerId: null,
      now: NOW,
      shipping: null,
    });
    expect(evaluation.coupons[0]).toMatchObject({
      status: 'not_applied',
      reason: 'promotions.not_combinable',
    });
  });
});
