import {
  isMarketingTopic,
  isPreferenceTopic,
  marketingBlock,
  maskEmail,
  type RecipientFacts,
  validateWeeklyCap,
} from './audience';
import { MarketingCampaign, templateCodeOf } from './campaign';
import { exitReasonFor, FLOW_LIMITS, MarketingFlow, parseFlowDefinition, runAt } from './flow';
import {
  couponExpiry,
  flowCouponCode,
  normalizeAlertEmail,
  priceDropReached,
  validatePriceThreshold,
} from './requests';

const now = new Date('2027-01-10T15:00:00Z');

const facts = (over: Partial<RecipientFacts> = {}): RecipientFacts => ({
  customerActive: true,
  marketingConsent: true,
  topicEnabled: true,
  suppressed: false,
  marketingSentLast7Days: 0,
  ...over,
});

describe('público del marketing', () => {
  it('bloquea por cuenta, consentimiento, supresión, tema y tope, en ese orden', () => {
    expect(marketingBlock(facts(), 3)).toBeNull();
    expect(marketingBlock(facts({ customerActive: false, marketingConsent: false }), 3)).toBe(
      'customer_inactive',
    );
    expect(marketingBlock(facts({ marketingConsent: false, suppressed: true }), 3)).toBe('no_consent');
    expect(marketingBlock(facts({ suppressed: true, topicEnabled: false }), 3)).toBe('suppressed');
    expect(marketingBlock(facts({ topicEnabled: false, marketingSentLast7Days: 9 }), 3)).toBe(
      'topic_disabled',
    );
    expect(marketingBlock(facts({ marketingSentLast7Days: 3 }), 3)).toBe('frequency_cap');
    expect(marketingBlock(facts({ marketingSentLast7Days: 2 }), 3)).toBeNull();
    expect(marketingBlock(facts(), 0)).toBe('frequency_cap');
  });

  it('valida el tope y los temas, y enmascara el correo', () => {
    expect(validateWeeklyCap(3)).toEqual({ ok: true, value: 3 });
    for (const bad of [-1, 21, 2.5]) {
      const result = validateWeeklyCap(bad);
      expect(!result.ok && result.error.code).toBe('marketing.invalid_settings');
    }
    expect(isMarketingTopic('offers')).toBe(true);
    expect(isMarketingTopic('surveys')).toBe(false);
    expect(isPreferenceTopic('surveys')).toBe(true);
    expect(isPreferenceTopic('x')).toBe(false);
    expect(maskEmail('ana@correo.pe')).toBe('a**@correo.pe');
    expect(maskEmail('a@b.pe')).toBe('a**@b.pe');
    expect(maskEmail('rosario@b.pe')).toBe('r******@b.pe');
    expect(maskEmail('')).toBe('**@');
  });
});

describe('flujo', () => {
  const steps = [
    { delayMinutes: 60, templateCode: 'abandoned_cart_1' },
    {
      delayMinutes: 1440,
      templateCode: 'abandoned_cart_3',
      couponPromotionId: 'AAAAAAAA-0000-7000-8000-000000000001',
      couponValidDays: 7,
    },
  ];

  it('crea un flujo inactivo con los pasos numerados', () => {
    const flow = MarketingFlow.create('f-1', ' Carrito_Abandonado ', 'cart_abandoned', {
      name: '  Carrito   abandonado ',
      priority: 50,
      steps,
    });
    expect(flow.ok).toBe(true);
    if (!flow.ok) return;
    const s = flow.value.snapshot;
    expect(s).toMatchObject({
      code: 'carrito_abandonado',
      name: 'Carrito abandonado',
      topic: 'offers',
      isActive: false,
      activatedAt: null,
      version: 0,
      segmentId: null,
    });
    expect(flow.value.steps.map((step) => step.position)).toEqual([1, 2]);
    expect(flow.value.steps[1]!.couponPromotionId).toBe('aaaaaaaa-0000-7000-8000-000000000001');
    expect(flow.value.id).toBe('f-1');
    expect(flow.value.code).toBe('carrito_abandonado');
    expect(flow.value.trigger).toBe('cart_abandoned');
    expect(flow.value.isActive).toBe(false);
  });

  it('rechaza código, disparador y definición inválidos', () => {
    const code = MarketingFlow.create('f', 'X!', 'welcome', { name: 'Bienvenida', steps });
    expect(!code.ok && code.error.code).toBe('marketing.invalid_code');
    const trigger = MarketingFlow.create('f', 'abc', 'nope' as never, { name: 'Bienvenida', steps });
    expect(!trigger.ok && trigger.error.code).toBe('marketing.invalid_flow');
    const bad = parseFlowDefinition('cart_abandoned', {
      name: 'x',
      priority: 101,
      topic: 'surveys',
      inactivityDays: 40,
      steps: [
        { delayMinutes: 10, templateCode: 'A B' },
        { delayMinutes: 0, templateCode: 'ok_template', couponPromotionId: 'p' },
        { delayMinutes: 0, templateCode: 'ok_template', couponPromotionId: 'p', couponValidDays: 91 },
      ],
    });
    expect(bad.ok).toBe(false);
    const fields = !bad.ok
      ? (bad.error.details as { problems: { field: string }[] }).problems.map((p) => p.field)
      : [];
    expect(fields).toEqual([
      'name',
      'priority',
      'topic',
      'inactivityDays',
      'steps[0].delayMinutes',
      'steps[0].templateCode',
      'steps[1].couponValidDays',
      'steps[2].couponValidDays',
    ]);
    const tooMany = parseFlowDefinition('welcome', {
      name: 'Bienvenida',
      steps: Array.from({ length: FLOW_LIMITS.steps + 1 }, () => ({
        delayMinutes: 0,
        templateCode: 'welcome',
      })),
    });
    expect(!tooMany.ok && tooMany.error.code).toBe('marketing.invalid_flow');
    const none = parseFlowDefinition('welcome', { name: 'Bienvenida', steps: [] });
    expect(none.ok).toBe(false);
    const delay = parseFlowDefinition('welcome', {
      name: 'Bienvenida',
      steps: [{ delayMinutes: FLOW_LIMITS.delayMinutes + 1, templateCode: 'welcome' }],
    });
    expect(delay.ok).toBe(false);
  });

  it('win_back exige los días sin comprar', () => {
    const missing = parseFlowDefinition('win_back', {
      name: 'Recuperar',
      steps: [{ delayMinutes: 0, templateCode: 'win_back' }],
    });
    expect(missing.ok).toBe(false);
    const ok = parseFlowDefinition('win_back', {
      name: 'Recuperar',
      inactivityDays: 120,
      segmentId: 'SEG',
      steps: [{ delayMinutes: 0, templateCode: 'win_back' }],
    });
    expect(ok.ok && ok.value).toMatchObject({ inactivityDays: 120, segmentId: 'seg' });
  });

  it('actualiza: activar fija la fecha, sin cambios no sube la versión', () => {
    const created = MarketingFlow.create('f-1', 'bienvenida', 'welcome', {
      name: 'Bienvenida',
      steps: [{ delayMinutes: 0, templateCode: 'welcome' }],
    });
    if (!created.ok) throw new Error('flow');
    const flow = created.value;
    const raw = { name: 'Bienvenida', steps: [{ delayMinutes: 0, templateCode: 'welcome' }] };
    expect(flow.update(raw, false, now)).toEqual({ ok: true, value: { changed: false } });
    expect(flow.update(raw, true, now)).toEqual({ ok: true, value: { changed: true } });
    expect(flow.snapshot).toMatchObject({ isActive: true, activatedAt: now, version: 1 });
    const later = new Date(now.getTime() + 1000);
    expect(flow.update({ ...raw, name: 'Bienvenida nueva' }, true, later).ok).toBe(true);
    expect(flow.snapshot).toMatchObject({ activatedAt: now, version: 2, name: 'Bienvenida nueva' });
    expect(flow.update({ ...raw, name: 'x' }, true, later).ok).toBe(false);
    const restored = MarketingFlow.restore(flow.snapshot);
    expect(restored.version).toBe(2);
  });

  it('salidas por disparador y fecha del paso', () => {
    expect(exitReasonFor('post_purchase', { purchasedSinceEnrollment: true, cartOpen: false })).toBeNull();
    expect(exitReasonFor('welcome', { purchasedSinceEnrollment: true, cartOpen: true })).toBe('purchased');
    expect(exitReasonFor('cart_abandoned', { purchasedSinceEnrollment: false, cartOpen: false })).toBe(
      'cart_closed',
    );
    expect(exitReasonFor('win_back', { purchasedSinceEnrollment: false, cartOpen: false })).toBeNull();
    expect(runAt(now, 60, now)).toEqual(new Date('2027-01-10T16:00:00Z'));
    expect(runAt(new Date('2027-01-01T00:00:00Z'), 60, now)).toEqual(now);
  });
});

describe('campaña', () => {
  const content = {
    subject: ' Novedades {{firstName}} ',
    bodyHtml: '<p>Hola</p><a href="{{unsubscribeUrl}}">Baja</a>',
    bodyText: 'Hola. Baja: {{unsubscribeUrl}}',
  };

  const draft = () => {
    const created = MarketingCampaign.create('c-1', 'Verano_2027', { name: 'Verano', content });
    if (!created.ok) throw new Error(created.error.message);
    return created.value;
  };

  it('nace en borrador con el contenido validado', () => {
    const campaign = draft();
    expect(campaign.snapshot).toMatchObject({
      code: 'verano_2027',
      status: 'draft',
      topic: 'offers',
      version: 0,
    });
    expect(campaign.snapshot.content.subject).toBe('Novedades {{firstName}}');
    expect(campaign.contentChanged).toBe(true);
    expect(campaign.id).toBe('c-1');
    expect(campaign.code).toBe('verano_2027');
    expect(templateCodeOf(campaign.code)).toBe('campaign_verano_2027');
  });

  it('rechaza código, nombre, tema y contenido sin enlace de baja', () => {
    expect(MarketingCampaign.create('c', 'x', { name: 'Verano', content }).ok).toBe(false);
    const name = MarketingCampaign.create('c', 'verano', { name: 'V', content });
    expect(!name.ok && name.error.code).toBe('marketing.invalid_campaign');
    const topic = MarketingCampaign.create('c', 'verano', { name: 'Verano', topic: 'surveys', content });
    expect(!topic.ok && topic.error.code).toBe('marketing.invalid_campaign');
    const noLink = MarketingCampaign.create('c', 'verano', {
      name: 'Verano',
      content: { ...content, bodyText: 'Hola' },
    });
    expect(noLink.ok).toBe(false);
  });

  it('edita solo en borrador y marca el contenido nuevo', () => {
    const campaign = MarketingCampaign.restore(draft().snapshot);
    expect(campaign.contentChanged).toBe(false);
    expect(campaign.update({ name: 'Verano', content })).toEqual({ ok: true, value: { changed: false } });
    expect(campaign.update({ name: 'Verano 27', content })).toEqual({ ok: true, value: { changed: true } });
    expect(campaign.contentChanged).toBe(false);
    expect(campaign.update({ name: 'Verano 27', content: { ...content, subject: 'Otro' } }).ok).toBe(true);
    expect(campaign.contentChanged).toBe(true);
    expect(campaign.version).toBe(2);
    expect(campaign.update({ name: 'V', content }).ok).toBe(false);
  });

  it('programa, desprograma, cancela', () => {
    const campaign = draft();
    const past = campaign.schedule(new Date(now.getTime() - 120_000), now);
    expect(!past.ok && past.error.code).toBe('marketing.invalid_schedule');
    expect(campaign.schedule(new Date(now.getTime() - 30_000), now).ok).toBe(true);
    expect(campaign.snapshot.scheduledAt).toEqual(now);
    expect(campaign.status).toBe('scheduled');
    const edit = campaign.update({ name: 'Otro nombre', content });
    expect(!edit.ok && edit.error.code).toBe('marketing.campaign_not_editable');
    const again = campaign.schedule(now, now);
    expect(!again.ok && again.error.code).toBe('marketing.campaign_not_draft');
    expect(campaign.unschedule().ok).toBe(true);
    const notScheduled = campaign.unschedule();
    expect(!notScheduled.ok && notScheduled.error.code).toBe('marketing.campaign_not_scheduled');
    const future = new Date(now.getTime() + DAY);
    expect(campaign.schedule(future, now).ok).toBe(true);
    expect(campaign.snapshot.scheduledAt).toEqual(future);
    expect(campaign.cancel(now).ok).toBe(true);
    expect(campaign.snapshot).toMatchObject({ status: 'cancelled', cancelledAt: now });
    const closed = campaign.cancel(now);
    expect(!closed.ok && closed.error.code).toBe('marketing.campaign_closed');
  });
});

const DAY = 86_400_000;

describe('cupones y avisos', () => {
  it('código del cupón determinístico sin caracteres ambiguos', () => {
    const digest = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
    const code = flowCouponCode(digest);
    expect(code).toMatch(/^MKT[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{9}$/);
    expect(flowCouponCode(digest)).toBe(code);
    expect(() => flowCouponCode(new Uint8Array(4))).toThrow();
  });

  it('vence a los días pero no después de la promoción', () => {
    expect(couponExpiry(now, 7, null)).toEqual(new Date(now.getTime() + 7 * DAY));
    const end = new Date(now.getTime() + 2 * DAY);
    expect(couponExpiry(now, 7, end)).toEqual(end);
    expect(couponExpiry(now, 1, end)).toEqual(new Date(now.getTime() + DAY));
  });

  it('correo, umbral y si bajó el precio', () => {
    expect(normalizeAlertEmail(' Ana@Correo.PE ')).toEqual({ ok: true, value: 'ana@correo.pe' });
    const bad = normalizeAlertEmail('ana');
    expect(!bad.ok && bad.error.code).toBe('marketing.invalid_email');
    expect(validatePriceThreshold(null, 1000)).toEqual({ ok: true, value: null });
    expect(validatePriceThreshold(900, 1000)).toEqual({ ok: true, value: 900 });
    for (const bad of [1000, 0, 1.5]) {
      const result = validatePriceThreshold(bad, 1000);
      expect(!result.ok && result.error.code).toBe('marketing.invalid_threshold');
    }
    expect(priceDropReached(1000, 1000, null)).toBe(false);
    expect(priceDropReached(999, 1000, null)).toBe(true);
    expect(priceDropReached(950, 1000, 900)).toBe(false);
    expect(priceDropReached(900, 1000, 900)).toBe(true);
  });
});
