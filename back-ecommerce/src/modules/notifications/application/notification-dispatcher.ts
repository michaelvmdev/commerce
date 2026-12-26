import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import { type Clock, type IdGenerator } from '@commerce/kernel';

import { EMAIL_SENDER, type EmailSender } from '../../../shared/application/email';
import {
  type NotificationOutcome,
  type NotificationRequest,
  NotificationSentLater,
  type Notifier,
} from '../../../shared/application/notifications';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { nextRetryAt, SEND_LEASE_MS, suppressionBlocks } from '../domain/delivery';
import {
  type NotificationTemplate,
  REPLY_TO_VARIABLE,
  UNSUBSCRIBE_VARIABLE,
} from '../domain/notification-template';
import { renderContent } from '../domain/template';
import {
  NOTIFICATION_LOG_STORE,
  NOTIFICATION_TEMPLATE_REPOSITORY,
  type NotificationLogRecord,
  type NotificationLogStore,
  type NotificationTemplateRepository,
  SUPPRESSION_LIST,
  type SuppressionList,
} from './ports';

export interface RetryResult {
  readonly processed: number;
  readonly sent: number;
  readonly failed: number;
  readonly skipped: number;
}

const MAX_ERROR = 1_000;

/**
 * Implementación del puerto `Notifier` (doc 09 §7): registra el envío con su clave idempotente,
 * revisa plantilla activa y supresión, renderiza la versión vigente, envía y anota el resultado.
 * Si el proveedor falla, queda `failed` con la fecha del siguiente intento (backoff); el barrido
 * `retryDue` lo retoma. Nunca lanza.
 */
@Injectable()
export class NotificationDispatcher implements Notifier {
  private readonly logger = new Logger(NotificationDispatcher.name);

  constructor(
    @Inject(NOTIFICATION_TEMPLATE_REPOSITORY) private readonly templates: NotificationTemplateRepository,
    @Inject(NOTIFICATION_LOG_STORE) private readonly log: NotificationLogStore,
    @Inject(SUPPRESSION_LIST) private readonly suppressions: SuppressionList,
    @Inject(EMAIL_SENDER) private readonly email: EmailSender,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly events: EventBus,
  ) {}

  async notify(request: NotificationRequest): Promise<NotificationOutcome> {
    try {
      return await this.dispatch(request);
    } catch (error) {
      this.logger.error(
        { err: error, template: request.template, key: request.idempotencyKey },
        'No se pudo procesar la notificación',
      );
      return { status: 'failed', logId: null };
    }
  }

  /** Reintenta los envíos pendientes cuya hora llegó (Vercel Cron). */
  async retryDue(limit = 50): Promise<RetryResult> {
    const now = this.clock.now();
    const due = await this.log.due(now, limit);
    let sent = 0;
    let failed = 0;
    let skipped = 0;
    for (const record of due) {
      const expected = record.nextAttemptAt;
      if (expected === null || record.variables === null || record.templateCode === null) {
        skipped += 1;
        continue;
      }
      if (!(await this.log.lease(record.id, expected, new Date(now.getTime() + SEND_LEASE_MS)))) {
        skipped += 1;
        continue;
      }
      try {
        const template = await this.templates.findByCode(record.templateCode);
        const outcome =
          template === null
            ? await this.giveUp(record, 'La plantilla ya no existe')
            : await this.deliver(template, record, record.variables);
        if (outcome.status === 'sent') sent += 1;
        else failed += 1;
      } catch (error) {
        failed += 1;
        this.logger.error({ err: error, logId: record.id }, 'Falló el reintento de la notificación');
      }
    }
    return { processed: due.length, sent, failed, skipped };
  }

  private async dispatch(request: NotificationRequest): Promise<NotificationOutcome> {
    const template = await this.templates.findByCode(request.template);
    if (template === null) {
      this.logger.error(
        { template: request.template, key: request.idempotencyKey },
        `Plantilla de notificación ${request.template} inexistente`,
      );
      return { status: 'failed', logId: null };
    }
    const now = this.clock.now();
    const secret = (request.sensitive ?? []).length > 0;
    const { created, record } = await this.log.claim({
      id: this.ids.next(),
      idempotencyKey: request.idempotencyKey,
      templateId: template.id,
      channel: template.channel,
      category: template.category,
      recipient: request.to.trim().toLowerCase(),
      customerId: request.customerId ?? null,
      sourceType: request.source?.type ?? null,
      sourceId: request.source?.id ?? null,
      flowEnrollmentId: request.attribution?.flowEnrollmentId ?? null,
      campaignId: request.attribution?.campaignId ?? null,
      // Con variables secretas no se guarda nada: no se podrá reintentar ni reenviar.
      variables: secret ? null : { ...request.variables },
      queuedAt: now,
      nextAttemptAt: secret ? null : new Date(now.getTime() + SEND_LEASE_MS),
    });
    if (!created) return { status: 'duplicate', logId: record.id };
    return this.deliver(template, record, request.variables);
  }

  private async deliver(
    template: NotificationTemplate,
    record: NotificationLogRecord,
    variables: Readonly<Record<string, unknown>>,
  ): Promise<NotificationOutcome> {
    if (!template.isActive) {
      await this.log.update(record.id, { kind: 'suppressed', reason: 'template_disabled' });
      return { status: 'suppressed', logId: record.id };
    }
    const reason = await this.suppressions.reasonFor(record.channel, record.recipient);
    if (suppressionBlocks(template.category, reason)) {
      await this.log.update(record.id, { kind: 'suppressed', reason: reason! });
      return { status: 'suppressed', logId: record.id };
    }
    if (template.channel !== 'email') return this.giveUp(record, `Canal ${template.channel} sin proveedor`);
    const content = template.effectiveContent();
    if (content === null) return this.giveUp(record, 'La plantilla no tiene una versión activa');
    const unsubscribeUrl = variables[UNSUBSCRIBE_VARIABLE];
    if (template.category === 'marketing' && (typeof unsubscribeUrl !== 'string' || unsubscribeUrl === '')) {
      return this.giveUp(record, 'Un correo de marketing necesita el enlace de baja');
    }

    const rendered = renderContent(content.parsed, variables);
    const replyTo = variables[REPLY_TO_VARIABLE];
    const templateVersionId = content.source === 'version' ? content.version.id : null;
    const attempts = record.attempts + 1;
    try {
      const receipt = await this.email.send({
        to: record.recipient,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        idempotencyKey: record.id,
        ...(typeof replyTo === 'string' && replyTo !== '' ? { replyTo } : {}),
        ...(template.category === 'marketing'
          ? {
              headers: {
                'List-Unsubscribe': `<${String(unsubscribeUrl)}>`,
                'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
              },
            }
          : {}),
      });
      const at = this.clock.now();
      await this.log.update(record.id, {
        kind: 'sent',
        templateVersionId,
        subject: rendered.subject,
        provider: this.email.provider,
        providerMessageId: receipt.messageId,
        attempts,
        at,
      });
      if (record.attempts > 0) {
        this.events.publish(
          new NotificationSentLater(
            record.id,
            template.code,
            record.sourceType === null ? null : { type: record.sourceType, id: record.sourceId },
            at,
          ),
        );
      }
      return { status: 'sent', logId: record.id };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const nextAttemptAt = record.variables === null ? null : nextRetryAt(attempts, this.clock.now());
      this.logger.warn(
        { err: error, logId: record.id, template: template.code, attempts },
        nextAttemptAt === null ? 'Envío fallido (sin más reintentos)' : 'Envío fallido: se reintentará',
      );
      await this.log.update(record.id, {
        kind: 'failed',
        templateVersionId,
        subject: rendered.subject,
        error: message.slice(0, MAX_ERROR),
        attempts,
        nextAttemptAt,
      });
      return { status: 'failed', logId: record.id };
    }
  }

  private async giveUp(record: NotificationLogRecord, reason: string): Promise<NotificationOutcome> {
    this.logger.error({ logId: record.id }, reason);
    await this.log.update(record.id, {
      kind: 'failed',
      templateVersionId: null,
      subject: null,
      error: reason,
      attempts: record.attempts,
      nextAttemptAt: null,
    });
    return { status: 'failed', logId: record.id };
  }
}
