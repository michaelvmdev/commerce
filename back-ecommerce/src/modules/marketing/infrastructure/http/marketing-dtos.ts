import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { type MarketingRun } from '../../application/marketing-runner';
import {
  type AlertSubscription,
  type CampaignDetail,
  type CampaignSummary,
  type FlowDetail,
  type FlowSummary,
  type MarketingSettings,
  type PreferencesView,
  type SendStats,
} from '../../application/ports';
import { type UnsubscribeView } from '../../application/store-commands';
import { MARKETING_TOPICS, PREFERENCE_TOPICS, WEEKLY_CAP_MAX } from '../../domain/audience';
import { CAMPAIGN_STATUSES } from '../../domain/campaign';
import { FLOW_LIMITS, FLOW_TRIGGERS } from '../../domain/flow';

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

// ─── Ajustes ──────────────────────────────────────────────────────────────────

export class MarketingSettingsDto {
  @ApiProperty({ example: 3, description: 'Máximo de correos de marketing por cliente en 7 días' })
  weeklyCap!: number;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;

  static from(settings: MarketingSettings): MarketingSettingsDto {
    return {
      weeklyCap: settings.weeklyCap,
      version: settings.version,
      updatedAt: settings.updatedAt.toISOString(),
    };
  }
}

export class UpdateMarketingSettingsDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty({ minimum: 0, maximum: WEEKLY_CAP_MAX }) @IsInt() weeklyCap!: number;
}

// ─── Flujos ───────────────────────────────────────────────────────────────────

export class FlowStepDto {
  @ApiProperty({ example: 60, description: 'Espera en minutos desde el disparador o el paso anterior' })
  @IsInt()
  delayMinutes!: number;
  @ApiProperty({ example: 'abandoned_cart_1', description: 'Plantilla de marketing de notifications' })
  @IsString()
  @MaxLength(80)
  templateCode!: string;
  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Promoción por cupón para un código personal',
  })
  @IsOptional()
  @IsUUID()
  couponPromotionId?: string | null;
  @ApiPropertyOptional({ nullable: true, minimum: 1, maximum: 90 })
  @IsOptional()
  @IsInt()
  couponValidDays?: number | null;
}

export class FlowDefinitionDto {
  @ApiProperty({ example: 'Carrito abandonado' }) @IsString() @MaxLength(FLOW_LIMITS.name.max) name!: string;
  @ApiPropertyOptional({
    minimum: 0,
    maximum: 100,
    description: 'Mayor = se envía primero con el tope semanal',
  })
  @IsOptional()
  @IsInt()
  priority?: number;
  @ApiPropertyOptional({ enum: MARKETING_TOPICS }) @IsOptional() @IsIn(MARKETING_TOPICS) topic?: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true }) @IsOptional() @IsUUID() segmentId?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Solo win_back: días sin comprar (30–730)' })
  @IsOptional()
  @IsInt()
  inactivityDays?: number | null;
  @ApiProperty({ type: [FlowStepDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FLOW_LIMITS.steps)
  @ValidateNested({ each: true })
  @Type(() => FlowStepDto)
  steps!: FlowStepDto[];
}

export class CreateFlowDto extends FlowDefinitionDto {
  @ApiProperty({ example: 'carrito_abandonado' }) @IsString() @MaxLength(60) code!: string;
  @ApiProperty({ enum: FLOW_TRIGGERS }) @IsIn(FLOW_TRIGGERS) trigger!: (typeof FLOW_TRIGGERS)[number];
}

export class UpdateFlowDto extends FlowDefinitionDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty() @IsBoolean() isActive!: boolean;
}

export class SendStatsDto {
  @ApiProperty() sent!: number;
  @ApiProperty() delivered!: number;
  @ApiProperty() opened!: number;
  @ApiProperty() clicked!: number;
  @ApiProperty() bounced!: number;
  @ApiProperty() complained!: number;
  @ApiProperty() suppressed!: number;
  @ApiProperty() failed!: number;
  @ApiProperty({ description: 'Pedidos pagados hasta 5 días después de un envío' }) attributedOrders!: number;
  @ApiProperty() attributedRevenueCents!: number;

  static from(stats: SendStats): SendStatsDto {
    return { ...stats };
  }
}

export class FlowStepViewDto {
  @ApiProperty() position!: number;
  @ApiProperty() delayMinutes!: number;
  @ApiProperty() templateCode!: string;
  @ApiProperty({ nullable: true, type: String }) couponPromotionId!: string | null;
  @ApiProperty({ nullable: true, type: Number }) couponValidDays!: number | null;
}

export class EnrollmentCountsDto {
  @ApiProperty() active!: number;
  @ApiProperty() completed!: number;
  @ApiProperty() exited!: number;
}

export class FlowSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: FLOW_TRIGGERS }) trigger!: string;
  @ApiProperty() priority!: number;
  @ApiProperty({ enum: MARKETING_TOPICS }) topic!: string;
  @ApiProperty({ nullable: true, type: String }) segmentId!: string | null;
  @ApiProperty({ nullable: true, type: Number }) inactivityDays!: number | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) activatedAt!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty({ type: [FlowStepViewDto] }) steps!: FlowStepViewDto[];
  @ApiProperty({ type: EnrollmentCountsDto }) enrollments!: EnrollmentCountsDto;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;

  static from(flow: FlowSummary): FlowSummaryDto {
    return {
      id: flow.id,
      code: flow.code,
      name: flow.name,
      trigger: flow.trigger,
      priority: flow.priority,
      topic: flow.topic,
      segmentId: flow.segmentId,
      inactivityDays: flow.inactivityDays,
      isActive: flow.isActive,
      activatedAt: iso(flow.activatedAt),
      version: flow.version,
      steps: flow.steps.map((s) => ({ ...s })),
      enrollments: { ...flow.enrollments },
      updatedAt: flow.updatedAt.toISOString(),
    };
  }
}

export class FlowDetailDto extends FlowSummaryDto {
  @ApiProperty({ description: 'Salidas por motivo', example: { purchased: 12, no_consent: 2 } })
  exitReasons!: Record<string, number>;
  @ApiProperty({ type: SendStatsDto }) stats!: SendStatsDto;

  static override from(flow: FlowDetail): FlowDetailDto {
    return {
      ...FlowSummaryDto.from(flow),
      exitReasons: { ...flow.exitReasons },
      stats: SendStatsDto.from(flow.stats),
    };
  }
}

// ─── Campañas ─────────────────────────────────────────────────────────────────

export class CampaignContentDto {
  @ApiProperty({ example: 'Novedades de verano, {{firstName}}' })
  @IsString()
  @MaxLength(250)
  subject!: string;
  @ApiProperty({ description: 'HTML con `{{unsubscribeUrl}}` obligatorio' }) @IsString() bodyHtml!: string;
  @ApiProperty({ description: 'Texto con `{{unsubscribeUrl}}` obligatorio' }) @IsString() bodyText!: string;
}

export class CampaignDefinitionDto {
  @ApiProperty({ example: 'Lanzamiento de verano' }) @IsString() @MaxLength(160) name!: string;
  @ApiPropertyOptional({ enum: MARKETING_TOPICS }) @IsOptional() @IsIn(MARKETING_TOPICS) topic?: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'null = todos los suscritos' })
  @IsOptional()
  @IsUUID()
  segmentId?: string | null;
  @ApiProperty({ type: CampaignContentDto })
  @IsObject()
  @ValidateNested()
  @Type(() => CampaignContentDto)
  content!: CampaignContentDto;
}

export class CreateCampaignDto extends CampaignDefinitionDto {
  @ApiProperty({ example: 'verano_2027' }) @IsString() @MaxLength(60) code!: string;
}

export class UpdateCampaignDto extends CampaignDefinitionDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
}

export class VersionDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
}

export class ScheduleCampaignDto extends VersionDto {
  @ApiPropertyOptional({ format: 'date-time', nullable: true, description: 'Sin fecha = ahora' })
  @IsOptional()
  @IsISO8601({ strict: true })
  scheduledAt?: string | null;
}

export class ListCampaignsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: CAMPAIGN_STATUSES }) @IsOptional() @IsIn(CAMPAIGN_STATUSES) status?: string;
  @ApiPropertyOptional({ description: 'Código o nombre' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class AudienceQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() segmentId?: string;
  @ApiPropertyOptional({ enum: MARKETING_TOPICS, default: 'offers' })
  @IsOptional()
  @IsIn(MARKETING_TOPICS)
  topic?: string;
}

export class AudienceDto {
  @ApiProperty({ description: 'Clientes que la recibirían hoy (antes del tope semanal)' })
  recipients!: number;
}

export class CampaignSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: MARKETING_TOPICS }) topic!: string;
  @ApiProperty({ nullable: true, type: String }) segmentId!: string | null;
  @ApiProperty({ nullable: true, type: String }) segmentName!: string | null;
  @ApiProperty({ enum: CAMPAIGN_STATUSES }) status!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) scheduledAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) startedAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) sentAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) cancelledAt!: string | null;
  @ApiProperty() recipientsCount!: number;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;

  static from(c: CampaignSummary): CampaignSummaryDto {
    return {
      id: c.id,
      code: c.code,
      name: c.name,
      topic: c.topic,
      segmentId: c.segmentId,
      segmentName: c.segmentName,
      status: c.status,
      scheduledAt: iso(c.scheduledAt),
      startedAt: iso(c.startedAt),
      sentAt: iso(c.sentAt),
      cancelledAt: iso(c.cancelledAt),
      recipientsCount: c.recipientsCount,
      version: c.version,
      updatedAt: c.updatedAt.toISOString(),
    };
  }
}

export class CampaignListDto extends PageMetaDto {
  @ApiProperty({ type: [CampaignSummaryDto] }) items!: CampaignSummaryDto[];
}

export class RecipientCountsDto {
  @ApiProperty() pending!: number;
  @ApiProperty() sent!: number;
  @ApiProperty() skipped!: number;
}

export class CampaignDetailDto extends CampaignSummaryDto {
  @ApiProperty({ type: CampaignContentDto }) content!: CampaignContentDto;
  @ApiProperty({ example: 'campaign_verano_2027' }) templateCode!: string;
  @ApiProperty({ type: RecipientCountsDto }) recipients!: RecipientCountsDto;
  @ApiProperty({ example: { frequency_cap: 8, no_consent: 1 } }) skipReasons!: Record<string, number>;
  @ApiProperty({ type: SendStatsDto }) stats!: SendStatsDto;

  static override from(c: CampaignDetail): CampaignDetailDto {
    return {
      ...CampaignSummaryDto.from(c),
      content: { ...c.content },
      templateCode: c.templateCode,
      recipients: { ...c.recipients },
      skipReasons: { ...c.skipReasons },
      stats: SendStatsDto.from(c.stats),
    };
  }
}

// ─── Preferencias y baja ──────────────────────────────────────────────────────

export class PreferencesDto {
  @ApiProperty({
    description: 'Consentimiento de marketing por correo (se cambia en /customers/me/consents)',
  })
  marketingConsent!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) consentUpdatedAt!: string | null;
  @ApiProperty({ example: { offers: true, news: true, recommendations: false, surveys: true } })
  topics!: Record<string, boolean>;

  static from(view: PreferencesView): PreferencesDto {
    return {
      marketingConsent: view.marketingConsent,
      consentUpdatedAt: iso(view.consentUpdatedAt),
      topics: { ...view.topics },
    };
  }
}

export class UpdatePreferencesDto {
  @ApiProperty({
    description: `Temas a cambiar (${PREFERENCE_TOPICS.join(', ')})`,
    example: { recommendations: false },
  })
  @IsObject()
  topics!: Record<string, boolean>;
}

export class UnsubscribeQueryDto {
  @ApiProperty() @IsString() @MaxLength(200) token!: string;
}

export class UnsubscribeDto {
  @ApiProperty({ example: 'a***@correo.pe' }) email!: string;
  @ApiProperty() subscribed!: boolean;

  static from(view: UnsubscribeView): UnsubscribeDto {
    return { ...view };
  }
}

// ─── Avisos ───────────────────────────────────────────────────────────────────

export const ALERT_KINDS = ['back_in_stock', 'price_drop'] as const;
const ROUTE_KIND = { 'back-in-stock': 'back_in_stock', 'price-drop': 'price_drop' } as const;
export type AlertRouteKind = keyof typeof ROUTE_KIND;
export const alertKindOf = (route: AlertRouteKind) => ROUTE_KIND[route];

export class AlertRouteParamsDto {
  @ApiProperty({ enum: Object.keys(ROUTE_KIND) })
  @IsIn(Object.keys(ROUTE_KIND))
  kind!: AlertRouteKind;
}

export class AlertParamsDto extends AlertRouteParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() alertId!: string;
}

export class SubscribeAlertDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() variantId!: string;
  @ApiPropertyOptional({ description: 'Sin sesión, a dónde avisar' })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;
  @ApiPropertyOptional({ description: 'Solo price-drop: avisar al llegar a este precio (céntimos con IGV)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000_000)
  thresholdCents?: number;
}

export class SubscribeResultDto {
  @ApiProperty({ enum: ['created', 'exists'] }) status!: string;
}

export class AlertDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ALERT_KINDS }) kind!: string;
  @ApiProperty({ format: 'uuid' }) variantId!: string;
  @ApiProperty() productTitle!: string;
  @ApiProperty() details!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ nullable: true, type: Number }) priceAtSubscriptionCents!: number | null;
  @ApiProperty({ nullable: true, type: Number }) thresholdCents!: number | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) notifiedAt!: string | null;

  static from(alert: AlertSubscription): AlertDto {
    return { ...alert, createdAt: alert.createdAt.toISOString(), notifiedAt: iso(alert.notifiedAt) };
  }
}

// ─── Cron ─────────────────────────────────────────────────────────────────────

export class MarketingRunDto implements MarketingRun {
  @ApiProperty() marketingEnabled!: boolean;
  @ApiProperty() enrolled!: number;
  @ApiProperty() stepsSent!: number;
  @ApiProperty() exited!: number;
  @ApiProperty() postponed!: number;
  @ApiProperty() completed!: number;
  @ApiProperty() campaignsStarted!: number;
  @ApiProperty() campaignMessages!: number;
  @ApiProperty() campaignSkipped!: number;
  @ApiProperty() campaignsFinished!: number;
  @ApiProperty() alertsSent!: number;
  @ApiProperty() failed!: number;
}
