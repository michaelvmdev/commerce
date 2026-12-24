import {
  approvalDecidedV1,
  approvalPoliciesChangedV1,
  type ApprovalRequestedV1,
  createIntegrationEvent,
  priceChangedV1,
  type SelectablePolicy,
} from '@commerce/contracts';
import {
  ConcurrencyConflictError,
  type DomainError,
  FixedClock,
  type IdGenerator,
  type Result,
} from '@commerce/kernel';

import { type OutboxMessage } from '../../../shared/application/outbox';
import { type CouponCodeRecord, type Shopper } from '../domain/eligibility';
import { Promotion, type PromotionDefinition, type PromotionProps } from '../domain/promotion';
import { promotionDiscountPercent } from '../domain/promotion-approval';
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
  type PromotionApprovalPolicies,
  type PromotionQueries,
  type PromotionRepository,
} from './ports';
import { approvalRequestedMessage, PromotionApprovalEvents } from './promotion-approvals';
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

const STAFF = { userId: 'staff-1', name: 'Mía Marketing' };

class InMemoryPolicies implements PromotionApprovalPolicies {
  policies: SelectablePolicy[] = [];
  version = 0;
  current(): Promise<SelectablePolicy[]> {
    return Promise.resolve(this.policies);
  }
  replace(policies: readonly SelectablePolicy[], version: number): Promise<boolean> {
    if (version <= this.version) return Promise.resolve(false);
    this.policies = [...policies];
    this.version = version;
    return Promise.resolve(true);
  }
}

class InMemoryPromotions implements PromotionRepository, CouponCodeRepository, PromotionQueries {
  readonly rows = new Map<string, PromotionProps>();
  readonly codes: (CouponCodeRecord & { createdAt: Date })[] = [];
  readonly terms = new Set(['terms-1']);
  readonly customers = new Set(['customer-1']);
  readonly facts = new Map<string, ProductFacts>();
  shopperData: Omit<Shopper, 'customerId'> = { paidOrders: 0, usageByPromotion: new Map() };
  readonly outbox: OutboxMessage[] = [];

  findById(id: string): Promise<Promotion | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : Promotion.restore(row));
  }
  findByApprovalRequest(requestId: string): Promise<Promotion | null> {
    const row = [...this.rows.values()].find((candidate) => candidate.approval?.requestId === requestId);
    return Promise.resolve(row === undefined ? null : Promotion.restore(row));
  }
  save(
    promotion: Promotion,
    expectedVersion: number | null,
    outbox: readonly OutboxMessage[] = [],
  ): Promise<'saved' | 'code_taken'> {
    const props = promotion.snapshot();
    if ([...this.rows.values()].some((row) => row.code === props.code && row.id !== props.id)) {
      return Promise.resolve('code_taken');
    }
    const stored = this.rows.get(props.id);
    if (expectedVersion !== null && stored?.version !== expectedVersion) {
      throw new ConcurrencyConflictError('Promotion', props.id);
    }
    this.rows.set(props.id, { ...props, version: expectedVersion === null ? 0 : expectedVersion + 1 });
    this.outbox.push(...outbox);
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
  readonly segments = new Set<string>();
  missingSegments(ids: readonly string[]): Promise<string[]> {
    return Promise.resolve(ids.filter((id) => !this.segments.has(id)));
  }
}

function setup(uuidIds = false) {
  const clock = new FixedClock(NOW);
  let counter = 0;
  const ids: IdGenerator = {
    next: () =>
      uuidIds ? `0193a1b2-c3d4-7e5f-8a6b-${String(++counter).padStart(12, '0')}` : `id-${++counter}`,
  };
  const store = new InMemoryPromotions();
  const policies = new InMemoryPolicies();
  return {
    store,
    create: new CreatePromotionHandler(store, store, ids),
    policies,
    change: new ChangePromotionHandler(store, store, policies, clock, ids),
    createCode: new CreateCouponCodeHandler(store, store, store, ids),
    setActive: new SetCouponCodeActiveHandler(store),
    list: new ListPromotionsHandler(store, clock),
    get: new GetPromotionHandler(store, store, clock),
    evaluator: new PromotionEvaluator(store),
    approvals: new PromotionApprovalEvents(store, policies, clock),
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
    expect(created).toEqual({ id: 'id-1', version: 0, status: 'draft' });
    expect(codeOf(await t.create.execute(new CreatePromotionCommand(definition(), 'staff-1')))).toBe(
      'promotions.code_taken',
    );

    const updated = value(
      await t.change.execute(
        new ChangePromotionCommand(
          created.id,
          0,
          {
            kind: 'update',
            definition: definition({ name: 'Navidad 2026' }),
          },
          STAFF,
        ),
      ),
    );
    expect(updated.version).toBe(1);
    expect(
      codeOf(await t.change.execute(new ChangePromotionCommand(created.id, 0, { kind: 'pause' }, STAFF))),
    ).toBe('promotions.version_mismatch');
    expect(
      value(await t.change.execute(new ChangePromotionCommand(created.id, 1, { kind: 'activate' }, STAFF)))
        .version,
    ).toBe(2);
    expect(
      codeOf(await t.change.execute(new ChangePromotionCommand(created.id, 2, { kind: 'activate' }, STAFF))),
    ).toBe(undefined);
    value(await t.change.execute(new ChangePromotionCommand(created.id, 3, { kind: 'pause' }, STAFF)));
    value(await t.change.execute(new ChangePromotionCommand(created.id, 4, { kind: 'archive' }, STAFF)));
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

  it('los segmentos de la elegibilidad deben existir', async () => {
    const t = setup();
    const known = '0193a1b2-c3d4-7e5f-8a6b-0000000000a1';
    const unknown = '0193a1b2-c3d4-7e5f-8a6b-0000000000a2';
    t.store.segments.add(known);
    const eligibility = (segmentIds: string[]) => ({
      requiresAccount: false,
      firstOrderOnly: false,
      customerIds: [],
      ubigeoPrefixes: [],
      segmentIds,
    });
    const missing = await t.create.execute(
      new CreatePromotionCommand(definition({ eligibility: eligibility([known, unknown]) }), 's'),
    );
    expect(!missing.ok && missing.error).toMatchObject({
      code: 'promotions.segment_not_found',
      details: { segmentIds: [unknown] },
    });
    expect(
      (
        await t.create.execute(
          new CreatePromotionCommand(definition({ eligibility: eligibility([known]) }), 's'),
        )
      ).ok,
    ).toBe(true);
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
          new ChangePromotionCommand(
            ok.id,
            0,
            {
              kind: 'update',
              definition: definition({ termsVersionId: 'x' }),
            },
            STAFF,
          ),
        ),
      ),
    ).toBe('promotions.terms_not_found');
    expect(
      codeOf(
        await t.change.execute(
          new ChangePromotionCommand(
            ok.id,
            0,
            {
              kind: 'update',
              definition: definition({ priority: 9999 }),
            },
            STAFF,
          ),
        ),
      ),
    ).toBe('promotions.invalid_priority');
    expect(
      codeOf(await t.change.execute(new ChangePromotionCommand('nope', 0, { kind: 'pause' }, STAFF))),
    ).toBe('promotions.not_found');
    expect(codeOf(await t.get.execute(new GetPromotionQuery('nope')))).toBe('promotions.not_found');

    // Renombrar el código a uno que ya existe.
    value(await t.create.execute(new CreatePromotionCommand(definition({ code: 'OTRA' }), 's')));
    expect(
      codeOf(
        await t.change.execute(
          new ChangePromotionCommand(
            ok.id,
            0,
            { kind: 'update', definition: definition({ code: 'OTRA' }) },
            STAFF,
          ),
        ),
      ),
    ).toBe('promotions.code_taken');
  });

  it('no edita ni agrega códigos a una promoción del canje de puntos', async () => {
    const t = setup();
    const promo = value(await t.create.execute(new CreatePromotionCommand(definition(), 's')));
    t.store.rows.set(promo.id, { ...t.store.rows.get(promo.id)!, managedBy: 'loyalty' });
    expect(
      codeOf(await t.change.execute(new ChangePromotionCommand(promo.id, 0, { kind: 'pause' }, STAFF))),
    ).toBe('promotions.managed');
    expect(
      codeOf(await t.createCode.execute(new CreateCouponCodeCommand(promo.id, 'PUNTOS-X', null, 1, null))),
    ).toBe('promotions.managed');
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

    value(await t.change.execute(new ChangePromotionCommand(promo.id, 0, { kind: 'archive' }, STAFF)));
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
    value(await t.change.execute(new ChangePromotionCommand(created.id, 0, { kind: 'activate' }, STAFF)));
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

describe('aprobación de promociones (motor del ERP)', () => {
  const POLICY: SelectablePolicy = {
    name: 'Descuento desde 30 %',
    conditions: { minDiscountPercent: 30 },
    priority: 10,
    validFrom: null,
    validTo: null,
  };
  const STAFF_UUID = { userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000ff', name: 'Mía Marketing' };
  const MANAGER = { userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000ee', name: 'Gerente' };

  async function pendingPromotion(percent = 40) {
    const t = setup(true);
    t.policies.policies = [POLICY];
    const created = value(
      await t.create.execute(
        new CreatePromotionCommand(
          definition({ action: { type: 'percentage_off_order', percent } }),
          'staff-1',
        ),
      ),
    );
    const ref = value(
      await t.change.execute(new ChangePromotionCommand(created.id, 0, { kind: 'activate' }, STAFF_UUID)),
    );
    return { t, id: created.id, ref };
  }

  const requests = (outbox: readonly OutboxMessage[]) =>
    outbox
      .filter((m) => m.eventType === 'ApprovalRequested')
      .map((m) => m.payload as ApprovalRequestedV1['payload']);

  const decided = (
    requestId: string,
    outcome: 'approved' | 'rejected' | 'cancelled',
    comment: string | null = null,
  ) =>
    createIntegrationEvent(
      approvalDecidedV1,
      { eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000000d1', occurredAt: NOW },
      {
        requestId,
        documentType: 'ecommerce_promotion',
        documentId: 'promo',
        documentVersion: 1,
        outcome,
        automatic: false,
        decidedBy: outcome === 'cancelled' ? null : MANAGER,
        comment,
        decidedAt: NOW.toISOString(),
      },
    );

  it('un descuento bajo el umbral se activa sin pedir aprobación', async () => {
    const { t, ref } = await pendingPromotion(10);
    expect(ref.status).toBe('active');
    expect(t.store.outbox).toEqual([]);
  });

  it('un descuento alto queda pendiente, pide aprobación y se activa al aprobarla', async () => {
    const { t, id, ref } = await pendingPromotion();
    expect(ref).toEqual({ id, version: 1, status: 'pending_approval' });
    const [request] = requests(t.store.outbox);
    expect(request).toMatchObject({
      documentType: 'ecommerce_promotion',
      documentId: id,
      documentVersion: 1,
      requestedBy: STAFF_UUID,
      title: 'Promoción NAVIDAD — Navidad',
      facts: { amountCents: null, currency: 'PEN', discountPercent: 40 },
    });
    expect(request!.summary).toEqual(
      expect.arrayContaining([{ label: 'Beneficio', value: '40 % de descuento en el pedido' }]),
    );

    // Mientras espera, no se activa de nuevo ni se edita.
    expect(
      codeOf(await t.change.execute(new ChangePromotionCommand(id, 1, { kind: 'activate' }, STAFF))),
    ).toBe('promotions.approval_pending');
    expect(
      codeOf(
        await t.change.execute(
          new ChangePromotionCommand(id, 1, { kind: 'update', definition: definition() }, STAFF),
        ),
      ),
    ).toBe('promotions.not_editable');

    expect(value(await t.approvals.handle(decided(request!.requestId, 'approved', 'Ok')))).toBe('applied');
    expect(t.store.rows.get(id)).toMatchObject({
      status: 'active',
      version: 2,
      approval: { requestId: request!.requestId, status: 'approved', comment: 'Ok', decidedBy: 'Gerente' },
    });
    expect(value(await t.approvals.handle(decided(request!.requestId, 'approved')))).toBe('stale');

    // Pausar y reanudar sin cambios no pide otra aprobación; editar sí.
    value(await t.change.execute(new ChangePromotionCommand(id, 2, { kind: 'pause' }, STAFF_UUID)));
    expect(
      value(await t.change.execute(new ChangePromotionCommand(id, 3, { kind: 'activate' }, STAFF_UUID)))
        .status,
    ).toBe('active');
    value(await t.change.execute(new ChangePromotionCommand(id, 4, { kind: 'pause' }, STAFF_UUID)));
    value(
      await t.change.execute(
        new ChangePromotionCommand(
          id,
          5,
          {
            kind: 'update',
            definition: definition({ action: { type: 'percentage_off_order', percent: 50 } }),
          },
          STAFF_UUID,
        ),
      ),
    );
    expect(
      value(await t.change.execute(new ChangePromotionCommand(id, 6, { kind: 'activate' }, STAFF_UUID)))
        .status,
    ).toBe('pending_approval');
    expect(requests(t.store.outbox)).toHaveLength(2);
  });

  it('rechazada o cancelada vuelve a borrador con el comentario', async () => {
    const { t, id } = await pendingPromotion();
    const [request] = requests(t.store.outbox);
    expect(value(await t.approvals.handle(decided(request!.requestId, 'rejected', 'Muy alto')))).toBe(
      'applied',
    );
    expect(t.store.rows.get(id)).toMatchObject({
      status: 'draft',
      approval: { status: 'rejected', comment: 'Muy alto', decidedBy: 'Gerente' },
    });

    const again = value(
      await t.change.execute(new ChangePromotionCommand(id, 2, { kind: 'activate' }, STAFF_UUID)),
    );
    expect(again.status).toBe('pending_approval');
    const second = requests(t.store.outbox)[1]!;
    expect(value(await t.approvals.handle(decided(second.requestId, 'cancelled')))).toBe('applied');
    expect(t.store.rows.get(id)).toMatchObject({ status: 'draft', approval: { status: 'withdrawn' } });
  });

  it('retirar o archivar avisa al ERP; la decisión que llega tarde se ignora', async () => {
    const { t, id } = await pendingPromotion();
    const [request] = requests(t.store.outbox);
    const withdrawn = value(
      await t.change.execute(
        new ChangePromotionCommand(
          id,
          1,
          { kind: 'withdraw_approval', reason: 'Cambio de planes' },
          STAFF_UUID,
        ),
      ),
    );
    expect(withdrawn.status).toBe('draft');
    expect(t.store.outbox.at(-1)).toMatchObject({
      eventType: 'ApprovalWithdrawn',
      aggregateId: id,
      payload: { requestId: request!.requestId, reason: 'Cambio de planes', withdrawnBy: STAFF_UUID },
    });
    expect(value(await t.approvals.handle(decided(request!.requestId, 'approved')))).toBe('stale');
    expect(
      codeOf(
        await t.change.execute(
          new ChangePromotionCommand(id, 2, { kind: 'withdraw_approval', reason: null }, STAFF),
        ),
      ),
    ).toBe('promotions.no_pending_approval');
    // Una decisión de una solicitud desconocida tampoco hace nada.
    expect(value(await t.approvals.handle(decided('0193a1b2-c3d4-7e5f-8a6b-0000000000aa', 'approved')))).toBe(
      'stale',
    );

    value(await t.change.execute(new ChangePromotionCommand(id, 2, { kind: 'activate' }, STAFF_UUID)));
    value(await t.change.execute(new ChangePromotionCommand(id, 3, { kind: 'archive' }, STAFF_UUID)));
    expect(t.store.outbox.at(-1)).toMatchObject({
      eventType: 'ApprovalWithdrawn',
      payload: { reason: 'Promoción archivada' },
    });
    expect(t.store.rows.get(id)).toMatchObject({ status: 'archived', approval: { status: 'withdrawn' } });
  });

  it('aprobada después de su fecha de fin, queda en borrador para corregirla', () => {
    const props: PromotionProps = {
      ...definition(),
      id: 'p',
      status: 'pending_approval',
      approval: { requestId: 'r', status: 'pending', comment: null, decidedBy: null, decidedAt: null },
      usedCount: 0,
      reservedCount: 0,
      budgetUsedCents: 0,
      createdByStaffId: null,
      version: 1,
    };
    const promotion = Promotion.restore(props);
    const effect = promotion.applyApprovalDecision({
      requestId: 'r',
      outcome: 'approved',
      decidedBy: null,
      comment: null,
      decidedAt: NOW,
      now: new Date('2027-01-05T00:00:00Z'),
    });
    expect(effect).toBe('approved_but_ended');
    expect(promotion.snapshot()).toMatchObject({ status: 'draft', approval: { status: 'approved' } });
  });

  it('guarda la copia de las políticas y descarta fotos viejas u otros documentos', async () => {
    const t = setup(true);
    const policies = (version: number, documentType = 'ecommerce_promotion') =>
      createIntegrationEvent(
        approvalPoliciesChangedV1,
        { eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000000c1', occurredAt: NOW },
        {
          documentType,
          policies: [{ policyId: '0193a1b2-c3d4-7e5f-8a6b-0000000000c2', ...POLICY }],
          version,
        },
      );
    expect(value(await t.approvals.handle(policies(5)))).toBe('applied');
    expect(t.policies.policies).toEqual([POLICY]);
    expect(value(await t.approvals.handle(policies(5)))).toBe('stale');
    expect(codeOf(await t.approvals.handle(policies(9, 'ecommerce_other')))).toBe(
      'integration.unsupported_document_type',
    );
    const otherDecision = { ...decided('0193a1b2-c3d4-7e5f-8a6b-0000000000aa', 'approved') };
    expect(
      codeOf(
        await t.approvals.handle({
          ...otherDecision,
          payload: { ...otherDecision.payload, documentType: 'ecommerce_other' },
        }),
      ),
    ).toBe('integration.unsupported_document_type');
    const price = createIntegrationEvent(
      priceChangedV1,
      { eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000000c3', occurredAt: NOW },
      {
        variantId: '0193a1b2-c3d4-7e5f-8a6b-0000000000c4',
        priceListCode: 'DEFAULT',
        currency: 'PEN',
        priceCents: 100,
        compareAtPriceCents: null,
        minimumPriceCents: null,
        taxCategory: 'gravado',
        validFrom: null,
        validTo: null,
        version: 1,
      },
    );
    expect(codeOf(await t.approvals.handle(price))).toBe('integration.unsupported_event');
  });

  it('arma el resumen para quien aprueba con cada tipo de beneficio y límite', () => {
    const summaryOf = (overrides: Partial<PromotionProps>) => {
      const message = approvalRequestedMessage(
        {
          ...definition(),
          id: '0193a1b2-c3d4-7e5f-8a6b-0000000000a1',
          status: 'pending_approval',
          approval: null,
          usedCount: 0,
          reservedCount: 0,
          budgetUsedCents: 0,
          createdByStaffId: null,
          version: 3,
          ...overrides,
        },
        '0193a1b2-c3d4-7e5f-8a6b-0000000000a2',
        STAFF_UUID,
        '0193a1b2-c3d4-7e5f-8a6b-0000000000a3',
        NOW,
      );
      const payload = message.payload as ApprovalRequestedV1['payload'];
      return Object.fromEntries(payload.summary.map((line) => [line.label, line.value]));
    };
    const benefit = (action: PromotionDefinition['action']) => summaryOf({ action })['Beneficio'];
    expect(benefit({ type: 'percentage_off', percent: 35 })).toBe('35 % de descuento por unidad');
    expect(benefit({ type: 'amount_off_each', amountCents: 1_000 })).toBe('S/ 10.00 menos por unidad');
    expect(benefit({ type: 'fixed_price', priceCents: 4_990 })).toBe('Precio fijo de S/ 49.90');
    expect(benefit({ type: 'buy_x_get_y', buy: 2, get: 1, getPercent: 100 })).toBe(
      'Compra 2 y lleva 1 con 100 % de descuento',
    );
    expect(benefit({ type: 'amount_off_order', amountCents: 2_000 })).toBe('S/ 20.00 menos en el pedido');
    expect(
      benefit({
        type: 'tiered_order',
        tiers: [
          { minSubtotalCents: 10_000, amountCents: 1_000, percent: null },
          { minSubtotalCents: 20_000, amountCents: null, percent: 15 },
        ],
      }),
    ).toBe('desde S/ 100.00: S/ 10.00; desde S/ 200.00: 15 %');
    expect(benefit({ type: 'free_shipping', methodCodes: [] })).toBe('Envío gratis');
    expect(benefit({ type: 'amount_off_shipping', amountCents: 500, methodCodes: [] })).toBe(
      'S/ 5.00 menos en el envío',
    );

    const limited = summaryOf({
      trigger: 'automatic',
      endsAt: null,
      budgetCents: 500_000,
      maxDiscountCents: 3_000,
      usageLimitTotal: 100,
      usageLimitPerCustomer: 1,
      exclusive: true,
      action: { type: 'amount_off_each', amountCents: 500 },
    });
    expect(limited).toMatchObject({
      Tipo: 'order · automática',
      'Descuento estimado': 'Depende del precio de cada producto',
      Presupuesto: 'S/ 5,000.00',
      'Tope de descuento por pedido': 'S/ 30.00',
      'Usos totales': '100',
      'Usos por cliente': '1',
      Exclusiva: 'Sí',
    });
    expect(limited['Vigencia']).toContain('sin fin');
    expect(summaryOf({})).toMatchObject({
      Presupuesto: 'Sin límite',
      'Usos totales': 'Sin límite',
      Exclusiva: 'No',
    });
  });

  it('estima el porcentaje de descuento de cada acción (null = depende del precio)', () => {
    const percent = (
      action: PromotionDefinition['action'],
      conditions: PromotionDefinition['conditions'] = [],
    ) => promotionDiscountPercent(definition({ action, conditions }));
    expect(percent({ type: 'percentage_off', percent: 25 })).toBe(25);
    expect(percent({ type: 'buy_x_get_y', buy: 1, get: 1, getPercent: 100 })).toBe(50);
    expect(percent({ type: 'buy_x_get_y', buy: 2, get: 1, getPercent: 100 })).toBe(33.33);
    expect(percent({ type: 'amount_off_each', amountCents: 1_000 })).toBeNull();
    expect(percent({ type: 'fixed_price', priceCents: 1_000 })).toBeNull();
    expect(percent({ type: 'amount_off_order', amountCents: 5_000 })).toBeNull();
    expect(
      percent({ type: 'amount_off_order', amountCents: 5_000 }, [
        { type: 'min_subtotal', amountCents: 20_000 },
      ]),
    ).toBe(25);
    expect(
      percent({
        type: 'tiered_order',
        tiers: [
          { minSubtotalCents: 10_000, amountCents: null, percent: 10 },
          { minSubtotalCents: 30_000, amountCents: null, percent: 20 },
        ],
      }),
    ).toBe(20);
    expect(
      percent({
        type: 'tiered_order',
        tiers: [
          { minSubtotalCents: 10_000, amountCents: 1_000, percent: null },
          { minSubtotalCents: 20_000, amountCents: 5_000, percent: null },
        ],
      }),
    ).toBe(25);
    expect(
      percent({ type: 'tiered_order', tiers: [{ minSubtotalCents: 0, amountCents: 1_000, percent: null }] }),
    ).toBeNull();
    expect(percent({ type: 'free_shipping', methodCodes: [] })).toBe(0);
    expect(percent({ type: 'amount_off_shipping', amountCents: 500, methodCodes: [] })).toBe(0);
  });
});
