import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError, UUID_PATTERN } from '@commerce/kernel';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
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
} from '../../application/ports';
import { builtinTemplate } from '../../domain/default-templates';
import { type NotificationChannel, type SuppressionReason } from '../../domain/delivery';
import { NotificationTemplate } from '../../domain/notification-template';

const LOCALE = 'es-PE';

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

// ─── Plantillas ───────────────────────────────────────────────────────────────

const TEMPLATE_INCLUDE = {
  versions: { where: { locale: LOCALE }, orderBy: { versionNumber: 'asc' } },
} satisfies Prisma.NotificationTemplateInclude;

type TemplateRow = Prisma.NotificationTemplateGetPayload<{ include: typeof TEMPLATE_INCLUDE }>;

function toTemplate(row: TemplateRow): NotificationTemplate {
  return NotificationTemplate.restore(
    {
      id: row.id,
      code: row.code,
      name: row.name,
      channel: row.channel,
      category: row.category,
      description: row.description,
      activeVersionNumber: row.activeVersionNumber,
      isActive: row.isActive,
      versions: row.versions.map((v) => ({
        id: v.id,
        versionNumber: v.versionNumber,
        subject: v.subject ?? '',
        bodyHtml: v.bodyHtml ?? '',
        bodyText: v.bodyText ?? '',
        createdByStaffId: v.createdByStaffId,
        createdAt: v.createdAt,
      })),
    },
    builtinTemplate(row.code),
  );
}

@Injectable()
export class PrismaNotificationTemplateRepository implements NotificationTemplateRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByCode(code: string): Promise<NotificationTemplate | null> {
    const row = await this.prisma.notificationTemplate.findUnique({
      where: { code },
      include: TEMPLATE_INCLUDE,
    });
    return row === null ? null : toTemplate(row);
  }

  async list(): Promise<NotificationTemplate[]> {
    const rows = await this.prisma.notificationTemplate.findMany({
      include: TEMPLATE_INCLUDE,
      orderBy: [{ category: 'asc' }, { code: 'asc' }],
    });
    return rows.map(toTemplate);
  }

  async save(template: NotificationTemplate): Promise<void> {
    const props = template.snapshot;
    try {
      await this.prisma.$transaction(async (tx) => {
        if (template.addedVersions.length > 0) {
          await tx.notificationTemplateVersion.createMany({
            data: template.addedVersions.map((v) => ({
              id: v.id,
              templateId: props.id,
              versionNumber: v.versionNumber,
              locale: LOCALE,
              subject: v.subject,
              bodyHtml: v.bodyHtml,
              bodyText: v.bodyText,
              variables:
                template.requiredVariables.length === 0 ? Prisma.DbNull : [...template.requiredVariables],
              createdByStaffId: v.createdByStaffId,
              createdAt: v.createdAt,
            })),
          });
        }
        if (template.changed) {
          await tx.notificationTemplate.update({
            where: { id: props.id },
            data: { activeVersionNumber: props.activeVersionNumber, isActive: props.isActive },
          });
        }
      });
    } catch (error) {
      // Otra persona creó la misma versión a la vez: recargar y volver a intentar.
      if (isUniqueViolation(error)) throw new ConcurrencyConflictError('NotificationTemplate', props.id);
      throw error;
    }
  }
}

// ─── Registro de envíos ───────────────────────────────────────────────────────

const LOG_INCLUDE = { template: { select: { code: true } } } satisfies Prisma.NotificationLogInclude;
type LogRow = Prisma.NotificationLogGetPayload<{ include: typeof LOG_INCLUDE }>;

function toRecord(row: LogRow): NotificationLogRecord {
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    templateId: row.templateId,
    templateCode: row.template?.code ?? null,
    templateVersionId: row.templateVersionId,
    channel: row.channel,
    category: row.category,
    recipient: row.recipient,
    customerId: row.customerId,
    sourceType: row.sourceEventType,
    sourceId: row.sourceEventId,
    status: row.status,
    suppressedReason: row.suppressedReason,
    provider: row.provider,
    providerMessageId: row.providerMessageId,
    subject: row.subject,
    variables:
      row.variables !== null && typeof row.variables === 'object' && !Array.isArray(row.variables)
        ? (row.variables as Record<string, unknown>)
        : null,
    error: row.error,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    queuedAt: row.queuedAt,
    sentAt: row.sentAt,
    deliveredAt: row.deliveredAt,
    openedAt: row.openedAt,
    clickedAt: row.clickedAt,
    bouncedAt: row.bouncedAt,
  };
}

@Injectable()
export class PrismaNotificationLogStore implements NotificationLogStore {
  constructor(private readonly prisma: PrismaService) {}

  async claim(entry: NewLogEntry): Promise<{ created: boolean; record: NotificationLogRecord }> {
    try {
      const row = await this.prisma.notificationLog.create({
        data: {
          id: entry.id,
          idempotencyKey: entry.idempotencyKey,
          templateId: entry.templateId,
          channel: entry.channel,
          category: entry.category,
          recipient: entry.recipient,
          customerId: entry.customerId,
          sourceEventType: entry.sourceType,
          // `source_event_id` es UUID: un origen con otro formato queda solo en el tipo.
          sourceEventId: entry.sourceId !== null && UUID_PATTERN.test(entry.sourceId) ? entry.sourceId : null,
          flowEnrollmentId: entry.flowEnrollmentId,
          campaignId: entry.campaignId,
          status: 'queued',
          variables: entry.variables === null ? Prisma.DbNull : (entry.variables as Prisma.InputJsonObject),
          queuedAt: entry.queuedAt,
          nextAttemptAt: entry.nextAttemptAt,
        },
        include: LOG_INCLUDE,
      });
      return { created: true, record: toRecord(row) };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const existing = await this.prisma.notificationLog.findUniqueOrThrow({
        where: { idempotencyKey: entry.idempotencyKey },
        include: LOG_INCLUDE,
      });
      return { created: false, record: toRecord(existing) };
    }
  }

  async update(id: string, patch: LogPatch): Promise<void> {
    const data: Prisma.NotificationLogUncheckedUpdateInput =
      patch.kind === 'sent'
        ? {
            status: 'sent',
            templateVersionId: patch.templateVersionId,
            subject: patch.subject,
            provider: patch.provider,
            providerMessageId: patch.providerMessageId,
            attempts: patch.attempts,
            sentAt: patch.at,
            nextAttemptAt: null,
            error: null,
          }
        : patch.kind === 'failed'
          ? {
              status: 'failed',
              templateVersionId: patch.templateVersionId,
              ...(patch.subject === null ? {} : { subject: patch.subject }),
              error: patch.error,
              attempts: patch.attempts,
              nextAttemptAt: patch.nextAttemptAt,
            }
          : { status: 'suppressed', suppressedReason: patch.reason, nextAttemptAt: null };
    await this.prisma.notificationLog.update({ where: { id }, data });
  }

  async lease(id: string, expected: Date, leaseUntil: Date): Promise<boolean> {
    const { count } = await this.prisma.notificationLog.updateMany({
      where: { id, status: { in: ['queued', 'failed'] }, nextAttemptAt: expected },
      data: { nextAttemptAt: leaseUntil },
    });
    return count === 1;
  }

  async due(now: Date, limit: number): Promise<NotificationLogRecord[]> {
    const rows = await this.prisma.notificationLog.findMany({
      where: { status: { in: ['queued', 'failed'] }, nextAttemptAt: { lte: now } },
      orderBy: { nextAttemptAt: 'asc' },
      take: limit,
      include: LOG_INCLUDE,
    });
    return rows.map(toRecord);
  }

  async findById(id: string): Promise<NotificationLogRecord | null> {
    if (!UUID_PATTERN.test(id)) return null;
    const row = await this.prisma.notificationLog.findUnique({ where: { id }, include: LOG_INCLUDE });
    return row === null ? null : toRecord(row);
  }

  async findByProviderMessage(provider: string, messageId: string): Promise<NotificationLogRecord | null> {
    const row = await this.prisma.notificationLog.findFirst({
      where: { provider, providerMessageId: messageId },
      include: LOG_INCLUDE,
    });
    return row === null ? null : toRecord(row);
  }

  async applyProviderUpdate(id: string, update: ProviderUpdate): Promise<void> {
    await this.prisma.notificationLog.update({
      where: { id },
      data: {
        ...(update.status === null ? {} : { status: update.status }),
        ...(update.timestamp === null ? {} : { [update.timestamp]: update.at }),
        ...(update.error === null ? {} : { error: update.error.slice(0, 1_000) }),
      },
    });
  }

  async list(filter: LogFilter): Promise<{ items: NotificationLogRecord[]; total: number }> {
    const where: Prisma.NotificationLogWhereInput = {
      ...(filter.recipient === null ? {} : { recipient: { contains: filter.recipient } }),
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(filter.templateCode === null ? {} : { template: { code: filter.templateCode } }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.notificationLog.findMany({
        where,
        orderBy: [{ queuedAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: LOG_INCLUDE,
      }),
      this.prisma.notificationLog.count({ where }),
    ]);
    return { items: rows.map(toRecord), total };
  }
}

// ─── Lista de supresión ───────────────────────────────────────────────────────

type SuppressionRow = Prisma.SuppressionEntryGetPayload<object>;

const toEntry = (row: SuppressionRow): SuppressionEntry => ({
  id: row.id,
  channel: row.channel,
  address: row.address,
  reason: row.reason as SuppressionReason,
  createdAt: row.createdAt,
});

@Injectable()
export class PrismaSuppressionList implements SuppressionList {
  constructor(private readonly prisma: PrismaService) {}

  async reasonFor(channel: NotificationChannel, address: string): Promise<SuppressionReason | null> {
    const row = await this.prisma.suppressionEntry.findUnique({
      where: { channel_address: { channel, address } },
      select: { reason: true },
    });
    return (row?.reason as SuppressionReason | undefined) ?? null;
  }

  async upsert(entry: SuppressionEntry): Promise<SuppressionEntry> {
    const row = await this.prisma.suppressionEntry.upsert({
      where: { channel_address: { channel: entry.channel, address: entry.address } },
      create: entry,
      // Solo un rebote duro reemplaza el motivo (bloquea también lo transaccional).
      update: entry.reason === 'hard_bounce' ? { reason: 'hard_bounce' } : {},
    });
    return toEntry(row);
  }

  async remove(id: string): Promise<boolean> {
    if (!UUID_PATTERN.test(id)) return false;
    const { count } = await this.prisma.suppressionEntry.deleteMany({ where: { id } });
    return count === 1;
  }

  async list(filter: SuppressionFilter): Promise<{ items: SuppressionEntry[]; total: number }> {
    const where: Prisma.SuppressionEntryWhereInput = {
      ...(filter.q === null ? {} : { address: { contains: filter.q } }),
      ...(filter.reason === null ? {} : { reason: filter.reason }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.suppressionEntry.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.suppressionEntry.count({ where }),
    ]);
    return { items: rows.map(toEntry), total };
  }
}
