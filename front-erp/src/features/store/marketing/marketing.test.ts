import { describe, expect, it } from 'vitest';
import {
  type Campaign,
  type Flow,
  type SendStats,
  type TemplateDetail,
  campaignFields,
  delayText,
  engagement,
  flowFields,
  marketingTabs,
  templateVersionFields,
  variablesHelp,
} from './marketing';

const options = {
  templates: [{ value: 'welcome', label: 'Bienvenida' }],
  coupons: [],
  segments: [{ value: 'seg-1', label: 'Frecuentes' }],
};

const stats: SendStats = {
  sent: 10,
  delivered: 8,
  opened: 4,
  clicked: 1,
  bounced: 0,
  complained: 0,
  suppressed: 0,
  failed: 0,
  attributedOrders: 0,
  attributedRevenueCents: 0,
};

describe('delayText', () => {
  it('describes the wait of a step in days, hours and minutes', () => {
    expect(delayText(0)).toBe('Al instante');
    expect(delayText(30)).toBe('30 min');
    expect(delayText(1440 + 180)).toBe('1 d 3 h');
  });
});

describe('engagement', () => {
  it('computes rates over the delivered messages', () => {
    expect(engagement(stats)).toEqual({ openRate: 50, clickRate: 12.5 });
  });

  it('falls back to the sent messages and to null without sends', () => {
    expect(engagement({ ...stats, delivered: 0 }).openRate).toBe(40);
    expect(engagement({ ...stats, sent: 0, delivered: 0 })).toEqual({ openRate: null, clickRate: null });
  });
});

describe('flowFields', () => {
  it('asks for code and trigger only when creating', () => {
    const names = flowFields(options).map((field) => field.name);
    expect(names).toContain('code');
    expect(names).toContain('trigger');
    expect(names).not.toContain('isActive');
  });

  it('prefills the steps and the state when editing', () => {
    const flow = {
      name: 'Bienvenida',
      topic: 'offers',
      priority: 0,
      segmentId: null,
      inactivityDays: null,
      isActive: false,
      steps: [
        {
          position: 1,
          delayMinutes: 0,
          templateCode: 'welcome',
          couponPromotionId: null,
          couponValidDays: null,
        },
      ],
    } as unknown as Flow;
    const fields = flowFields(options, flow);
    expect(fields.map((field) => field.name)).not.toContain('code');
    expect(fields.find((field) => field.name === 'steps')?.defaultValue).toEqual([
      {
        position: 1,
        delayMinutes: 0,
        templateCode: 'welcome',
        couponPromotionId: null,
        couponValidDays: null,
      },
    ]);
    expect(fields.find((field) => field.name === 'isActive')?.defaultValue).toBe(false);
  });
});

describe('campaignFields', () => {
  it('nests the content and keeps the code only on creation', () => {
    expect(campaignFields(options).map((field) => field.name)).toEqual([
      'code',
      'name',
      'topic',
      'segmentId',
      'content.subject',
      'content.bodyHtml',
      'content.bodyText',
    ]);
    const campaign = {
      name: 'Cyber',
      topic: 'news',
      segmentId: 'seg-1',
      content: { subject: 'Hola', bodyHtml: '<p>x</p>', bodyText: 'x' },
    } as unknown as Campaign;
    const fields = campaignFields(options, campaign);
    expect(fields[0]?.name).toBe('name');
    expect(fields.find((field) => field.name === 'content.subject')?.defaultValue).toBe('Hola');
  });
});

describe('templates', () => {
  it('lists the required variables', () => {
    expect(variablesHelp([])).toBe('Variables con {{nombre}}');
    expect(variablesHelp(['orderNumber', 'storeUrl'])).toBe(
      'Debe usar {{orderNumber}}, {{storeUrl}} en el HTML y en el texto',
    );
  });

  it('starts a new version from the current content or the built-in one', () => {
    const template = {
      requiredVariables: [],
      current: null,
      builtin: { subject: 'De fábrica', bodyHtml: '<p>a</p>', bodyText: 'a' },
    } as unknown as TemplateDetail;
    expect(templateVersionFields(template)[0]?.defaultValue).toBe('De fábrica');
  });
});

describe('marketingTabs', () => {
  it('shows each half by its permission', () => {
    expect(marketingTabs('flows', ['ecommerce:marketing.write']).map((tab) => tab.label)).toEqual([
      'Flujos',
      'Campañas',
    ]);
    expect(
      marketingTabs('log', ['ecommerce:notifications.manage']).map((tab) => [tab.label, tab.active]),
    ).toEqual([
      ['Plantillas', false],
      ['Envíos', true],
      ['Supresiones', false],
    ]);
  });
});
