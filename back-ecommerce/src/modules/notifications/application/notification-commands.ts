import { Inject, Logger } from '@nestjs/common';
import {
  CommandHandler,
  EventBus,
  type ICommandHandler,
  type IQueryHandler,
  QueryHandler,
} from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { NotificationSentLater } from '../../../shared/application/notifications';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  applyProviderEvent,
  type NotificationChannel,
  type NotificationStatus,
  type ProviderEvent,
  strongerSuppression,
  type SuppressionReason,
} from '../domain/delivery';
import { type NotificationTemplate, type TemplateVersionProps } from '../domain/notification-template';
import { type RenderedMessage, renderContent, type TemplateContent } from '../domain/template';
import { NotificationDispatcher, type RetryResult } from './notification-dispatcher';
import {
  NOTIFICATION_LOG_STORE,
  NOTIFICATION_TEMPLATE_REPOSITORY,
  type NotificationLogRecord,
  type NotificationLogStore,
  type NotificationTemplateRepository,
  SUPPRESSION_LIST,
  type SuppressionEntry,
  type SuppressionList,
} from './ports';

const templateNotFound = () =>
  DomainError.notFound('notifications.template_not_found', 'La plantilla no existe');

async function loadTemplate(
  templates: NotificationTemplateRepository,
  code: string,
): Promise<Result<NotificationTemplate, DomainError>> {
  const template = await templates.findByCode(code);
  return template === null ? err(templateNotFound()) : ok(template);
}

// ─── Plantillas ───────────────────────────────────────────────────────────────

export interface TemplateSummary {
  readonly code: string;
  readonly name: string;
  readonly channel: NotificationChannel;
  readonly category: 'transactional' | 'marketing';
  readonly isActive: boolean;
  readonly mandatory: boolean;
  readonly activeVersionNumber: number | null;
  /** De dónde sale hoy el contenido: versión, de fábrica o ninguno (no se puede enviar). */
  readonly contentSource: 'version' | 'builtin' | 'none';
  readonly versionsCount: number;
}

function summarize(template: NotificationTemplate): TemplateSummary {
  const props = template.snapshot;
  return {
    code: props.code,
    name: props.name,
    channel: props.channel,
    category: props.category,
    isActive: props.isActive,
    mandatory: template.mandatory,
    activeVersionNumber: props.activeVersionNumber,
    contentSource: template.effectiveContent()?.source ?? 'none',
    versionsCount: props.versions.length,
  };
}

export class ListNotificationTemplatesQuery {}

@QueryHandler(ListNotificationTemplatesQuery)
export class ListNotificationTemplatesHandler implements IQueryHandler<
  ListNotificationTemplatesQuery,
  TemplateSummary[]
> {
  constructor(
    @Inject(NOTIFICATION_TEMPLATE_REPOSITORY) private readonly templates: NotificationTemplateRepository,
  ) {}

  async execute(): Promise<TemplateSummary[]> {
    return (await this.templates.list()).map(summarize);
  }
}

export interface TemplateDetail extends TemplateSummary {
  readonly description: string | null;
  readonly requiredVariables: readonly string[];
  readonly sampleVariables: Readonly<Record<string, unknown>>;
  /** Contenido que sale hoy (versión activa o de fábrica). */
  readonly current: TemplateContent | null;
  /** Contenido de fábrica, para empezar una versión desde él o volver a él. */
  readonly builtin: TemplateContent | null;
  readonly versions: readonly TemplateVersionProps[];
}

export class GetNotificationTemplateQuery {
  constructor(readonly code: string) {}
}

@QueryHandler(GetNotificationTemplateQuery)
export class GetNotificationTemplateHandler implements IQueryHandler<
  GetNotificationTemplateQuery,
  Result<TemplateDetail, DomainError>
> {
  constructor(
    @Inject(NOTIFICATION_TEMPLATE_REPOSITORY) private readonly templates: NotificationTemplateRepository,
  ) {}

  async execute({ code }: GetNotificationTemplateQuery): Promise<Result<TemplateDetail, DomainError>> {
    const loaded = await loadTemplate(this.templates, code);
    if (!loaded.ok) return loaded;
    return ok(detail(loaded.value));
  }
}

function detail(template: NotificationTemplate): TemplateDetail {
  const props = template.snapshot;
  const effective = template.effectiveContent();
  const builtin = template.builtin?.content ?? null;
  return {
    ...summarize(template),
    description: props.description,
    requiredVariables: template.requiredVariables,
    sampleVariables: template.builtin?.sample ?? {},
    current:
      effective === null
        ? null
        : effective.source === 'version'
          ? {
              subject: effective.version.subject,
              bodyHtml: effective.version.bodyHtml,
              bodyText: effective.version.bodyText,
            }
          : builtin,
    builtin,
    versions: [...props.versions].sort((a, b) => b.versionNumber - a.versionNumber),
  };
}

export class CreateTemplateVersionCommand {
  constructor(
    readonly code: string,
    readonly content: TemplateContent,
    readonly activate: boolean,
    readonly staffId: string,
  ) {}
}

@CommandHandler(CreateTemplateVersionCommand)
export class CreateTemplateVersionHandler implements ICommandHandler<
  CreateTemplateVersionCommand,
  Result<TemplateDetail, DomainError>
> {
  constructor(
    @Inject(NOTIFICATION_TEMPLATE_REPOSITORY) private readonly templates: NotificationTemplateRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: CreateTemplateVersionCommand): Promise<Result<TemplateDetail, DomainError>> {
    const loaded = await loadTemplate(this.templates, cmd.code);
    if (!loaded.ok) return loaded;
    const template = loaded.value;
    const added = template.addVersion({
      id: this.ids.next(),
      content: cmd.content,
      staffId: cmd.staffId,
      now: this.clock.now(),
      activate: cmd.activate,
    });
    if (!added.ok) return added;
    await this.templates.save(template);
    return ok(detail(template));
  }
}

export class ActivateTemplateVersionCommand {
  constructor(
    readonly code: string,
    /** `null` = volver a la de fábrica. */
    readonly versionNumber: number | null,
  ) {}
}

@CommandHandler(ActivateTemplateVersionCommand)
export class ActivateTemplateVersionHandler implements ICommandHandler<
  ActivateTemplateVersionCommand,
  Result<TemplateDetail, DomainError>
> {
  constructor(
    @Inject(NOTIFICATION_TEMPLATE_REPOSITORY) private readonly templates: NotificationTemplateRepository,
  ) {}

  async execute(cmd: ActivateTemplateVersionCommand): Promise<Result<TemplateDetail, DomainError>> {
    const loaded = await loadTemplate(this.templates, cmd.code);
    if (!loaded.ok) return loaded;
    const activated = loaded.value.activate(cmd.versionNumber);
    if (!activated.ok) return activated;
    await this.templates.save(loaded.value);
    return ok(detail(loaded.value));
  }
}

export class SetTemplateEnabledCommand {
  constructor(
    readonly code: string,
    readonly enabled: boolean,
  ) {}
}

@CommandHandler(SetTemplateEnabledCommand)
export class SetTemplateEnabledHandler implements ICommandHandler<
  SetTemplateEnabledCommand,
  Result<TemplateDetail, DomainError>
> {
  constructor(
    @Inject(NOTIFICATION_TEMPLATE_REPOSITORY) private readonly templates: NotificationTemplateRepository,
  ) {}

  async execute(cmd: SetTemplateEnabledCommand): Promise<Result<TemplateDetail, DomainError>> {
    const loaded = await loadTemplate(this.templates, cmd.code);
    if (!loaded.ok) return loaded;
    const template = loaded.value;
    if (cmd.enabled) template.enable();
    else {
      const disabled = template.disable();
      if (!disabled.ok) return disabled;
    }
    await this.templates.save(template);
    return ok(detail(template));
  }
}

export class PreviewTemplateQuery {
  constructor(
    readonly code: string,
    /** Contenido a probar (sin guardar); `null` = el que sale hoy. */
    readonly content: TemplateContent | null,
    /** Variables de prueba; `null` = las de ejemplo. */
    readonly variables: Record<string, unknown> | null,
  ) {}
}

@QueryHandler(PreviewTemplateQuery)
export class PreviewTemplateHandler implements IQueryHandler<
  PreviewTemplateQuery,
  Result<RenderedMessage, DomainError>
> {
  constructor(
    @Inject(NOTIFICATION_TEMPLATE_REPOSITORY) private readonly templates: NotificationTemplateRepository,
  ) {}

  async execute(query: PreviewTemplateQuery): Promise<Result<RenderedMessage, DomainError>> {
    const loaded = await loadTemplate(this.templates, query.code);
    if (!loaded.ok) return loaded;
    const template = loaded.value;
    const variables = query.variables ?? template.builtin?.sample ?? {};
    if (query.content !== null) {
      const checked = template.check(query.content);
      if (!checked.ok) return checked;
      return ok(renderContent(checked.value, variables));
    }
    const effective = template.effectiveContent();
    if (effective === null) {
      return err(
        DomainError.businessRule('notifications.no_content', 'La plantilla no tiene una versión activa'),
      );
    }
    return ok(renderContent(effective.parsed, variables));
  }
}

// ─── Registro de envíos ───────────────────────────────────────────────────────

export class ListNotificationLogQuery {
  constructor(
    readonly recipient: string | null,
    readonly status: NotificationStatus | null,
    readonly templateCode: string | null,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(ListNotificationLogQuery)
export class ListNotificationLogHandler implements IQueryHandler<
  ListNotificationLogQuery,
  { items: NotificationLogRecord[]; total: number }
> {
  constructor(@Inject(NOTIFICATION_LOG_STORE) private readonly log: NotificationLogStore) {}

  execute(query: ListNotificationLogQuery): Promise<{ items: NotificationLogRecord[]; total: number }> {
    return this.log.list({
      recipient: query.recipient?.trim().toLowerCase() || null,
      status: query.status,
      templateCode: query.templateCode,
      page: query.page,
      pageSize: query.pageSize,
    });
  }
}

const logNotFound = () => DomainError.notFound('notifications.not_found', 'El envío no existe');

export class GetNotificationLogQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetNotificationLogQuery)
export class GetNotificationLogHandler implements IQueryHandler<
  GetNotificationLogQuery,
  Result<NotificationLogRecord, DomainError>
> {
  constructor(@Inject(NOTIFICATION_LOG_STORE) private readonly log: NotificationLogStore) {}

  async execute({ id }: GetNotificationLogQuery): Promise<Result<NotificationLogRecord, DomainError>> {
    const record = await this.log.findById(id);
    return record === null ? err(logNotFound()) : ok(record);
  }
}

export interface ResendOutcome {
  readonly logId: string | null;
  readonly status: 'sent' | 'suppressed' | 'failed' | 'duplicate';
}

export class ResendNotificationCommand {
  constructor(readonly id: string) {}
}

/**
 * Reenvío manual de un envío registrado, con las mismas variables y la versión vigente de la
 * plantilla, como un envío nuevo (clave nueva). No aplica a los que llevaban enlaces secretos.
 */
@CommandHandler(ResendNotificationCommand)
export class ResendNotificationHandler implements ICommandHandler<
  ResendNotificationCommand,
  Result<ResendOutcome, DomainError>
> {
  constructor(
    @Inject(NOTIFICATION_LOG_STORE) private readonly log: NotificationLogStore,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly dispatcher: NotificationDispatcher,
    private readonly events: EventBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ id }: ResendNotificationCommand): Promise<Result<ResendOutcome, DomainError>> {
    const record = await this.log.findById(id);
    if (record === null) return err(logNotFound());
    if (record.variables === null || record.templateCode === null) {
      return err(
        DomainError.businessRule(
          'notifications.not_resendable',
          'Este envío llevaba un enlace de un solo uso: el cliente debe pedir otro',
        ),
      );
    }
    const source = record.sourceType === null ? null : { type: record.sourceType, id: record.sourceId };
    const outcome = await this.dispatcher.notify({
      template: record.templateCode,
      to: record.recipient,
      customerId: record.customerId,
      idempotencyKey: `resend:${this.ids.next()}:${record.id}`,
      ...(source === null ? {} : { source }),
      variables: record.variables,
    });
    if (outcome.status === 'sent' && outcome.logId !== null) {
      this.events.publish(
        new NotificationSentLater(outcome.logId, record.templateCode, source, this.clock.now()),
      );
    }
    return ok({ logId: outcome.logId, status: outcome.status });
  }
}

export class RetryNotificationsCommand {
  constructor(readonly limit = 50) {}
}

@CommandHandler(RetryNotificationsCommand)
export class RetryNotificationsHandler implements ICommandHandler<RetryNotificationsCommand, RetryResult> {
  constructor(private readonly dispatcher: NotificationDispatcher) {}

  execute({ limit }: RetryNotificationsCommand): Promise<RetryResult> {
    return this.dispatcher.retryDue(limit);
  }
}

// ─── Webhook del proveedor ────────────────────────────────────────────────────

export class ApplyEmailProviderEventCommand {
  constructor(
    readonly provider: string,
    readonly messageId: string,
    readonly recipients: readonly string[],
    readonly event: ProviderEvent,
  ) {}
}

export type ProviderEventResult = 'applied' | 'unchanged' | 'unknown_message';

/**
 * Evento del proveedor (entregado, abierto, rebote, queja…): actualiza el envío y alimenta la
 * lista de supresión (rebote duro y queja de spam). Repetido o desordenado no retrocede nada.
 */
@CommandHandler(ApplyEmailProviderEventCommand)
export class ApplyEmailProviderEventHandler implements ICommandHandler<
  ApplyEmailProviderEventCommand,
  ProviderEventResult
> {
  private readonly logger = new Logger(ApplyEmailProviderEventHandler.name);

  constructor(
    @Inject(NOTIFICATION_LOG_STORE) private readonly log: NotificationLogStore,
    @Inject(SUPPRESSION_LIST) private readonly suppressions: SuppressionList,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ApplyEmailProviderEventCommand): Promise<ProviderEventResult> {
    const record = await this.log.findByProviderMessage(cmd.provider, cmd.messageId);
    // Un correo que no está en el registro (otro sistema con la misma cuenta) igual suprime.
    const effect = applyProviderEvent(record?.status ?? 'sent', cmd.event);
    const recipients = record === null ? cmd.recipients : [record.recipient];
    if (effect.suppress !== null) {
      for (const address of recipients) {
        await this.suppress(address.trim().toLowerCase(), effect.suppress);
      }
    }
    if (record === null) {
      this.logger.warn({ messageId: cmd.messageId }, 'Evento del proveedor de un correo desconocido');
      return 'unknown_message';
    }
    if (effect.status === null && effect.timestamp === null) return 'unchanged';
    await this.log.applyProviderUpdate(record.id, {
      status: effect.status,
      timestamp: effect.timestamp,
      at: cmd.event.occurredAt,
      error: cmd.event.type === 'bounced' || cmd.event.type === 'failed' ? (cmd.event.detail ?? null) : null,
    });
    return 'applied';
  }

  private async suppress(address: string, reason: SuppressionReason): Promise<void> {
    await this.suppressions.upsert({
      id: this.ids.next(),
      channel: 'email',
      address,
      reason,
      createdAt: this.clock.now(),
    });
  }
}

// ─── Lista de supresión ───────────────────────────────────────────────────────

export class ListSuppressionsQuery {
  constructor(
    readonly q: string | null,
    readonly reason: SuppressionReason | null,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(ListSuppressionsQuery)
export class ListSuppressionsHandler implements IQueryHandler<
  ListSuppressionsQuery,
  { items: SuppressionEntry[]; total: number }
> {
  constructor(@Inject(SUPPRESSION_LIST) private readonly suppressions: SuppressionList) {}

  execute(query: ListSuppressionsQuery): Promise<{ items: SuppressionEntry[]; total: number }> {
    return this.suppressions.list({
      q: query.q?.trim().toLowerCase() || null,
      reason: query.reason,
      page: query.page,
      pageSize: query.pageSize,
    });
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class AddSuppressionCommand {
  constructor(
    readonly address: string,
    readonly reason: 'manual' | 'unsubscribed',
  ) {}
}

@CommandHandler(AddSuppressionCommand)
export class AddSuppressionHandler implements ICommandHandler<
  AddSuppressionCommand,
  Result<SuppressionEntry, DomainError>
> {
  constructor(
    @Inject(SUPPRESSION_LIST) private readonly suppressions: SuppressionList,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: AddSuppressionCommand): Promise<Result<SuppressionEntry, DomainError>> {
    const address = cmd.address.trim().toLowerCase();
    if (!EMAIL.test(address) || address.length > 254) {
      return err(DomainError.validation('notifications.invalid_address', 'Correo inválido'));
    }
    const current = await this.suppressions.reasonFor('email', address);
    const entry = {
      id: this.ids.next(),
      channel: 'email' as const,
      address,
      reason: cmd.reason,
      createdAt: this.clock.now(),
    };
    if (current !== null && !strongerSuppression(current, cmd.reason)) {
      return err(
        DomainError.conflict('notifications.already_suppressed', `El correo ya está suprimido (${current})`),
      );
    }
    return ok(await this.suppressions.upsert(entry));
  }
}

export class RemoveSuppressionCommand {
  constructor(readonly id: string) {}
}

@CommandHandler(RemoveSuppressionCommand)
export class RemoveSuppressionHandler implements ICommandHandler<
  RemoveSuppressionCommand,
  Result<void, DomainError>
> {
  constructor(@Inject(SUPPRESSION_LIST) private readonly suppressions: SuppressionList) {}

  async execute({ id }: RemoveSuppressionCommand): Promise<Result<void, DomainError>> {
    return (await this.suppressions.remove(id))
      ? ok(undefined)
      : err(DomainError.notFound('notifications.suppression_not_found', 'La dirección no está suprimida'));
  }
}
