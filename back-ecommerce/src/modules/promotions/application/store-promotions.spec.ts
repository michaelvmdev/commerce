import { FixedClock } from '@commerce/kernel';

import { type PromotionProps } from '../domain/promotion';
import { type PublicPromotionRecord, type StorePromotionQueries } from './ports';
import {
  GetStorePromotionHandler,
  GetStorePromotionQuery,
  ListStorePromotionsHandler,
} from './store-promotions';

const NOW = new Date('2026-12-14T15:00:00Z');
const TERMS = { documentCode: 'promo_navidad', title: 'T&C Navidad', versionNumber: 1 };

function promotion(overrides: Partial<PromotionProps> = {}): PromotionProps {
  return {
    id: 'promo-1',
    code: 'NAVIDAD',
    name: 'Navidad',
    publicName: 'Navidad 10 %',
    description: null,
    promotionClass: 'order',
    trigger: 'automatic',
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
    termsVersionId: 'terms-1',
    excludeDiscountedItems: false,
    conditionLogic: 'all',
    conditions: [],
    action: { type: 'percentage_off_order', percent: 10 },
    targets: [],
    eligibility: { requiresAccount: false, firstOrderOnly: false, customerIds: [], ubigeoPrefixes: [] },
    status: 'active',
    approval: null,
    usedCount: 0,
    reservedCount: 0,
    budgetUsedCents: 0,
    createdByStaffId: null,
    managedBy: null,
    version: 1,
    ...overrides,
  };
}

class FakeStoreQueries implements StorePromotionQueries {
  asOf: Date | null = null;
  constructor(readonly records: PublicPromotionRecord[]) {}

  activeAutomaticWithTerms(now: Date): Promise<PublicPromotionRecord[]> {
    this.asOf = now;
    return Promise.resolve(this.records);
  }

  publicRecord(promotionId: string): Promise<PublicPromotionRecord | null> {
    return Promise.resolve(this.records.find((r) => r.promotion.id === promotionId) ?? null);
  }
}

describe('ListStorePromotionsHandler', () => {
  it('lista solo las que se anuncian, las que terminan antes primero', async () => {
    const queries = new FakeStoreQueries([
      { promotion: promotion({ id: 'late', publicName: 'Tarde' }), terms: TERMS },
      {
        promotion: promotion({ id: 'soon', publicName: 'Pronto', endsAt: new Date('2026-12-20T05:00:00Z') }),
        terms: null,
      },
      {
        promotion: promotion({
          id: 'segment',
          eligibility: {
            requiresAccount: true,
            firstOrderOnly: false,
            customerIds: [],
            ubigeoPrefixes: [],
            segmentIds: ['vip'],
          },
        }),
        terms: TERMS,
      },
      { promotion: promotion({ id: 'points', managedBy: 'loyalty' }), terms: null },
    ]);
    const result = await new ListStorePromotionsHandler(queries, new FixedClock(NOW)).execute();
    expect(queries.asOf).toEqual(NOW);
    expect(result.map((p) => [p.id, p.name, p.terms?.versionNumber ?? null])).toEqual([
      ['soon', 'Pronto', null],
      ['late', 'Tarde', 1],
    ]);
  });
});

describe('GetStorePromotionHandler', () => {
  const queries = new FakeStoreQueries([
    { promotion: promotion({ id: 'coupon', trigger: 'coupon', termsVersionId: null }), terms: null },
    { promotion: promotion({ id: 'ended', status: 'archived' }), terms: TERMS },
    { promotion: promotion({ id: 'draft', status: 'draft' }), terms: null },
    { promotion: promotion({ id: 'points', managedBy: 'loyalty', trigger: 'coupon' }), terms: null },
  ]);
  const handler = new GetStorePromotionHandler(queries, new FixedClock(NOW));

  it('muestra la ficha de una por cupón y la de una archivada', async () => {
    const coupon = await handler.execute(new GetStorePromotionQuery('coupon'));
    expect(coupon.ok && coupon.value).toMatchObject({ id: 'coupon', trigger: 'coupon', status: 'active' });
    const ended = await handler.execute(new GetStorePromotionQuery('ended'));
    expect(ended.ok && ended.value).toMatchObject({ status: 'ended', terms: TERMS });
  });

  it.each(['draft', 'points', 'missing'])('%s → 404', async (id) => {
    const result = await handler.execute(new GetStorePromotionQuery(id));
    expect(!result.ok && result.error.code).toBe('promotions.not_found');
  });
});
