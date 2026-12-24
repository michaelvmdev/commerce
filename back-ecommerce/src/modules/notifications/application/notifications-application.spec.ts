import { type EventBus } from '@nestjs/cqrs';
import { ConcurrencyConflictError, FixedClock, type IdGenerator } from '@commerce/kernel';

import { type EmailMessage, type EmailReceipt, type EmailSender } from '../../../shared/application/email';
import { NotificationSentLater } from '../../../shared/application/notifications';
import { builtinTemplate } from '../domain/default-templates';
import { type NotificationStatus, type SuppressionReason } from '../domain/delivery';
import { NotificationTemplate, type NotificationTemplateProps } from '../domain/notification-template';
import {
  ActivateTemplateVersionCommand,
  ActivateTemplateVersionHandler,
  AddSuppressionCommand,
  AddSuppressionHandler,
  ApplyEmailProviderEventCommand,
  ApplyEmailProviderEventHandler,
  CreateTemplateVersionCommand,
  CreateTemplateVersionHandler,
  GetNotificationLogHandler,
  GetNotificationLogQuery,
  GetNotificationTemplateHandler,
  GetNotificationTemplateQuery,
  ListNotificationLogHandler,
  ListNotificationLogQuery,
  ListNotificationTemplatesHandler,
  ListSuppressionsHandler,
  ListSuppressionsQuery,
  PreviewTemplateHandler,
  PreviewTemplateQuery,
  RemoveSuppressionCommand,
  RemoveSuppressionHandler,
  ResendNotificationCommand,
  ResendNotificationHandler,
  RetryNotificationsCommand,
  RetryNotificationsHandler,
  SetTemplateEnabledCommand,
  SetTemplateEnabledHandler,
} from './notification-commands';
import { NotificationDispatcher } from './notification-dispatcher';
import {
  type LogFilter,
  type LogPatch,
  type NewLogEntry,
  type NotificationLogRecord,
  type NotificationLogStore,
  type NotificationTemplateRepository,
  type ProviderUpdate,
  type SuppressionEntry,
  type SuppressionFilter,
  type SuppressionList,
} from './ports';

// ─── Fakes en memoria ─────────────────────────────────────────────────────────

class Ids implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `id-${this.n}`;
  }
}

class FakeTemplates implements NotificationTemplateRepository {
  readonly rows = new Map<string, NotificationTemplateProps>();
  conflictOnSave = false;

  add(code: string, over: Partial<NotificationTemplateProps> = {}): void {
    this.rows.set(code, {
      id: `tpl-${code}`,
      code,
      name: code,
      channel: 'email',
      category: 'transactional',
      description: null,
      activeVersionNumber: null,
      isActive: true,
      versions: [],
      ...over,
    });
  }

  async findByCode(code: string): Promise<NotificationTemplate | null> {
    const row = this.rows.get(code);
    return row === undefined ? null : NotificationTemplate.restore(row, builtinTemplate(code));
  }

  async list(): Promise<NotificationTemplate[]> {
    return [...this.rows.values()].map((row) => NotificationTemplate.restore(row, builtinTemplate(row.code)));
  }

  async save(template: NotificationTemplate): Promise<void> {
    if (this.conflictOnSave) throw new ConcurrencyConflictError('NotificationTemplate', template.id);
    this.rows.set(template.code, template.snapshot);
  }
}

class FakeLog implements NotificationLogStore {
  readonly rows: NotificationLogRecord[] = [];
  leaseResult = true;

  async claim(entry: NewLogEntry) {
    const existing = this.rows.find((r) => r.idempotencyKey === entry.idempotencyKey);
    if (existing !== undefined) return { created: false, record: existing };
    const record: NotificationLogRecord = {
      ...entry,
      templateCode: entry.templateId.replace('tpl-', ''),
      templateVersionId: null,
      status: 'queued',
      suppressedReason: null,
      provider: null,
      providerMessageId: null,
      subject: null,
      error: null,
      attempts: 0,
      sentAt: null,
      deliveredAt: null,
      openedAt: null,
      clickedAt: null,
      bouncedAt: null,
    };
    this.rows.push(record);
    return { created: true, record };
  }

  private set(id: string, patch: Partial<NotificationLogRecord>): void {
    const index = this.rows.findIndex((r) => r.id === id);
    this.rows[index] = { ...this.rows[index]!, ...patch };
  }

  async update(id: string, patch: LogPatch): Promise<void> {
    switch (patch.kind) {
      case 'sent':
        return this.set(id, {
          status: 'sent',
          templateVersionId: patch.templateVersionId,
          subject: patch.subject,
          provider: patch.provider,
          providerMessageId: patch.providerMessageId,
          attempts: patch.attempts,
          sentAt: patch.at,
          nextAttemptAt: null,
          error: null,
        });
      case 'failed':
        return this.set(id, {
          status: 'failed',
          error: patch.error,
          attempts: patch.attempts,
          nextAttemptAt: patch.nextAttemptAt,
          subject: patch.subject,
        });
      case 'suppressed':
        return this.set(id, { status: 'suppressed', suppressedReason: patch.reason, nextAttemptAt: null });
    }
  }

  async lease(id: string, expected: Date, leaseUntil: Date): Promise<boolean> {
    const row = this.rows.find((r) => r.id === id);
    if (!this.leaseResult || row?.nextAttemptAt?.getTime() !== expected.getTime()) return false;
    this.set(id, { nextAttemptAt: leaseUntil });
    return true;
  }

  async due(now: Date): Promise<NotificationLogRecord[]> {
    return this.rows.filter(
      (r) =>
        (r.status === 'queued' || r.status === 'failed') &&
        r.nextAttemptAt !== null &&
        r.nextAttemptAt.getTime() <= now.getTime(),
    );
  }

  async findById(id: string): Promise<NotificationLogRecord | null> {
    return this.rows.find((r) => r.id === id) ?? null;
  }

  async findByProviderMessage(provider: string, messageId: string): Promise<NotificationLogRecord | null> {
    return this.rows.find((r) => r.provider === provider && r.providerMessageId === messageId) ?? null;
  }

  async applyProviderUpdate(id: string, update: ProviderUpdate): Promise<void> {
    this.set(id, {
      ...(update.status === null ? {} : { status: update.status }),
      ...(update.timestamp === null ? {} : { [update.timestamp]: update.at }),
      ...(update.error === null ? {} : { error: update.error }),
    });
  }

  async list(filter: LogFilter) {
    const items = this.rows.filter(
      (r) =>
        (filter.recipient === null || r.recipient.includes(filter.recipient)) &&
        (filter.status === null || r.status === filter.status) &&
        (filter.templateCode === null || r.templateCode === filter.templateCode),
    );
    return { items, total: items.length };
  }
}

class FakeSuppressions implements SuppressionList {
  readonly rows: SuppressionEntry[] = [];

  async reasonFor(_channel: string, address: string): Promise<SuppressionReason | null> {
    return this.rows.find((r) => r.address === address)?.reason ?? null;
  }

  async upsert(entry: SuppressionEntry): Promise<SuppressionEntry> {
    const index = this.rows.findIndex((r) => r.address === entry.address);
    if (index === -1) {
      this.rows.push(entry);
      return entry;
    }
    if (entry.reason === 'hard_bounce') this.rows[index] = { ...this.rows[index]!, reason: 'hard_bounce' };
    return this.rows[index]!;
  }

  async remove(id: string): Promise<boolean> {
    const index = this.rows.findIndex((r) => r.id === id);
    if (index === -1) return false;
    this.rows.splice(index, 1);
    return true;
  }

  async list(filter: SuppressionFilter) {
    const items = this.rows.filter(
      (r) =>
        (filter.q === null || r.address.includes(filter.q)) &&
        (filter.reason === null || r.reason === filter.reason),
    );
    return { items, total: items.length };
  }
}

class FakeEmail implements EmailSender {
  readonly provider = 'fake';
  readonly sent: EmailMessage[] = [];
  failures = 0;

  async send(message: EmailMessage): Promise<EmailReceipt> {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('Proveedor caído');
    }
    this.sent.push(message);
    return { messageId: `msg-${this.sent.length}` };
  }
}

function setup() {
  const clock = new FixedClock(new Date('2027-01-07T15:00:00Z'));
  const ids = new Ids();
  const templates = new FakeTemplates();
  const log = new FakeLog();
  const suppressions = new FakeSuppressions();
  const email = new FakeEmail();
  const published: unknown[] = [];
  const events = { publish: (event: unknown) => published.push(event) } as unknown as EventBus;
  const dispatcher = new NotificationDispatcher(templates, log, suppressions, email, ids, clock, events);
  for (const code of ['order_cancelled', 'order_confirmation', 'password_reset']) templates.add(code);
  templates.add('birthday', { category: 'marketing' });
  return { clock, ids, templates, log, suppressions, email, published, events, dispatcher };
}

const cancelled = (key = 'order_cancelled:o-1') => ({
  template: 'order_cancelled',
  to: ' Ana@Correo.pe ',
  customerId: 'c-1',
  idempotencyKey: key,
  source: { type: 'order.cancelled', id: 'o-1' },
  variables: { customerName: 'Ana', orderNumber: '#10001', expired: true },
});

describe('NotificationDispatcher', () => {
  it('registra, renderiza la versión de fábrica y envía con la clave del registro', async () => {
    const { dispatcher, email, log } = setup();
    const outcome = await dispatcher.notify(cancelled());
    expect(outcome).toEqual({ status: 'sent', logId: 'id-1' });
    expect(email.sent[0]).toMatchObject({
      to: 'ana@correo.pe',
      subject: 'Tu pedido #10001 fue cancelado',
      idempotencyKey: 'id-1',
    });
    expect(email.sent[0]!.text).toContain('porque no recibimos el pago a tiempo');
    expect(log.rows[0]).toMatchObject({
      status: 'sent',
      provider: 'fake',
      providerMessageId: 'msg-1',
      attempts: 1,
      nextAttemptAt: null,
      sourceType: 'order.cancelled',
      variables: { orderNumber: '#10001' },
    });
  });

  it('la misma clave no se envía dos veces', async () => {
    const { dispatcher, email } = setup();
    await dispatcher.notify(cancelled());
    expect(await dispatcher.notify(cancelled())).toEqual({ status: 'duplicate', logId: 'id-1' });
    expect(email.sent).toHaveLength(1);
  });

  it('plantilla inexistente o un error inesperado no lanzan', async () => {
    const { dispatcher, log } = setup();
    expect(await dispatcher.notify({ ...cancelled(), template: 'no_existe' })).toEqual({
      status: 'failed',
      logId: null,
    });
    jest.spyOn(log, 'claim').mockRejectedValueOnce(new Error('BD caída'));
    expect(await dispatcher.notify(cancelled())).toEqual({ status: 'failed', logId: null });
  });

  it('plantilla desactivada y supresión', async () => {
    const { dispatcher, templates, suppressions, log, email } = setup();
    templates.add('order_cancelled', { isActive: false });
    expect((await dispatcher.notify(cancelled('k-1'))).status).toBe('suppressed');
    expect(log.rows[0]!.suppressedReason).toBe('template_disabled');

    templates.add('order_cancelled');
    suppressions.rows.push({
      id: 's',
      channel: 'email',
      address: 'ana@correo.pe',
      reason: 'spam_complaint',
      createdAt: new Date(),
    });
    expect((await dispatcher.notify(cancelled('k-2'))).status).toBe('sent');
    expect(
      (await dispatcher.notify({ ...cancelled('k-3'), template: 'birthday', variables: {} })).status,
    ).toBe('suppressed');
    suppressions.rows[0] = { ...suppressions.rows[0]!, reason: 'hard_bounce' };
    expect((await dispatcher.notify(cancelled('k-4'))).status).toBe('suppressed');
    expect(log.rows.at(-1)!.suppressedReason).toBe('hard_bounce');
    expect(email.sent).toHaveLength(1);
  });

  it('el marketing exige el enlace de baja y lo manda en las cabeceras', async () => {
    const { dispatcher, templates, log, email } = setup();
    templates.add('welcome', { category: 'marketing' });
    const base = { ...cancelled('m-1'), template: 'welcome', attribution: { flowEnrollmentId: 'enr-1' } };
    expect((await dispatcher.notify({ ...base, variables: { firstName: 'Ana' } })).status).toBe('failed');
    expect(log.rows[0]).toMatchObject({ error: 'Un correo de marketing necesita el enlace de baja' });
    const sent = await dispatcher.notify({
      ...base,
      idempotencyKey: 'm-2',
      variables: { firstName: 'Ana', unsubscribeUrl: 'https://api.tienda.pe/baja?token=t' },
    });
    expect(sent.status).toBe('sent');
    expect(email.sent.at(-1)!.headers).toEqual({
      'List-Unsubscribe': '<https://api.tienda.pe/baja?token=t>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
    expect(email.sent.at(-1)!.text).toContain('https://api.tienda.pe/baja?token=t');
  });

  it('sin contenido o canal sin proveedor queda fallido sin reintento', async () => {
    const { dispatcher, templates, log } = setup();
    expect((await dispatcher.notify({ ...cancelled('k-1'), template: 'birthday' })).status).toBe('failed');
    expect(log.rows[0]).toMatchObject({
      status: 'failed',
      nextAttemptAt: null,
      error: 'La plantilla no tiene una versión activa',
    });
    templates.add('order_cancelled', { channel: 'whatsapp' });
    expect((await dispatcher.notify(cancelled('k-2'))).status).toBe('failed');
    expect(log.rows[1]!.error).toMatch(/whatsapp/);
  });

  it('si el proveedor falla programa el reintento con backoff', async () => {
    const { dispatcher, email, log } = setup();
    email.failures = 1;
    expect((await dispatcher.notify(cancelled())).status).toBe('failed');
    expect(log.rows[0]).toMatchObject({
      status: 'failed',
      attempts: 1,
      error: 'Proveedor caído',
      subject: 'Tu pedido #10001 fue cancelado',
      nextAttemptAt: new Date('2027-01-07T15:01:00Z'),
    });
  });

  it('con variables secretas no guarda nada ni reintenta', async () => {
    const { dispatcher, email, log } = setup();
    email.failures = 1;
    const outcome = await dispatcher.notify({
      template: 'password_reset',
      to: 'ana@correo.pe',
      idempotencyKey: 'password_reset:t-1',
      variables: { firstName: 'Ana', link: 'https://tienda.pe/x?token=SECRETO', minutes: 60 },
      sensitive: ['link'],
    });
    expect(outcome.status).toBe('failed');
    expect(log.rows[0]).toMatchObject({
      variables: null,
      nextAttemptAt: null,
      sourceType: null,
      customerId: null,
    });
  });

  it('el barrido reintenta lo pendiente y avisa por el EventBus', async () => {
    const { dispatcher, email, log, clock, published, templates } = setup();
    email.failures = 1;
    await dispatcher.notify(cancelled('k-1'));
    // Un envío que quedó en curso (el proceso murió) y otros que no se pueden retomar.
    await log.claim({
      ...(await baseEntry('k-2', 'order_cancelled')),
      nextAttemptAt: new Date('2027-01-07T15:05:00Z'),
    });
    await log.claim({
      ...(await baseEntry('k-3', 'order_cancelled')),
      variables: null,
      nextAttemptAt: new Date('2027-01-07T15:00:00Z'),
    });
    await log.claim({
      ...(await baseEntry('k-4', 'borrada')),
      nextAttemptAt: new Date('2027-01-07T15:00:00Z'),
    });

    clock.set(new Date('2027-01-07T15:00:30Z'));
    expect(await dispatcher.retryDue()).toEqual({ processed: 2, sent: 0, failed: 1, skipped: 1 });
    expect(log.rows[3]).toMatchObject({ status: 'failed', error: 'La plantilla ya no existe' });

    clock.set(new Date('2027-01-07T15:20:00Z'));
    expect(await dispatcher.retryDue()).toEqual({ processed: 3, sent: 2, failed: 0, skipped: 1 });
    expect(log.rows[0]).toMatchObject({ status: 'sent', attempts: 2 });
    expect(published).toEqual([
      new NotificationSentLater(
        'id-1',
        'order_cancelled',
        { type: 'order.cancelled', id: 'o-1' },
        clock.now(),
      ),
    ]);
    expect(email.sent).toHaveLength(2);
    expect(templates.rows.size).toBe(4);
  });

  it('el barrido no toca lo que otro barrido ya tomó y sobrevive a errores', async () => {
    const { dispatcher, email, log, clock, templates } = setup();
    email.failures = 1;
    await dispatcher.notify(cancelled());
    clock.set(new Date('2027-01-07T16:00:00Z'));
    log.leaseResult = false;
    expect(await dispatcher.retryDue()).toEqual({ processed: 1, sent: 0, failed: 0, skipped: 1 });
    log.leaseResult = true;
    jest.spyOn(templates, 'findByCode').mockRejectedValueOnce(new Error('BD caída'));
    expect(await dispatcher.retryDue()).toEqual({ processed: 1, sent: 0, failed: 1, skipped: 0 });
  });
});

async function baseEntry(key: string, code: string): Promise<NewLogEntry> {
  return {
    id: `log-${key}`,
    idempotencyKey: key,
    templateId: `tpl-${code}`,
    channel: 'email',
    category: 'transactional',
    recipient: 'ana@correo.pe',
    customerId: null,
    sourceType: null,
    sourceId: null,
    flowEnrollmentId: null,
    campaignId: null,
    variables: { orderNumber: '#1' },
    queuedAt: new Date('2027-01-07T14:00:00Z'),
    nextAttemptAt: null,
  };
}

describe('plantillas en el backoffice', () => {
  const content = {
    subject: 'Cancelado {{orderNumber}}',
    bodyHtml: '<p>{{orderNumber}}</p>',
    bodyText: '{{orderNumber}}',
  };

  it('lista, detalle, nueva versión, activar y volver a la de fábrica', async () => {
    const { templates, ids, clock } = setup();
    const list = await new ListNotificationTemplatesHandler(templates).execute();
    expect(list.find((t) => t.code === 'order_confirmation')).toMatchObject({
      mandatory: true,
      contentSource: 'builtin',
      versionsCount: 0,
    });
    expect(list.find((t) => t.code === 'birthday')!.contentSource).toBe('none');

    const created = await new CreateTemplateVersionHandler(templates, ids, clock).execute(
      new CreateTemplateVersionCommand('order_cancelled', content, true, 'staff-1'),
    );
    expect(created.ok && created.value).toMatchObject({
      activeVersionNumber: 1,
      contentSource: 'version',
      current: content,
      requiredVariables: ['orderNumber'],
    });

    const back = await new ActivateTemplateVersionHandler(templates).execute(
      new ActivateTemplateVersionCommand('order_cancelled', null),
    );
    expect(back.ok && back.value.current?.subject).toBe('Tu pedido {{orderNumber}} fue cancelado');

    const detail = await new GetNotificationTemplateHandler(templates).execute(
      new GetNotificationTemplateQuery('order_cancelled'),
    );
    expect(detail.ok && detail.value.versions.map((v) => v.versionNumber)).toEqual([1]);
    const none = await new GetNotificationTemplateHandler(templates).execute(
      new GetNotificationTemplateQuery('birthday'),
    );
    expect(none.ok && none.value.current).toBeNull();
  });

  it('errores: inexistente, inválida, versión inexistente y conflicto', async () => {
    const { templates, ids, clock } = setup();
    const create = new CreateTemplateVersionHandler(templates, ids, clock);
    const missing = await create.execute(new CreateTemplateVersionCommand('nope', content, true, 's'));
    expect(!missing.ok && missing.error.code).toBe('notifications.template_not_found');
    const invalid = await create.execute(
      new CreateTemplateVersionCommand('order_cancelled', { ...content, bodyText: 'x' }, true, 's'),
    );
    expect(!invalid.ok && invalid.error.code).toBe('notifications.missing_variables');
    const activate = new ActivateTemplateVersionHandler(templates);
    const noVersion = await activate.execute(new ActivateTemplateVersionCommand('order_cancelled', 7));
    expect(!noVersion.ok && noVersion.error.code).toBe('notifications.version_not_found');
    const noTemplate = await activate.execute(new ActivateTemplateVersionCommand('nope', 1));
    expect(noTemplate.ok).toBe(false);
    templates.conflictOnSave = true;
    await expect(
      create.execute(new CreateTemplateVersionCommand('order_cancelled', content, true, 's')),
    ).rejects.toBeInstanceOf(ConcurrencyConflictError);
  });

  it('activar y desactivar', async () => {
    const { templates } = setup();
    const handler = new SetTemplateEnabledHandler(templates);
    const off = await handler.execute(new SetTemplateEnabledCommand('order_cancelled', false));
    expect(off.ok && off.value.isActive).toBe(false);
    const on = await handler.execute(new SetTemplateEnabledCommand('order_cancelled', true));
    expect(on.ok && on.value.isActive).toBe(true);
    const mandatory = await handler.execute(new SetTemplateEnabledCommand('order_confirmation', false));
    expect(!mandatory.ok && mandatory.error.code).toBe('notifications.template_mandatory');
    expect((await handler.execute(new SetTemplateEnabledCommand('nope', true))).ok).toBe(false);
  });

  it('vista previa con contenido propio, el vigente o variables de prueba', async () => {
    const { templates } = setup();
    const preview = new PreviewTemplateHandler(templates);
    const current = await preview.execute(new PreviewTemplateQuery('order_cancelled', null, null));
    expect(current.ok && current.value.subject).toBe('Tu pedido #10458 fue cancelado');
    const draft = await preview.execute(
      new PreviewTemplateQuery('order_cancelled', content, { orderNumber: '#1' }),
    );
    expect(draft.ok && draft.value).toEqual({ subject: 'Cancelado #1', html: '<p>#1</p>', text: '#1' });
    const invalid = await preview.execute(
      new PreviewTemplateQuery('order_cancelled', { ...content, subject: '{{/if}}' }, null),
    );
    expect(!invalid.ok && invalid.error.code).toBe('notifications.template_syntax');
    const none = await preview.execute(new PreviewTemplateQuery('birthday', null, null));
    expect(!none.ok && none.error.code).toBe('notifications.no_content');
    expect((await preview.execute(new PreviewTemplateQuery('nope', null, null))).ok).toBe(false);
  });
});

describe('registro de envíos', () => {
  it('lista, detalle y reenvío con clave nueva', async () => {
    const { dispatcher, log, ids, events, clock, published } = setup();
    await dispatcher.notify(cancelled());
    const list = await new ListNotificationLogHandler(log).execute(
      new ListNotificationLogQuery(' ANA@', 'sent', 'order_cancelled', 1, 20),
    );
    expect(list.total).toBe(1);
    const found = await new GetNotificationLogHandler(log).execute(new GetNotificationLogQuery('id-1'));
    expect(found.ok && found.value.recipient).toBe('ana@correo.pe');
    const missing = await new GetNotificationLogHandler(log).execute(new GetNotificationLogQuery('x'));
    expect(!missing.ok && missing.error.code).toBe('notifications.not_found');

    const resend = new ResendNotificationHandler(log, ids, dispatcher, events, clock);
    const result = await resend.execute(new ResendNotificationCommand('id-1'));
    expect(result.ok && result.value).toEqual({ logId: 'id-3', status: 'sent' });
    expect(log.rows[1]!.idempotencyKey).toBe('resend:id-2:id-1');
    expect(published).toHaveLength(1);
    expect((await resend.execute(new ResendNotificationCommand('x'))).ok).toBe(false);
  });

  it('no reenvía los que llevaban enlaces secretos', async () => {
    const { dispatcher, log, ids, events, clock, published } = setup();
    await dispatcher.notify({
      template: 'password_reset',
      to: 'ana@correo.pe',
      idempotencyKey: 'k',
      variables: { link: 'x' },
      sensitive: ['link'],
    });
    const result = await new ResendNotificationHandler(log, ids, dispatcher, events, clock).execute(
      new ResendNotificationCommand('id-1'),
    );
    expect(!result.ok && result.error.code).toBe('notifications.not_resendable');

    await log.claim({ ...(await baseEntry('k-2', 'order_cancelled')), sourceType: null });
    const sourceless = await new ResendNotificationHandler(log, ids, dispatcher, events, clock).execute(
      new ResendNotificationCommand('log-k-2'),
    );
    expect(sourceless.ok && sourceless.value.status).toBe('sent');
    expect((published[0] as NotificationSentLater).source).toBeNull();
  });

  it('el comando de reintento delega en el despachador', async () => {
    const { dispatcher } = setup();
    expect(await new RetryNotificationsHandler(dispatcher).execute(new RetryNotificationsCommand())).toEqual({
      processed: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
    });
  });
});

describe('eventos del proveedor y supresión', () => {
  const at = new Date('2027-01-07T15:10:00Z');

  async function sentLog() {
    const context = setup();
    await context.dispatcher.notify(cancelled());
    const handler = new ApplyEmailProviderEventHandler(
      context.log,
      context.suppressions,
      context.ids,
      context.clock,
    );
    return { ...context, handler };
  }

  it('entregado, abierto y repetidos', async () => {
    const { handler, log } = await sentLog();
    const event = (type: 'delivered' | 'opened') =>
      new ApplyEmailProviderEventCommand('fake', 'msg-1', ['ana@correo.pe'], { type, occurredAt: at });
    expect(await handler.execute(event('delivered'))).toBe('applied');
    expect(await handler.execute(event('opened'))).toBe('applied');
    expect(await handler.execute(event('delivered'))).toBe('unchanged');
    expect(log.rows[0]).toMatchObject({ status: 'opened', deliveredAt: at, openedAt: at });
  });

  it('rebote duro: estado, detalle y supresión', async () => {
    const { handler, log, suppressions } = await sentLog();
    expect(
      await handler.execute(
        new ApplyEmailProviderEventCommand('fake', 'msg-1', [], {
          type: 'bounced',
          permanent: true,
          occurredAt: at,
          detail: 'Mailbox does not exist',
        }),
      ),
    ).toBe('applied');
    expect(log.rows[0]).toMatchObject({ status: 'bounced', bouncedAt: at, error: 'Mailbox does not exist' });
    expect(suppressions.rows[0]).toMatchObject({ address: 'ana@correo.pe', reason: 'hard_bounce' });
  });

  it('queja de un correo desconocido suprime igual', async () => {
    const { handler, suppressions } = await sentLog();
    expect(
      await handler.execute(
        new ApplyEmailProviderEventCommand('fake', 'otro', [' Luis@Correo.pe'], {
          type: 'complained',
          occurredAt: at,
        }),
      ),
    ).toBe('unknown_message');
    expect(suppressions.rows[0]).toMatchObject({ address: 'luis@correo.pe', reason: 'spam_complaint' });
  });

  it('agregar, listar y quitar de la lista de supresión', async () => {
    const { suppressions, ids, clock } = setup();
    const add = new AddSuppressionHandler(suppressions, ids, clock);
    const added = await add.execute(new AddSuppressionCommand(' Ana@Correo.pe ', 'manual'));
    expect(added.ok && added.value).toMatchObject({ address: 'ana@correo.pe', reason: 'manual' });
    const again = await add.execute(new AddSuppressionCommand('ana@correo.pe', 'unsubscribed'));
    expect(!again.ok && again.error.code).toBe('notifications.already_suppressed');
    const invalid = await add.execute(new AddSuppressionCommand('no es correo', 'manual'));
    expect(!invalid.ok && invalid.error.code).toBe('notifications.invalid_address');

    const list = await new ListSuppressionsHandler(suppressions).execute(
      new ListSuppressionsQuery(' ANA ', 'manual', 1, 20),
    );
    expect(list.total).toBe(1);
    const all = await new ListSuppressionsHandler(suppressions).execute(
      new ListSuppressionsQuery(null, null, 1, 20),
    );
    expect(all.total).toBe(1);

    const remove = new RemoveSuppressionHandler(suppressions);
    expect((await remove.execute(new RemoveSuppressionCommand(added.ok ? added.value.id : ''))).ok).toBe(
      true,
    );
    const gone = await remove.execute(new RemoveSuppressionCommand('x'));
    expect(!gone.ok && gone.error.code).toBe('notifications.suppression_not_found');
  });
});

// Tipos que solo se usan en las firmas de los fakes.
export type { NotificationStatus };
