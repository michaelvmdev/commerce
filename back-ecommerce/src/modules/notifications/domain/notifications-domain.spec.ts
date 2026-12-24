import { BUILTIN_TEMPLATES, builtinTemplate } from './default-templates';
import {
  applyProviderEvent,
  MAX_ATTEMPTS,
  nextRetryAt,
  strongerSuppression,
  suppressionBlocks,
} from './delivery';
import { NotificationTemplate, type NotificationTemplateProps } from './notification-template';
import {
  escapeHtml,
  parseTemplate,
  referencedVariables,
  renderContent,
  renderTemplate,
  validateContent,
} from './template';

const render = (source: string, variables: Record<string, unknown>, mode: 'html' | 'text' = 'text') => {
  const parsed = parseTemplate(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return renderTemplate(parsed.value, variables, mode);
};

describe('motor de plantillas', () => {
  it('reemplaza variables y rutas con punto', () => {
    expect(
      render('Hola {{ cliente.nombre }}, total {{total}}', { cliente: { nombre: 'Ana' }, total: 'S/ 10.00' }),
    ).toBe('Hola Ana, total S/ 10.00');
    expect(render('{{n}} {{si}} {{no}} {{nada}} {{obj}}', { n: 3, si: true, no: false, obj: { a: 1 } })).toBe(
      '3 sí no  ',
    );
    expect(render('{{a.b.c}}', { a: 'texto' })).toBe('');
    expect(render('{{big}}', { big: 10n })).toBe('10');
  });

  it('en HTML escapa los datos y convierte saltos de línea', () => {
    expect(render('<p>{{x}}</p>', { x: '<script>"a" & \'b\'\nc' }, 'html')).toBe(
      '<p>&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;<br>c</p>',
    );
    expect(escapeHtml('<a>')).toBe('&lt;a&gt;');
  });

  it('recorre listas con each, this y variables de fuera', () => {
    const source = '{{#each items}}[{{name}}x{{qty}} {{moneda}}]{{/each}}{{#each notas}}<{{this}}>{{/each}}';
    expect(
      render(source, {
        moneda: 'PEN',
        items: [
          { name: 'A', qty: 1 },
          { name: 'B', qty: 2 },
        ],
        notas: ['x', 'y'],
      }),
    ).toBe('[Ax1 PEN][Bx2 PEN]<x><y>');
    expect(render('{{#each nada}}x{{/each}}', { nada: 'no es lista' })).toBe('');
  });

  it('if / else con valores falsos', () => {
    const source = '{{#if d}}con {{d}}{{else}}sin{{/if}}';
    expect(render(source, { d: 'S/ 5.00' })).toBe('con S/ 5.00');
    for (const d of [null, undefined, '', 0, false, []]) expect(render(source, { d })).toBe('sin');
    expect(render('{{#if l}}hay{{/if}}', { l: [1] })).toBe('hay');
    expect(render('{{#if x}}a{{/if}}b', {})).toBe('b');
  });

  it('rechaza sintaxis inválida', () => {
    for (const bad of [
      '{{#each items}}sin cerrar',
      '{{/if}}',
      '{{#if a}}{{/each}}',
      '{{else}}',
      '{{#if a}}{{else}}{{else}}{{/if}}',
      '{{ nombre con espacios }}',
      '{{#each 9items}}{{/each}}',
      '{{abierto',
      'cerrado}}',
      '{{{triple}}}',
    ]) {
      const parsed = parseTemplate(bad);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error.code).toBe('notifications.template_syntax');
    }
  });

  it('informa las variables de primer nivel usadas', () => {
    const parsed = parseTemplate(
      '{{a.b}} {{#each lista}}{{x}}{{/each}} {{#if c}}{{d}}{{else}}{{e}}{{/if}} {{this}}',
    );
    expect(parsed.ok && [...referencedVariables(parsed.value)].sort()).toEqual(['a', 'c', 'd', 'e', 'lista']);
  });

  it('valida una versión: asunto, cuerpos, tamaño y variables obligatorias', () => {
    const base = { subject: 'Pedido {{n}}', bodyHtml: '<p>{{n}} {{link}}</p>', bodyText: '{{n}} {{link}}' };
    expect(validateContent(base, ['link']).ok).toBe(true);
    const code = (content: typeof base, required: string[] = []) => {
      const result = validateContent(content, required);
      return result.ok ? null : result.error.code;
    };
    expect(code({ ...base, subject: '  ' })).toBe('notifications.invalid_subject');
    expect(code({ ...base, subject: 'x'.repeat(251) })).toBe('notifications.invalid_subject');
    expect(code({ ...base, bodyText: ' ' })).toBe('notifications.empty_body');
    expect(code({ ...base, bodyHtml: 'x'.repeat(100_001) })).toBe('notifications.body_too_long');
    expect(code({ ...base, subject: '{{#if}}' })).toBe('notifications.template_syntax');
    expect(code({ ...base, bodyHtml: '{{/if}}' })).toBe('notifications.template_syntax');
    expect(code({ ...base, bodyText: '{{/if}}' })).toBe('notifications.template_syntax');
    expect(code({ ...base, bodyText: '{{n}}' }, ['link'])).toBe('notifications.missing_variables');
  });

  it('renderiza asunto en una línea y cuerpos', () => {
    const parsed = validateContent(
      { subject: 'Hola\n{{n}}  <b>', bodyHtml: '<p>{{n}}</p>', bodyText: '{{n}}' },
      [],
    );
    expect(parsed.ok && renderContent(parsed.value, { n: 'A&B' })).toEqual({
      subject: 'Hola A&B <b>',
      html: '<p>A&amp;B</p>',
      text: 'A&B',
    });
  });
});

describe('plantillas de fábrica', () => {
  it.each(BUILTIN_TEMPLATES.map((t) => [t.code, t] as const))(
    '%s es válida y usa sus variables obligatorias',
    (_code, template) => {
      const parsed = validateContent(template.content, template.required);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const rendered = renderContent(parsed.value, template.sample);
      expect(rendered.subject).not.toMatch(/\{\{|\}\}/);
      expect(rendered.html).toContain('<html lang="es-PE">');
      expect(rendered.text).not.toContain('<');
    },
  );

  it('el enlace de la cuenta va escapado en el href y el nombre también', () => {
    const template = builtinTemplate('email_verification')!;
    const parsed = validateContent(template.content, template.required);
    const rendered =
      parsed.ok &&
      renderContent(parsed.value, { firstName: '<b>Ana</b>', link: 'https://t.pe/x?token=1&a=2', hours: 24 });
    expect(rendered && rendered.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(rendered && rendered.html).toContain('href="https://t.pe/x?token=1&amp;a=2"');
    expect(rendered && rendered.text).toContain('https://t.pe/x?token=1&a=2');
  });

  it('la constancia del reclamo copia la hoja y las notas legales', () => {
    const template = builtinTemplate('complaint_acknowledgment')!;
    const parsed = validateContent(template.content, template.required);
    const rendered = parsed.ok && renderContent(parsed.value, template.sample);
    expect(rendered && rendered.text).toContain('Detalle: El producto llegó dañado.');
    expect(rendered && rendered.html).toContain('INDECOPI');
    expect(builtinTemplate('no_existe')).toBeNull();
  });
});

describe('entrega', () => {
  it('la supresión bloquea marketing siempre y lo transaccional solo por rebote duro', () => {
    expect(suppressionBlocks('marketing', null)).toBe(false);
    expect(suppressionBlocks('marketing', 'unsubscribed')).toBe(true);
    expect(suppressionBlocks('transactional', 'spam_complaint')).toBe(false);
    expect(suppressionBlocks('transactional', 'manual')).toBe(false);
    expect(suppressionBlocks('transactional', 'hard_bounce')).toBe(true);
    expect(strongerSuppression(null, 'manual')).toBe(true);
    expect(strongerSuppression('manual', 'hard_bounce')).toBe(true);
    expect(strongerSuppression('hard_bounce', 'hard_bounce')).toBe(false);
    expect(strongerSuppression('spam_complaint', 'manual')).toBe(false);
  });

  it('reintenta con backoff y luego abandona', () => {
    const now = new Date('2027-01-07T12:00:00Z');
    expect(nextRetryAt(0, now)).toBeNull();
    expect(nextRetryAt(1, now)).toEqual(new Date('2027-01-07T12:01:00Z'));
    expect(nextRetryAt(5, now)).toEqual(new Date('2027-01-08T00:00:00Z'));
    expect(nextRetryAt(MAX_ATTEMPTS - 1, now)).not.toBeNull();
    expect(nextRetryAt(MAX_ATTEMPTS, now)).toBeNull();
  });

  const at = new Date('2027-01-07T12:00:00Z');

  it('los eventos solo hacen avanzar el estado', () => {
    expect(applyProviderEvent('sent', { type: 'delivered', occurredAt: at })).toEqual({
      status: 'delivered',
      timestamp: 'deliveredAt',
      suppress: null,
    });
    expect(applyProviderEvent('opened', { type: 'delivered', occurredAt: at }).status).toBeNull();
    expect(applyProviderEvent('delivered', { type: 'clicked', occurredAt: at }).status).toBe('clicked');
    expect(applyProviderEvent('bounced', { type: 'opened', occurredAt: at }).status).toBeNull();
    expect(applyProviderEvent('sent', { type: 'delayed', occurredAt: at }).status).toBeNull();
    expect(applyProviderEvent('sent', { type: 'failed', occurredAt: at }).status).toBe('failed');
    expect(applyProviderEvent('delivered', { type: 'failed', occurredAt: at }).status).toBeNull();
  });

  it('rebote duro y queja suprimen; el rebote temporal no cambia nada', () => {
    expect(applyProviderEvent('sent', { type: 'bounced', permanent: false, occurredAt: at })).toEqual({
      status: null,
      timestamp: null,
      suppress: null,
    });
    expect(applyProviderEvent('sent', { type: 'bounced', permanent: true, occurredAt: at })).toEqual({
      status: 'bounced',
      timestamp: 'bouncedAt',
      suppress: 'hard_bounce',
    });
    expect(
      applyProviderEvent('complained', { type: 'bounced', permanent: true, occurredAt: at }).status,
    ).toBeNull();
    expect(applyProviderEvent('delivered', { type: 'complained', occurredAt: at })).toEqual({
      status: 'complained',
      timestamp: null,
      suppress: 'spam_complaint',
    });
  });
});

describe('NotificationTemplate', () => {
  const props = (over: Partial<NotificationTemplateProps> = {}): NotificationTemplateProps => ({
    id: 't-1',
    code: 'order_cancelled',
    name: 'Pedido cancelado',
    channel: 'email',
    category: 'transactional',
    description: null,
    activeVersionNumber: null,
    isActive: true,
    versions: [],
    ...over,
  });
  const content = {
    subject: 'Cancelado {{orderNumber}}',
    bodyHtml: '<p>{{orderNumber}}</p>',
    bodyText: '{{orderNumber}}',
  };
  const now = new Date('2027-01-07T12:00:00Z');

  it('usa la versión de fábrica hasta tener una activa', () => {
    const template = NotificationTemplate.restore(props(), builtinTemplate('order_cancelled'));
    expect(template.effectiveContent()?.source).toBe('builtin');
    expect(template.requiredVariables).toEqual(['orderNumber']);
    expect(template.mandatory).toBe(false);
    expect(template.changed).toBe(false);
    const added = template.addVersion({ id: 'v-1', content, staffId: 's-1', now, activate: true });
    expect(added.ok && added.value.versionNumber).toBe(1);
    expect(template.addedVersions).toHaveLength(1);
    expect(template.changed).toBe(true);
    const effective = template.effectiveContent();
    expect(effective?.source === 'version' && effective.version.id).toBe('v-1');
    expect(template.addVersion({ id: 'v-2', content, staffId: null, now, activate: false }).ok).toBe(true);
    expect(template.snapshot.activeVersionNumber).toBe(1);
    expect(template.activate(2).ok).toBe(true);
    expect(template.snapshot.activeVersionNumber).toBe(2);
    expect(template.activate(null).ok).toBe(true);
    expect(template.effectiveContent()?.source).toBe('builtin');
  });

  it('valida la versión con las variables obligatorias', () => {
    const template = NotificationTemplate.restore(props(), builtinTemplate('order_cancelled'));
    const result = template.addVersion({
      id: 'v-1',
      content: { ...content, bodyText: 'sin número' },
      staffId: null,
      now,
      activate: true,
    });
    expect(!result.ok && result.error.code).toBe('notifications.missing_variables');
    expect(template.check(content).ok).toBe(true);
  });

  it('errores al activar y plantillas sin fábrica', () => {
    const template = NotificationTemplate.restore(props({ code: 'birthday', category: 'marketing' }), null);
    expect(template.effectiveContent()).toBeNull();
    const none = template.activate(null);
    expect(!none.ok && none.error.code).toBe('notifications.no_builtin');
    const missing = template.activate(9);
    expect(!missing.ok && missing.error.code).toBe('notifications.version_not_found');
    expect(template.requiredVariables).toEqual(['unsubscribeUrl']);
  });

  it('una versión guardada que no parsea cae a la de fábrica', () => {
    const broken = {
      id: 'v-1',
      versionNumber: 1,
      subject: '{{#if}}',
      bodyHtml: 'x',
      bodyText: 'x',
      createdByStaffId: null,
      createdAt: now,
    };
    const withBuiltin = NotificationTemplate.restore(
      props({ activeVersionNumber: 1, versions: [broken] }),
      builtinTemplate('order_cancelled'),
    );
    expect(withBuiltin.effectiveContent()?.source).toBe('builtin');
    expect(
      NotificationTemplate.restore(
        props({ activeVersionNumber: 1, versions: [broken] }),
        null,
      ).effectiveContent(),
    ).toBeNull();
  });

  it('solo correo y como máximo 200 versiones', () => {
    const whatsapp = NotificationTemplate.restore(props({ channel: 'whatsapp' }), null);
    const result = whatsapp.addVersion({ id: 'v', content, staffId: null, now, activate: false });
    expect(!result.ok && result.error.code).toBe('notifications.channel_unsupported');
    const versions = Array.from({ length: 200 }, (_, i) => ({
      id: `v-${i}`,
      versionNumber: i + 1,
      ...content,
      createdByStaffId: null,
      createdAt: now,
    }));
    const full = NotificationTemplate.restore(props({ versions }), null);
    const tooMany = full.addVersion({ id: 'x', content, staffId: null, now, activate: false });
    expect(!tooMany.ok && tooMany.error.code).toBe('notifications.too_many_versions');
  });

  it('las obligatorias no se desactivan', () => {
    const mandatory = NotificationTemplate.restore(
      props({ code: 'order_confirmation' }),
      builtinTemplate('order_confirmation'),
    );
    const result = mandatory.disable();
    expect(!result.ok && result.error.code).toBe('notifications.template_mandatory');
    const optional = NotificationTemplate.restore(props(), builtinTemplate('order_cancelled'));
    expect(optional.disable().ok).toBe(true);
    expect(optional.isActive).toBe(false);
    expect(optional.disable().ok).toBe(true);
    optional.enable();
    expect(optional.isActive).toBe(true);
    optional.enable();
    expect(optional.id).toBe('t-1');
    expect(optional.code).toBe('order_cancelled');
    expect(optional.category).toBe('transactional');
    expect(optional.channel).toBe('email');
  });
});
