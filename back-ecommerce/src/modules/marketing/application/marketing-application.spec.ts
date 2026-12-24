import { createHash } from 'node:crypto';
import { type Clock, ConcurrencyConflictError, type IdGenerator } from '@commerce/kernel';

import {
  type NotificationOutcome,
  type NotificationRequest,
  type Notifier,
} from '../../../shared/application/notifications';
import { type MarketingTopic } from '../domain/audience';
import { MarketingCampaign } from '../domain/campaign';
import { type FlowStep, MarketingFlow } from '../domain/flow';
import {
  ChangeCampaignCommand,
  ChangeCampaignHandler,
  CreateCampaignCommand,
  CreateCampaignHandler,
  CreateFlowCommand,
  CreateFlowHandler,
  GetCampaignHandler,
  GetCampaignQuery,
  GetFlowHandler,
  GetFlowQuery,
  GetMarketingSettingsHandler,
  ListCampaignsHandler,
  ListCampaignsQuery,
  ListFlowsHandler,
  PreviewAudienceHandler,
  PreviewAudienceQuery,
  UpdateFlowCommand,
  UpdateFlowHandler,
  UpdateMarketingSettingsCommand,
  UpdateMarketingSettingsHandler,
} from './backoffice-commands';
import { RunMarketingHandler } from './marketing-runner';
import {
  type ActiveFlow,
  type AlertKind,
  type AlertSubscription,
  type AlertSubscriptions,
  type Audience,
  type CampaignDetail,
  type CampaignRecipient,
  type CampaignRepository,
  type CampaignRuntime,
  type CampaignSummary,
  type CartLineSummary,
  type DueAlert,
  type DueEnrollment,
  type EnrollmentPatch,
  type FlowCoupons,
  type FlowDetail,
  type FlowRepository,
  type FlowRuntime,
  type FlowSummary,
  type IssuedCoupon,
  type MarketingCrypto,
  type MarketingQueries,
  type MarketingReferences,
  type MarketingSettings,
  type MarketingSettingsStore,
  type PreferencesView,
  type PreferenceStore,
  type PromotionCheck,
  type RecipientProfile,
  type SendingCampaign,
  type SubscribeOutcome,
  type VariantOffer,
} from './ports';
import {
  GetPreferencesHandler,
  GetPreferencesQuery,
  GetUnsubscribeHandler,
  GetUnsubscribeQuery,
  ListMyAlertsHandler,
  ListMyAlertsQuery,
  RemoveMyAlertCommand,
  RemoveMyAlertHandler,
  SubscribeAlertCommand,
  SubscribeAlertHandler,
  UnsubscribeCommand,
  UnsubscribeHandler,
  UpdatePreferencesCommand,
  UpdatePreferencesHandler,
} from './store-commands';

const now = new Date('2027-01-10T15:00:00Z');
const clock: Clock = { now: () => now };
let seq = 0;
const ids: IdGenerator = { next: () => `id-${++seq}` };
const links = { storefrontUrl: 'https://tienda.pe/' };

// ─── Dobles ───────────────────────────────────────────────────────────────────

class FakeSettings implements MarketingSettingsStore {
  value: MarketingSettings = { weeklyCap: 3, version: 0, updatedAt: now };
  async get() {
    return this.value;
  }
  async save(weeklyCap: number, expectedVersion: number) {
    if (expectedVersion !== this.value.version) return false;
    this.value = { weeklyCap, version: this.value.version + 1, updatedAt: now };
    return true;
  }
}

class FakeNotifier implements Notifier {
  readonly sent: NotificationRequest[] = [];
  status: NotificationOutcome['status'] = 'sent';
  failFor = new Set<string>();
  async notify(request: NotificationRequest): Promise<NotificationOutcome> {
    if (this.failFor.has(request.to)) throw new Error('boom');
    this.sent.push(request);
    return { status: this.status, logId: `log-${this.sent.length}` };
  }
}

class FakeCrypto implements MarketingCrypto {
  enabled = true;
  digest(seed: string) {
    return createHash('sha256').update(seed).digest();
  }
  unsubscribeToken(customerId: string) {
    return this.enabled ? `tok.${customerId}` : null;
  }
  verifyUnsubscribe(token: string) {
    return token.startsWith('tok.') ? token.slice(4) : null;
  }
}

class FakeAudience implements Audience {
  readonly profiles = new Map<string, RecipientProfile>();
  add(customerId: string, facts: Partial<RecipientProfile['facts']> = {}) {
    this.profiles.set(customerId, {
      customerId,
      email: `${customerId}@correo.pe`,
      firstName: 'Ana',
      facts: {
        customerActive: true,
        marketingConsent: true,
        topicEnabled: true,
        suppressed: false,
        marketingSentLast7Days: 0,
        ...facts,
      },
    });
  }
  async recipient(customerId: string) {
    return this.profiles.get(customerId) ?? null;
  }
}

class FakeCoupons implements FlowCoupons {
  available = true;
  readonly issued: string[] = [];
  async issue(input: { code: string; validDays: number; now: Date }): Promise<IssuedCoupon | null> {
    if (!this.available) return null;
    this.issued.push(input.code);
    return {
      code: input.code,
      description: 'S/ 20 de descuento',
      expiresAt: new Date(now.getTime() + 7 * 86_400_000),
    };
  }
}

class FakeFlowRuntime implements FlowRuntime {
  flows: ActiveFlow[] = [];
  enrollments: DueEnrollment[] = [];
  enrollThrows = false;
  facts = { purchasedSinceEnrollment: false, cartOpen: true };
  readonly patches: { id: string; patch: EnrollmentPatch }[] = [];
  async activeFlows() {
    return this.flows;
  }
  async enroll() {
    if (this.enrollThrows) throw new Error('db');
    return this.flows.length;
  }
  async due() {
    return this.enrollments;
  }
  async exitFacts() {
    return this.facts;
  }
  async advance(id: string, patch: EnrollmentPatch) {
    this.patches.push({ id, patch });
  }
  async cartLines(): Promise<CartLineSummary[]> {
    return [{ title: 'Zapatilla', details: 'Talla 42', quantity: 1 }];
  }
  async orderNumber() {
    return '#10458';
  }
}

class FakeCampaignRuntime implements CampaignRuntime {
  campaigns: SendingCampaign[] = [];
  recipients = new Map<string, CampaignRecipient[]>();
  readonly marks: { campaignId: string; customerId: string; status: string; reason: string | null }[] = [];
  startThrows = false;
  async startDue() {
    if (this.startThrows) throw new Error('db');
    return 1;
  }
  async sending() {
    return this.campaigns;
  }
  async pending(campaignId: string, limit: number) {
    return (this.recipients.get(campaignId) ?? []).slice(0, limit);
  }
  async mark(campaignId: string, customerId: string, outcome: { status: string; reason: string | null }) {
    this.marks.push({ campaignId, customerId, status: outcome.status, reason: outcome.reason });
    this.recipients.set(
      campaignId,
      (this.recipients.get(campaignId) ?? []).filter((r) => r.customerId !== customerId),
    );
  }
  async finishIfDone(campaignId: string) {
    return (this.recipients.get(campaignId) ?? []).length === 0;
  }
}

const offer = (over: Partial<VariantOffer> = {}): VariantOffer => ({
  variantId: 'v-1',
  productTitle: 'Zapatilla Andina',
  details: 'Talla 42',
  slug: 'zapatilla-andina',
  priceCents: 19990,
  purchasable: false,
  ...over,
});

class FakeAlerts implements AlertSubscriptions {
  offers = new Map<string, VariantOffer>([['v-1', offer()]]);
  emails = new Map<string, string>([['cust-1', 'ana@correo.pe']]);
  outcome: SubscribeOutcome = 'created';
  readonly subscribed: Parameters<AlertSubscriptions['subscribe']>[0][] = [];
  dueAlerts = new Map<AlertKind, DueAlert[]>();
  readonly notified: string[] = [];
  async variantOffer(variantId: string) {
    return this.offers.get(variantId) ?? null;
  }
  async customerEmail(customerId: string) {
    return this.emails.get(customerId) ?? null;
  }
  async subscribe(input: Parameters<AlertSubscriptions['subscribe']>[0]) {
    this.subscribed.push(input);
    return this.outcome;
  }
  async mine(): Promise<AlertSubscription[]> {
    return [];
  }
  async remove(_customerId: string, _kind: AlertKind, id: string) {
    return id === 'a-1';
  }
  async due(kind: AlertKind) {
    return this.dueAlerts.get(kind) ?? [];
  }
  async markNotified(_kind: AlertKind, id: string) {
    this.notified.push(id);
  }
}

const step = (position: number, over: Partial<FlowStep> = {}): FlowStep => ({
  position,
  delayMinutes: 60,
  templateCode: `abandoned_cart_${position}`,
  couponPromotionId: null,
  couponValidDays: null,
  ...over,
});

const enrollment = (over: Partial<DueEnrollment> = {}): DueEnrollment => ({
  id: 'enr-1',
  flowId: 'f-1',
  flowCode: 'carrito',
  trigger: 'cart_abandoned',
  flowActive: true,
  topic: 'offers',
  customerId: 'cust-1',
  email: 'cust-1@correo.pe',
  contextType: 'cart',
  contextId: 'cart-1',
  currentStep: 0,
  enrolledAt: new Date(now.getTime() - 3_600_000),
  steps: [step(1), step(2)],
  ...over,
});

function runner() {
  const settings = new FakeSettings();
  const flows = new FakeFlowRuntime();
  const audience = new FakeAudience();
  const coupons = new FakeCoupons();
  const crypto = new FakeCrypto();
  const campaigns = new FakeCampaignRuntime();
  const alerts = new FakeAlerts();
  const notifier = new FakeNotifier();
  const handler = new RunMarketingHandler(
    settings,
    flows,
    audience,
    coupons,
    crypto,
    campaigns,
    alerts,
    notifier,
    links,
    clock,
  );
  return { handler, settings, flows, audience, coupons, crypto, campaigns, alerts, notifier };
}

// ─── Corrida ──────────────────────────────────────────────────────────────────

describe('RunMarketingHandler: flujos', () => {
  it('envía el paso con el carrito, el enlace de baja y la atribución, y programa el siguiente', async () => {
    const t = runner();
    t.audience.add('cust-1');
    t.flows.flows = [
      {
        id: 'f-1',
        code: 'carrito',
        trigger: 'cart_abandoned',
        segmentId: null,
        inactivityDays: null,
        activatedAt: now,
        firstDelayMinutes: 60,
      },
    ];
    t.flows.enrollments = [enrollment()];
    const run = await t.handler.execute();
    expect(run).toMatchObject({ marketingEnabled: true, enrolled: 1, stepsSent: 1, campaignsStarted: 1 });
    const sent = t.notifier.sent[0]!;
    expect(sent).toMatchObject({
      template: 'abandoned_cart_1',
      to: 'cust-1@correo.pe',
      customerId: 'cust-1',
      idempotencyKey: 'flow:enr-1:1',
      attribution: { flowEnrollmentId: 'enr-1' },
    });
    expect(sent.variables).toMatchObject({
      firstName: 'Ana',
      cartUrl: 'https://tienda.pe/carrito',
      unsubscribeUrl: 'https://tienda.pe/baja?token=tok.cust-1',
      preferencesUrl: 'https://tienda.pe/cuenta/preferencias',
      lines: [{ title: 'Zapatilla', details: 'Talla 42', quantity: 1 }],
    });
    expect(t.flows.patches[0]).toEqual({
      id: 'enr-1',
      patch: { kind: 'advanced', currentStep: 1, nextRunAt: new Date(now.getTime() + 3_600_000) },
    });
  });

  it('último paso con cupón personal determinístico y número de pedido', async () => {
    const t = runner();
    t.audience.add('cust-1');
    t.flows.enrollments = [
      enrollment({
        trigger: 'post_purchase',
        contextType: 'order',
        contextId: 'o-1',
        currentStep: 1,
        steps: [
          step(1),
          step(2, { templateCode: 'post_purchase', couponPromotionId: 'p-1', couponValidDays: 7 }),
        ],
      }),
    ];
    t.flows.facts = { purchasedSinceEnrollment: true, cartOpen: false };
    await t.handler.execute();
    const sent = t.notifier.sent[0]!;
    expect(sent.variables).toMatchObject({ orderNumber: '#10458', couponDescription: 'S/ 20 de descuento' });
    expect(String(sent.variables.couponCode)).toMatch(/^MKT/);
    expect(sent.variables.couponExpiresOn).toBe('17/01/2027');
    expect(t.flows.patches[0]!.patch).toEqual({ kind: 'completed', currentStep: 2, at: now });
    const again = runner();
    again.audience.add('cust-1');
    again.flows.enrollments = t.flows.enrollments;
    await again.handler.execute();
    expect(again.coupons.issued).toEqual(t.coupons.issued);
  });

  it('salidas: flujo inactivo, sin cliente, anonimizado, compró, sin consentimiento, cupón, suprimido', async () => {
    const cases: { setup: (t: ReturnType<typeof runner>) => void; reason: string }[] = [
      { setup: (t) => (t.flows.enrollments = [enrollment({ flowActive: false })]), reason: 'flow_inactive' },
      {
        setup: (t) => (t.flows.enrollments = [enrollment({ customerId: null })]),
        reason: 'customer_inactive',
      },
      { setup: (t) => (t.flows.enrollments = [enrollment()]), reason: 'anonymized' },
      {
        setup: (t) => {
          t.audience.add('cust-1');
          t.flows.facts = { purchasedSinceEnrollment: true, cartOpen: true };
          t.flows.enrollments = [enrollment()];
        },
        reason: 'purchased',
      },
      {
        setup: (t) => {
          t.audience.add('cust-1', { marketingConsent: false });
          t.flows.enrollments = [enrollment()];
        },
        reason: 'no_consent',
      },
      {
        setup: (t) => {
          t.audience.add('cust-1');
          t.coupons.available = false;
          t.flows.enrollments = [
            enrollment({ steps: [step(1, { couponPromotionId: 'p', couponValidDays: 3 })] }),
          ];
        },
        reason: 'coupon_unavailable',
      },
      {
        setup: (t) => {
          t.audience.add('cust-1');
          t.notifier.status = 'suppressed';
          t.flows.enrollments = [enrollment()];
        },
        reason: 'suppressed',
      },
    ];
    for (const { setup, reason } of cases) {
      const t = runner();
      setup(t);
      const run = await t.handler.execute();
      expect(run.exited).toBe(1);
      expect(t.flows.patches[0]!.patch).toEqual({ kind: 'exited', reason, at: now });
    }
  });

  it('con el tope semanal posterga un día; sin pasos pendientes completa; un error posterga una hora', async () => {
    const t = runner();
    t.audience.add('cust-1', { marketingSentLast7Days: 3 });
    t.audience.add('cust-2');
    t.notifier.failFor.add('cust-2@correo.pe');
    t.flows.enrollments = [
      enrollment(),
      enrollment({ id: 'enr-2', currentStep: 2 }),
      enrollment({ id: 'enr-3', customerId: 'cust-2' }),
    ];
    const run = await t.handler.execute();
    expect(run).toMatchObject({ postponed: 1, completed: 1, failed: 1 });
    expect(t.flows.patches).toEqual([
      { id: 'enr-1', patch: { kind: 'postponed', nextRunAt: new Date(now.getTime() + 86_400_000) } },
      { id: 'enr-2', patch: { kind: 'completed', currentStep: 2, at: now } },
      { id: 'enr-3', patch: { kind: 'postponed', nextRunAt: new Date(now.getTime() + 3_600_000) } },
    ]);
  });

  it('sin secreto no envía marketing pero sí los avisos pedidos; una inscripción que falla no frena', async () => {
    const t = runner();
    t.crypto.enabled = false;
    t.flows.enrollments = [enrollment()];
    t.alerts.dueAlerts.set('back_in_stock', [
      {
        id: 'b-1',
        kind: 'back_in_stock',
        email: 'ana@correo.pe',
        customerId: null,
        offer: offer(),
        priceAtSubscriptionCents: null,
      },
    ]);
    t.alerts.dueAlerts.set('price_drop', [
      {
        id: 'p-1',
        kind: 'price_drop',
        email: 'ana@correo.pe',
        customerId: 'cust-1',
        offer: offer({ priceCents: 15990 }),
        priceAtSubscriptionCents: 19990,
      },
      {
        id: 'p-2',
        kind: 'price_drop',
        email: 'x@correo.pe',
        customerId: null,
        offer: offer({ priceCents: null }),
        priceAtSubscriptionCents: null,
      },
    ]);
    t.notifier.failFor.add('x@correo.pe');
    const run = await t.handler.execute();
    expect(run).toMatchObject({ marketingEnabled: false, stepsSent: 0, alertsSent: 2, failed: 1 });
    expect(t.notifier.sent.map((s) => s.idempotencyKey)).toEqual(['back_in_stock:b-1', 'price_drop:p-1']);
    expect(t.notifier.sent[1]!.variables).toMatchObject({
      price: 'S/ 159.90',
      previousPrice: 'S/ 199.90',
      productUrl: 'https://tienda.pe/productos/zapatilla-andina',
    });
    expect(t.notifier.sent[0]!.variables).toMatchObject({ price: 'S/ 199.90', previousPrice: '' });
    expect(t.alerts.notified).toEqual(['b-1', 'p-1']);

    const failing = runner();
    failing.flows.enrollThrows = true;
    failing.campaigns.startThrows = true;
    failing.flows.flows = [
      {
        id: 'f',
        code: 'x',
        trigger: 'welcome',
        segmentId: null,
        inactivityDays: null,
        activatedAt: now,
        firstDelayMinutes: 0,
      },
    ];
    expect((await failing.handler.execute()).failed).toBe(2);
  });
});

describe('RunMarketingHandler: campañas', () => {
  it('envía a los pendientes, omite por motivo y cierra la campaña', async () => {
    const t = runner();
    t.audience.add('c-1');
    t.audience.add('c-2', { marketingSentLast7Days: 3 });
    t.audience.add('c-4');
    t.notifier.failFor.add('c-4@correo.pe');
    t.campaigns.campaigns = [{ id: 'cmp-1', code: 'verano', topic: 'news' }];
    t.campaigns.recipients.set('cmp-1', [
      { customerId: 'c-1', email: 'c-1@correo.pe' },
      { customerId: 'c-2', email: 'c-2@correo.pe' },
      { customerId: 'c-3', email: 'c-3@correo.pe' },
      { customerId: 'c-4', email: 'c-4@correo.pe' },
    ]);
    const run = await t.handler.execute();
    expect(run).toMatchObject({ campaignMessages: 1, campaignSkipped: 2, campaignsFinished: 0, failed: 1 });
    expect(t.notifier.sent[0]).toMatchObject({
      template: 'campaign_verano',
      idempotencyKey: 'campaign:cmp-1:c-1',
      attribution: { campaignId: 'cmp-1' },
    });
    expect(t.campaigns.marks.map((m) => [m.customerId, m.status, m.reason])).toEqual([
      ['c-1', 'sent', null],
      ['c-2', 'skipped', 'frequency_cap'],
      ['c-3', 'skipped', 'anonymized'],
    ]);

    const done = runner();
    done.audience.add('c-1');
    done.notifier.status = 'suppressed';
    done.campaigns.campaigns = [{ id: 'cmp-1', code: 'verano', topic: 'offers' }];
    done.campaigns.recipients.set('cmp-1', [{ customerId: 'c-1', email: 'c-1@correo.pe' }]);
    expect(await done.handler.execute()).toMatchObject({ campaignSkipped: 1, campaignsFinished: 1 });
    expect(done.campaigns.marks[0]!.reason).toBe('suppressed');
  });
});

// ─── Backoffice ───────────────────────────────────────────────────────────────

class MemoryFlows implements FlowRepository {
  readonly rows = new Map<string, MarketingFlow>();
  conflict = false;
  async findById(id: string) {
    const flow = this.rows.get(id);
    return flow === undefined ? null : MarketingFlow.restore(flow.snapshot);
  }
  async create(flow: MarketingFlow) {
    if ([...this.rows.values()].some((f) => f.code === flow.code)) return false;
    this.rows.set(flow.id, flow);
    return true;
  }
  async save(flow: MarketingFlow, expectedVersion: number) {
    if (this.conflict || this.rows.get(flow.id)!.version !== expectedVersion) {
      throw new ConcurrencyConflictError('MarketingFlow', flow.id);
    }
    this.rows.set(flow.id, flow);
  }
}

class MemoryCampaigns implements CampaignRepository {
  readonly rows = new Map<string, MarketingCampaign>();
  conflict = false;
  boom = false;
  saves = 0;
  async findById(id: string) {
    const c = this.rows.get(id);
    return c === undefined ? null : MarketingCampaign.restore(c.snapshot);
  }
  async create(campaign: MarketingCampaign) {
    if ([...this.rows.values()].some((c) => c.code === campaign.code)) return false;
    this.rows.set(campaign.id, campaign);
    return true;
  }
  async save(campaign: MarketingCampaign) {
    if (this.boom) throw new Error('db');
    if (this.conflict) throw new ConcurrencyConflictError('MarketingCampaign', campaign.id);
    this.saves += 1;
    this.rows.set(campaign.id, campaign);
  }
}

class FakeReferences implements MarketingReferences {
  categories = new Map<string, 'transactional' | 'marketing'>([
    ['welcome', 'marketing'],
    ['abandoned_cart_1', 'marketing'],
    ['order_confirmation', 'transactional'],
  ]);
  promotions = new Map<string, PromotionCheck>([['p-ok', 'ok']]);
  segments = new Set(['seg-1']);
  async templateCategories(codes: readonly string[]) {
    return new Map([...this.categories].filter(([code]) => codes.includes(code)));
  }
  async checkPromotion(id: string) {
    return this.promotions.get(id) ?? 'not_found';
  }
  async segmentExists(id: string) {
    return this.segments.has(id);
  }
}

const stats = {
  sent: 0,
  delivered: 0,
  opened: 0,
  clicked: 0,
  bounced: 0,
  complained: 0,
  suppressed: 0,
  failed: 0,
  attributedOrders: 0,
  attributedRevenueCents: 0,
};

class FakeQueries implements MarketingQueries {
  constructor(
    private readonly flows: MemoryFlows,
    private readonly campaigns: MemoryCampaigns,
  ) {}
  hideAll = false;
  async listFlows(): Promise<FlowSummary[]> {
    return [...this.flows.rows.values()].map((f) => this.flowSummary(f));
  }
  private flowSummary(f: MarketingFlow): FlowSummary {
    return {
      ...f.snapshot,
      enrollments: { active: 0, completed: 0, exited: 0 },
      updatedAt: now,
    };
  }
  async flowDetail(id: string): Promise<FlowDetail | null> {
    const f = this.flows.rows.get(id);
    if (this.hideAll || f === undefined) return null;
    return { ...this.flowSummary(f), exitReasons: {}, stats };
  }
  async listCampaigns() {
    return { items: [] as CampaignSummary[], total: 0 };
  }
  async campaignDetail(id: string): Promise<CampaignDetail | null> {
    const c = this.campaigns.rows.get(id);
    if (this.hideAll || c === undefined) return null;
    const s = c.snapshot;
    return {
      ...s,
      segmentName: null,
      recipientsCount: 0,
      updatedAt: now,
      templateCode: `campaign_${s.code}`,
      recipients: { pending: 0, sent: 0, skipped: 0 },
      skipReasons: {},
      stats,
    };
  }
  async audienceSize(_segmentId: string | null, topic: MarketingTopic) {
    return topic === 'offers' ? 42 : 7;
  }
}

function backoffice() {
  const flows = new MemoryFlows();
  const campaigns = new MemoryCampaigns();
  const references = new FakeReferences();
  const queries = new FakeQueries(flows, campaigns);
  return {
    flows,
    campaigns,
    references,
    queries,
    createFlow: new CreateFlowHandler(flows, references, queries, ids),
    updateFlow: new UpdateFlowHandler(flows, references, queries, clock),
    createCampaign: new CreateCampaignHandler(campaigns, references, queries, ids),
    changeCampaign: new ChangeCampaignHandler(campaigns, references, queries, clock),
  };
}

const welcomeSteps = [{ delayMinutes: 0, templateCode: 'welcome' }];
const content = {
  subject: 'Hola {{firstName}}',
  bodyHtml: '<a href="{{unsubscribeUrl}}">Baja</a>',
  bodyText: 'Baja: {{unsubscribeUrl}}',
};

describe('backoffice de marketing', () => {
  it('ajustes: lee y cambia el tope con versión', async () => {
    const settings = new FakeSettings();
    expect((await new GetMarketingSettingsHandler(settings).execute()).weeklyCap).toBe(3);
    const update = new UpdateMarketingSettingsHandler(settings);
    expect((await update.execute(new UpdateMarketingSettingsCommand(5, 0, 's'))).ok).toBe(true);
    const stale = await update.execute(new UpdateMarketingSettingsCommand(4, 0, 's'));
    expect(!stale.ok && stale.error.details).toEqual({ currentVersion: 1 });
    const bad = await update.execute(new UpdateMarketingSettingsCommand(99, 1, 's'));
    expect(!bad.ok && bad.error.code).toBe('marketing.invalid_settings');
  });

  it('crea un flujo validando plantillas, promociones y segmento', async () => {
    const t = backoffice();
    const created = await t.createFlow.execute(
      new CreateFlowCommand('bienvenida', 'welcome', { name: 'Bienvenida', steps: welcomeSteps }),
    );
    expect(created.ok && created.value.code).toBe('bienvenida');
    const dup = await t.createFlow.execute(
      new CreateFlowCommand('bienvenida', 'welcome', { name: 'Bienvenida', steps: welcomeSteps }),
    );
    expect(!dup.ok && dup.error.code).toBe('marketing.code_taken');
    const invalid = await t.createFlow.execute(
      new CreateFlowCommand('x', 'welcome', { name: 'Bienvenida', steps: welcomeSteps }),
    );
    expect(invalid.ok).toBe(false);
    const expectError = async (
      steps: {
        delayMinutes: number;
        templateCode: string;
        couponPromotionId?: string;
        couponValidDays?: number;
      }[],
      code: string,
      segmentId: string | null = null,
    ) => {
      const result = await t.createFlow.execute(
        new CreateFlowCommand(`f_${++seq}`, 'welcome', { name: 'Bienvenida', steps, segmentId }),
      );
      expect(!result.ok && result.error.code).toBe(code);
    };
    await expectError([{ delayMinutes: 0, templateCode: 'nope' }], 'marketing.template_not_found');
    await expectError(
      [{ delayMinutes: 0, templateCode: 'order_confirmation' }],
      'marketing.template_not_marketing',
    );
    await expectError(
      [{ delayMinutes: 0, templateCode: 'welcome', couponPromotionId: 'p-x', couponValidDays: 5 }],
      'marketing.promotion_not_usable',
    );
    await expectError(welcomeSteps, 'marketing.segment_not_found', 'seg-x');
    const withAll = await t.createFlow.execute(
      new CreateFlowCommand('bienvenida_cupon', 'welcome', {
        name: 'Bienvenida',
        segmentId: 'seg-1',
        steps: [{ delayMinutes: 0, templateCode: 'welcome', couponPromotionId: 'p-ok', couponValidDays: 5 }],
      }),
    );
    expect(withAll.ok).toBe(true);
    t.queries.hideAll = true;
    const hidden = await t.createFlow.execute(
      new CreateFlowCommand('otro_flujo', 'welcome', { name: 'Otro', steps: welcomeSteps }),
    );
    expect(!hidden.ok && hidden.error.code).toBe('marketing.flow_not_found');
  });

  it('actualiza el flujo con versión y reporta conflictos', async () => {
    const t = backoffice();
    const created = await t.createFlow.execute(
      new CreateFlowCommand('bienvenida', 'welcome', { name: 'Bienvenida', steps: welcomeSteps }),
    );
    if (!created.ok) throw new Error('flow');
    const id = created.value.id;
    const activate = await t.updateFlow.execute(
      new UpdateFlowCommand(id, 0, { name: 'Bienvenida', steps: welcomeSteps }, true),
    );
    expect(activate.ok && activate.value).toMatchObject({ isActive: true, version: 1, activatedAt: now });
    const noop = await t.updateFlow.execute(
      new UpdateFlowCommand(id, 1, { name: 'Bienvenida', steps: welcomeSteps }, true),
    );
    expect(noop.ok && noop.value.version).toBe(1);
    const stale = await t.updateFlow.execute(
      new UpdateFlowCommand(id, 0, { name: 'Bienvenida', steps: welcomeSteps }, true),
    );
    expect(!stale.ok && stale.error.code).toBe('marketing.flow_version_mismatch');
    const invalid = await t.updateFlow.execute(
      new UpdateFlowCommand(id, 1, { name: 'x', steps: welcomeSteps }, true),
    );
    expect(invalid.ok).toBe(false);
    const badRef = await t.updateFlow.execute(
      new UpdateFlowCommand(
        id,
        1,
        { name: 'Bienvenida', steps: [{ delayMinutes: 0, templateCode: 'nope' }] },
        true,
      ),
    );
    expect(!badRef.ok && badRef.error.code).toBe('marketing.template_not_found');
    t.flows.conflict = true;
    const conflict = await t.updateFlow.execute(
      new UpdateFlowCommand(id, 1, { name: 'Bienvenida 2', steps: welcomeSteps }, true),
    );
    expect(!conflict.ok && conflict.error.code).toBe('marketing.flow_version_mismatch');
    const missing = await t.updateFlow.execute(
      new UpdateFlowCommand('nope', 0, { name: 'Bienvenida', steps: welcomeSteps }, true),
    );
    expect(!missing.ok && missing.error.code).toBe('marketing.flow_not_found');
    expect(await new ListFlowsHandler(t.queries).execute()).toHaveLength(1);
    expect((await new GetFlowHandler(t.queries).execute(new GetFlowQuery(id))).ok).toBe(true);
    expect((await new GetFlowHandler(t.queries).execute(new GetFlowQuery('x'))).ok).toBe(false);
    t.queries.hideAll = true;
    const hidden = await t.updateFlow.execute(
      new UpdateFlowCommand(id, 1, { name: 'Bienvenida', steps: welcomeSteps }, true),
    );
    expect(hidden.ok).toBe(false);
  });

  it('campañas: crea, edita, programa, desprograma y cancela', async () => {
    const t = backoffice();
    const created = await t.createCampaign.execute(
      new CreateCampaignCommand('verano', { name: 'Verano', content }, 's'),
    );
    if (!created.ok) throw new Error(created.error.message);
    const id = created.value.id;
    const dup = await t.createCampaign.execute(
      new CreateCampaignCommand('verano', { name: 'Verano', content }, 's'),
    );
    expect(!dup.ok && dup.error.code).toBe('marketing.code_taken');
    const badSegment = await t.createCampaign.execute(
      new CreateCampaignCommand('otra', { name: 'Otra', segmentId: 'seg-x', content }, 's'),
    );
    expect(!badSegment.ok && badSegment.error.code).toBe('marketing.segment_not_found');
    const badContent = await t.createCampaign.execute(
      new CreateCampaignCommand('otra', { name: 'O', content }, 's'),
    );
    expect(badContent.ok).toBe(false);

    const change = (version: number, c: ConstructorParameters<typeof ChangeCampaignCommand>[2]) =>
      t.changeCampaign.execute(new ChangeCampaignCommand(id, version, c, 's'));
    expect((await change(0, { kind: 'update', definition: { name: 'Verano', content } })).ok).toBe(true);
    expect(t.campaigns.saves).toBe(0);
    const edited = await change(0, {
      kind: 'update',
      definition: { name: 'Verano 27', segmentId: 'seg-1', content },
    });
    expect(edited.ok && edited.value.version).toBe(1);
    const segment = await change(1, {
      kind: 'update',
      definition: { name: 'Verano 27', segmentId: 'seg-x', content },
    });
    expect(!segment.ok && segment.error.code).toBe('marketing.segment_not_found');
    const scheduled = await change(1, { kind: 'schedule', at: null });
    expect(scheduled.ok && scheduled.value).toMatchObject({ status: 'scheduled', scheduledAt: now });
    expect((await change(2, { kind: 'unschedule' })).ok).toBe(true);
    const stale = await change(1, { kind: 'cancel' });
    expect(!stale.ok && stale.error.code).toBe('marketing.campaign_version_mismatch');
    const invalid = await change(3, { kind: 'unschedule' });
    expect(!invalid.ok && invalid.error.code).toBe('marketing.campaign_not_scheduled');
    t.campaigns.conflict = true;
    const conflict = await change(3, { kind: 'cancel' });
    expect(!conflict.ok && conflict.error.code).toBe('marketing.campaign_version_mismatch');
    t.campaigns.conflict = false;
    t.campaigns.boom = true;
    await expect(change(3, { kind: 'cancel' })).rejects.toThrow('db');
    t.campaigns.boom = false;
    expect((await change(3, { kind: 'cancel' })).ok).toBe(true);
    const missing = await t.changeCampaign.execute(
      new ChangeCampaignCommand('x', 0, { kind: 'cancel' }, 's'),
    );
    expect(!missing.ok && missing.error.code).toBe('marketing.campaign_not_found');

    expect((await new GetCampaignHandler(t.queries).execute(new GetCampaignQuery(id))).ok).toBe(true);
    expect((await new GetCampaignHandler(t.queries).execute(new GetCampaignQuery('x'))).ok).toBe(false);
    const list = await new ListCampaignsHandler(t.queries).execute(
      new ListCampaignsQuery({ status: null, q: null, page: 1, pageSize: 20 }),
    );
    expect(list.total).toBe(0);
    t.queries.hideAll = true;
    expect(
      (
        await t.createCampaign.execute(
          new CreateCampaignCommand('tercera', { name: 'Tercera', content }, 's'),
        )
      ).ok,
    ).toBe(false);
    expect((await change(4, { kind: 'cancel' })).ok).toBe(false);
  });

  it('audiencia por segmento y tema', async () => {
    const t = backoffice();
    const preview = new PreviewAudienceHandler(t.queries, t.references);
    expect(await preview.execute(new PreviewAudienceQuery(null, 'offers'))).toEqual({
      ok: true,
      value: { recipients: 42 },
    });
    expect(await preview.execute(new PreviewAudienceQuery('seg-1', 'news'))).toEqual({
      ok: true,
      value: { recipients: 7 },
    });
    const topic = await preview.execute(new PreviewAudienceQuery(null, 'surveys'));
    expect(!topic.ok && topic.error.code).toBe('marketing.invalid_campaign');
    const segment = await preview.execute(new PreviewAudienceQuery('seg-x', 'offers'));
    expect(!segment.ok && segment.error.code).toBe('marketing.segment_not_found');
  });
});

// ─── Tienda y cliente ─────────────────────────────────────────────────────────

class FakePreferences implements PreferenceStore {
  view: PreferencesView | null = {
    marketingConsent: true,
    consentUpdatedAt: now,
    topics: { offers: true, news: true, recommendations: true, surveys: true },
  };
  account: { email: string; subscribed: boolean } | null = { email: 'ana@correo.pe', subscribed: true };
  readonly unsubscribed: string[] = [];
  async get() {
    return this.view;
  }
  async setTopics(_customerId: string, topics: Record<string, boolean>) {
    this.view = { ...this.view!, topics: { ...this.view!.topics, ...topics } };
  }
  async unsubscribe(customerId: string) {
    if (this.account === null) return null;
    this.unsubscribed.push(customerId);
    return { email: this.account.email, alreadyUnsubscribed: false };
  }
  async subscription() {
    return this.account;
  }
}

describe('preferencias y baja', () => {
  it('lee y cambia los temas', async () => {
    const store = new FakePreferences();
    expect((await new GetPreferencesHandler(store).execute(new GetPreferencesQuery('c'))).ok).toBe(true);
    const update = new UpdatePreferencesHandler(store);
    const changed = await update.execute(new UpdatePreferencesCommand('c', { recommendations: false }));
    expect(changed.ok && changed.value.topics.recommendations).toBe(false);
    const unknown = await update.execute(new UpdatePreferencesCommand('c', { spam: true }));
    expect(!unknown.ok && unknown.error.details).toEqual({ topics: ['spam'] });
    expect((await update.execute(new UpdatePreferencesCommand('c', {}))).ok).toBe(false);
    const notBool = await update.execute(new UpdatePreferencesCommand('c', { offers: 'no' as never }));
    expect(!notBool.ok && notBool.error.code).toBe('marketing.invalid_preferences');
    store.view = null;
    expect((await update.execute(new UpdatePreferencesCommand('c', { offers: false }))).ok).toBe(false);
    const missing = await new GetPreferencesHandler(store).execute(new GetPreferencesQuery('c'));
    expect(!missing.ok && missing.error.code).toBe('marketing.customer_not_found');
  });

  it('la baja con el token enmascara el correo y es idempotente', async () => {
    const store = new FakePreferences();
    const crypto = new FakeCrypto();
    const info = new GetUnsubscribeHandler(crypto, store);
    expect(await info.execute(new GetUnsubscribeQuery('tok.c-1'))).toEqual({
      ok: true,
      value: { email: 'a**@correo.pe', subscribed: true },
    });
    const bad = await info.execute(new GetUnsubscribeQuery('nope'));
    expect(!bad.ok && bad.error.code).toBe('marketing.invalid_unsubscribe_token');
    const handler = new UnsubscribeHandler(crypto, store, clock);
    expect(await handler.execute(new UnsubscribeCommand('tok.c-1', '1.2.3.4', 'ua'))).toEqual({
      ok: true,
      value: { email: 'a**@correo.pe', subscribed: false },
    });
    expect(store.unsubscribed).toEqual(['c-1']);
    expect((await handler.execute(new UnsubscribeCommand('nope', null, null))).ok).toBe(false);
    store.account = null;
    expect((await info.execute(new GetUnsubscribeQuery('tok.c-1'))).ok).toBe(false);
    expect((await handler.execute(new UnsubscribeCommand('tok.c-1', null, null))).ok).toBe(false);
  });
});

describe('avisos de stock y precio', () => {
  const setup = () => {
    const alerts = new FakeAlerts();
    return { alerts, handler: new SubscribeAlertHandler(alerts, ids, clock) };
  };

  it('volvió a stock: con cuenta o con correo; no si ya está disponible', async () => {
    const { alerts, handler } = setup();
    expect(
      await handler.execute(new SubscribeAlertCommand('back_in_stock', 'V-1', 'cust-1', null, null)),
    ).toEqual({
      ok: true,
      value: { status: 'created' },
    });
    expect(alerts.subscribed[0]).toMatchObject({
      email: 'ana@correo.pe',
      variantId: 'v-1',
      priceAtSubscriptionCents: null,
    });
    alerts.outcome = 'exists';
    expect(
      await handler.execute(new SubscribeAlertCommand('back_in_stock', 'v-1', null, ' Rosa@X.pe ', null)),
    ).toEqual({
      ok: true,
      value: { status: 'exists' },
    });
    expect(alerts.subscribed[1]!.email).toBe('rosa@x.pe');
    const noAccount = await handler.execute(
      new SubscribeAlertCommand('back_in_stock', 'v-1', 'cust-x', null, null),
    );
    expect(!noAccount.ok && noAccount.error.code).toBe('marketing.customer_not_found');
    const badEmail = await handler.execute(
      new SubscribeAlertCommand('back_in_stock', 'v-1', null, null, null),
    );
    expect(!badEmail.ok && badEmail.error.code).toBe('marketing.invalid_email');
    const missing = await handler.execute(
      new SubscribeAlertCommand('back_in_stock', 'v-9', null, 'a@b.pe', null),
    );
    expect(!missing.ok && missing.error.code).toBe('marketing.variant_not_found');
    alerts.offers.set('v-1', offer({ purchasable: true }));
    const inStock = await handler.execute(
      new SubscribeAlertCommand('back_in_stock', 'v-1', null, 'a@b.pe', null),
    );
    expect(!inStock.ok && inStock.error.code).toBe('marketing.already_in_stock');
    alerts.outcome = 'limit';
    alerts.offers.set('v-1', offer());
    const limit = await handler.execute(
      new SubscribeAlertCommand('back_in_stock', 'v-1', null, 'a@b.pe', null),
    );
    expect(!limit.ok && limit.error.code).toBe('marketing.too_many_alerts');
  });

  it('bajó de precio: guarda el precio de hoy y valida el umbral', async () => {
    const { alerts, handler } = setup();
    expect(
      (await handler.execute(new SubscribeAlertCommand('price_drop', 'v-1', null, 'a@b.pe', 15000))).ok,
    ).toBe(true);
    expect(alerts.subscribed[0]).toMatchObject({ priceAtSubscriptionCents: 19990, thresholdCents: 15000 });
    const high = await handler.execute(new SubscribeAlertCommand('price_drop', 'v-1', null, 'a@b.pe', 20000));
    expect(!high.ok && high.error.code).toBe('marketing.invalid_threshold');
    alerts.offers.set('v-1', offer({ priceCents: null }));
    const noPrice = await handler.execute(
      new SubscribeAlertCommand('price_drop', 'v-1', null, 'a@b.pe', null),
    );
    expect(!noPrice.ok && noPrice.error.code).toBe('marketing.no_price');
  });

  it('lista y quita los míos', async () => {
    const alerts = new FakeAlerts();
    expect(await new ListMyAlertsHandler(alerts).execute(new ListMyAlertsQuery('c'))).toEqual([]);
    const remove = new RemoveMyAlertHandler(alerts);
    expect((await remove.execute(new RemoveMyAlertCommand('c', 'price_drop', 'A-1'))).ok).toBe(true);
    const missing = await remove.execute(new RemoveMyAlertCommand('c', 'price_drop', 'a-2'));
    expect(!missing.ok && missing.error.code).toBe('marketing.alert_not_found');
  });
});
