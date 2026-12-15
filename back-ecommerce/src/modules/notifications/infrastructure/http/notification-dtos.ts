import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { type TemplateDetail, type TemplateSummary } from '../../application/notification-commands';
import { type NotificationLogRecord, type SuppressionEntry } from '../../application/ports';
import {
  NOTIFICATION_STATUSES,
  type NotificationStatus,
  SUPPRESSION_REASONS,
  type SuppressionReason,
} from '../../domain/delivery';
import { type TemplateVersionProps } from '../../domain/notification-template';
import { type RenderedMessage, type TemplateContent } from '../../domain/template';

// ─── Plantillas ───────────────────────────────────────────────────────────────

export class TemplateContentDto implements TemplateContent {
  @ApiProperty({ example: 'Tu pedido {{orderNumber}} fue cancelado', maxLength: 250 })
  @IsString()
  @MaxLength(250)
  subject!: string;

  @ApiProperty({ description: 'HTML con variables `{{x}}`, `{{#each}}` y `{{#if}}` (los datos se escapan)' })
  @IsString()
  @MaxLength(100_000)
  bodyHtml!: string;

  @ApiProperty({ description: 'Versión en texto plano (obligatoria)' })
  @IsString()
  @MaxLength(100_000)
  bodyText!: string;
}

export class CreateTemplateVersionDto extends TemplateContentDto {
  @ApiPropertyOptional({ default: true, description: 'Activarla al crearla' })
  @IsOptional()
  @IsBoolean()
  activate?: boolean;
}

export class ActivateTemplateVersionDto {
  @ApiProperty({ nullable: true, type: Number, description: '`null` = volver a la versión de fábrica' })
  @IsOptional()
  @IsInt()
  @Min(1)
  versionNumber!: number | null;
}

export class PreviewTemplateDto {
  @ApiPropertyOptional({ type: TemplateContentDto, description: 'Sin contenido: el que sale hoy' })
  @IsOptional()
  @ValidateNested()
  @Type(() => TemplateContentDto)
  content?: TemplateContentDto;

  @ApiPropertyOptional({ type: Object, description: 'Sin variables: las de ejemplo de la plantilla' })
  @IsOptional()
  @IsObject()
  variables?: Record<string, unknown>;
}

export class RenderedMessageDto implements RenderedMessage {
  @ApiProperty() subject!: string;
  @ApiProperty() html!: string;
  @ApiProperty() text!: string;
}

export class TemplateSummaryDto implements TemplateSummary {
  @ApiProperty({ example: 'order_confirmation' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['email', 'whatsapp', 'sms', 'push', 'in_app'] }) channel!: TemplateSummary['channel'];
  @ApiProperty({ enum: ['transactional', 'marketing'] }) category!: TemplateSummary['category'];
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ description: 'Obligatoria: no se puede desactivar' }) mandatory!: boolean;
  @ApiProperty({ nullable: true, type: Number }) activeVersionNumber!: number | null;
  @ApiProperty({ enum: ['version', 'builtin', 'none'], description: '`none` = no se puede enviar' })
  contentSource!: TemplateSummary['contentSource'];
  @ApiProperty() versionsCount!: number;
}

class TemplateVersionDto implements TemplateVersionProps {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() versionNumber!: number;
  @ApiProperty() subject!: string;
  @ApiProperty() bodyHtml!: string;
  @ApiProperty() bodyText!: string;
  @ApiProperty({ nullable: true, type: String }) createdByStaffId!: string | null;
  @ApiProperty() createdAt!: Date;
}

export class TemplateDetailDto extends TemplateSummaryDto implements TemplateDetail {
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ type: [String], description: 'Variables que toda versión debe usar' })
  requiredVariables!: string[];
  @ApiProperty({ type: Object }) sampleVariables!: Record<string, unknown>;
  @ApiProperty({ type: TemplateContentDto, nullable: true }) current!: TemplateContent | null;
  @ApiProperty({ type: TemplateContentDto, nullable: true }) builtin!: TemplateContent | null;
  @ApiProperty({ type: [TemplateVersionDto] }) versions!: TemplateVersionDto[];

  static from(detail: TemplateDetail): TemplateDetailDto {
    return {
      ...detail,
      requiredVariables: [...detail.requiredVariables],
      sampleVariables: { ...detail.sampleVariables },
      versions: [...detail.versions],
    };
  }
}

// ─── Registro de envíos ───────────────────────────────────────────────────────

export class ListNotificationLogQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Parte del correo del destinatario' })
  @IsOptional()
  @IsString()
  @MaxLength(254)
  recipient?: string;

  @ApiPropertyOptional({ enum: NOTIFICATION_STATUSES })
  @IsOptional()
  @IsIn(NOTIFICATION_STATUSES)
  status?: NotificationStatus;

  @ApiPropertyOptional({ example: 'order_confirmation' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  template?: string;
}

export class NotificationLogDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) template!: string | null;
  @ApiProperty() channel!: string;
  @ApiProperty() category!: string;
  @ApiProperty() recipient!: string;
  @ApiProperty({ nullable: true, type: String }) customerId!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'order.paid' }) sourceType!: string | null;
  @ApiProperty({ nullable: true, type: String }) sourceId!: string | null;
  @ApiProperty({ enum: NOTIFICATION_STATUSES }) status!: NotificationStatus;
  @ApiProperty({ nullable: true, type: String }) suppressedReason!: string | null;
  @ApiProperty({ nullable: true, type: String }) subject!: string | null;
  @ApiProperty({ nullable: true, type: String }) error!: string | null;
  @ApiProperty() attempts!: number;
  @ApiProperty({ nullable: true, type: Date }) nextAttemptAt!: Date | null;
  @ApiProperty({ description: 'false si llevaba un enlace secreto (no se guarda ni se reenvía)' })
  resendable!: boolean;
  @ApiProperty({ nullable: true, type: String }) provider!: string | null;
  @ApiProperty({ nullable: true, type: String }) providerMessageId!: string | null;
  @ApiProperty() queuedAt!: Date;
  @ApiProperty({ nullable: true, type: Date }) sentAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) deliveredAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) openedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) clickedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) bouncedAt!: Date | null;

  static from(record: NotificationLogRecord): NotificationLogDto {
    return {
      id: record.id,
      template: record.templateCode,
      channel: record.channel,
      category: record.category,
      recipient: record.recipient,
      customerId: record.customerId,
      sourceType: record.sourceType,
      sourceId: record.sourceId,
      status: record.status,
      suppressedReason: record.suppressedReason,
      subject: record.subject,
      error: record.error,
      attempts: record.attempts,
      nextAttemptAt: record.nextAttemptAt,
      resendable: record.variables !== null,
      provider: record.provider,
      providerMessageId: record.providerMessageId,
      queuedAt: record.queuedAt,
      sentAt: record.sentAt,
      deliveredAt: record.deliveredAt,
      openedAt: record.openedAt,
      clickedAt: record.clickedAt,
      bouncedAt: record.bouncedAt,
    };
  }
}

export class NotificationLogDetailDto extends NotificationLogDto {
  @ApiProperty({ type: Object, nullable: true, description: 'Variables con las que se renderizó' })
  variables!: Record<string, unknown> | null;

  static override from(record: NotificationLogRecord): NotificationLogDetailDto {
    return { ...NotificationLogDto.from(record), variables: record.variables };
  }
}

export class NotificationLogListDto extends PageMetaDto {
  @ApiProperty({ type: [NotificationLogDto] }) items!: NotificationLogDto[];
}

export class ResendOutcomeDto {
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) logId!: string | null;
  @ApiProperty({ enum: ['sent', 'suppressed', 'failed', 'duplicate'] }) status!: string;
}

// ─── Supresión ────────────────────────────────────────────────────────────────

export class ListSuppressionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Parte del correo' })
  @IsOptional()
  @IsString()
  @MaxLength(254)
  q?: string;

  @ApiPropertyOptional({ enum: SUPPRESSION_REASONS })
  @IsOptional()
  @IsIn(SUPPRESSION_REASONS)
  reason?: SuppressionReason;
}

export class AddSuppressionDto {
  @ApiProperty({ example: 'cliente@correo.pe' })
  @IsString()
  @MaxLength(254)
  address!: string;

  @ApiPropertyOptional({ enum: ['manual', 'unsubscribed'], default: 'manual' })
  @IsOptional()
  @IsIn(['manual', 'unsubscribed'])
  reason?: 'manual' | 'unsubscribed';
}

export class SuppressionDto implements SuppressionEntry {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() channel!: SuppressionEntry['channel'];
  @ApiProperty() address!: string;
  @ApiProperty({ enum: SUPPRESSION_REASONS }) reason!: SuppressionReason;
  @ApiProperty() createdAt!: Date;
}

export class SuppressionListDto extends PageMetaDto {
  @ApiProperty({ type: [SuppressionDto] }) items!: SuppressionDto[];
}
