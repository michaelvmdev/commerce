import { DomainError, err, ok, type Result } from '@commerce/kernel';

import { UNSUBSCRIBE_VARIABLE } from '../../notifications/domain/notification-template';
import { type TemplateContent, validateContent } from '../../notifications/domain/template';
import { isMarketingTopic, type MarketingTopic } from './audience';

/**
 * Campaña de marketing (doc 09 §4, «Campañas»): un correo a los suscritos de un segmento (o a
 * todos) programado para una fecha. El contenido es una plantilla propia `campaign_<código>` en
 * `notifications` (versionada: el registro guarda qué versión salió); siempre con el enlace de
 * baja. Ciclo: `draft` → `scheduled` → `sending` → `sent`, o `cancelled` antes de terminar.
 */

export const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'sending', 'sent', 'cancelled'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_CODE_PATTERN = /^[a-z0-9_]{3,60}$/;

export interface CampaignDefinition {
  readonly name: string;
  readonly topic: MarketingTopic;
  /** `null` = todos los clientes suscritos al tema. */
  readonly segmentId: string | null;
  readonly content: TemplateContent;
}

export interface RawCampaignDefinition {
  readonly name: string;
  readonly topic?: string;
  readonly segmentId?: string | null;
  readonly content: TemplateContent;
}

export interface CampaignProps extends CampaignDefinition {
  readonly id: string;
  readonly code: string;
  readonly status: CampaignStatus;
  readonly scheduledAt: Date | null;
  readonly startedAt: Date | null;
  readonly sentAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly version: number;
}

const notEditable = () =>
  DomainError.conflict('marketing.campaign_not_editable', 'Solo se edita una campaña en borrador');

export function templateCodeOf(campaignCode: string): string {
  return `campaign_${campaignCode}`;
}

function parseDefinition(raw: RawCampaignDefinition): Result<CampaignDefinition, DomainError> {
  const name = (raw.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 3 || name.length > 160) {
    return err(
      DomainError.validation('marketing.invalid_campaign', 'El nombre va de 3 a 160 caracteres', {
        field: 'name',
      }),
    );
  }
  const topic = raw.topic ?? 'offers';
  if (!isMarketingTopic(topic)) {
    return err(DomainError.validation('marketing.invalid_campaign', 'Tema desconocido', { field: 'topic' }));
  }
  // La sintaxis, los tamaños y el enlace de baja los valida el mismo motor de plantillas.
  const parsed = validateContent(raw.content, [UNSUBSCRIBE_VARIABLE]);
  if (!parsed.ok) return parsed;
  return ok({
    name,
    topic,
    segmentId: raw.segmentId?.toLowerCase() ?? null,
    content: {
      subject: raw.content.subject.trim(),
      bodyHtml: raw.content.bodyHtml,
      bodyText: raw.content.bodyText,
    },
  });
}

export class MarketingCampaign {
  private changedContent = false;

  private constructor(private props: CampaignProps) {}

  static create(
    id: string,
    rawCode: string,
    raw: RawCampaignDefinition,
  ): Result<MarketingCampaign, DomainError> {
    const code = rawCode.trim().toLowerCase();
    if (!CAMPAIGN_CODE_PATTERN.test(code)) {
      return err(
        DomainError.validation(
          'marketing.invalid_code',
          'El código va de 3 a 60 caracteres: minúsculas, dígitos y _',
        ),
      );
    }
    const definition = parseDefinition(raw);
    if (!definition.ok) return definition;
    const campaign = new MarketingCampaign({
      id,
      code,
      ...definition.value,
      status: 'draft',
      scheduledAt: null,
      startedAt: null,
      sentAt: null,
      cancelledAt: null,
      version: 0,
    });
    campaign.changedContent = true;
    return ok(campaign);
  }

  static restore(props: CampaignProps): MarketingCampaign {
    return new MarketingCampaign(props);
  }

  get id(): string {
    return this.props.id;
  }

  get code(): string {
    return this.props.code;
  }

  get status(): CampaignStatus {
    return this.props.status;
  }

  get version(): number {
    return this.props.version;
  }

  get snapshot(): CampaignProps {
    return this.props;
  }

  /** El contenido cambió en esta operación: el repositorio guarda una versión nueva de la plantilla. */
  get contentChanged(): boolean {
    return this.changedContent;
  }

  update(raw: RawCampaignDefinition): Result<{ changed: boolean }, DomainError> {
    if (this.props.status !== 'draft') return err(notEditable());
    const definition = parseDefinition(raw);
    if (!definition.ok) return definition;
    const next = definition.value;
    const contentChanged = JSON.stringify(next.content) !== JSON.stringify(this.props.content);
    const changed =
      contentChanged ||
      next.name !== this.props.name ||
      next.topic !== this.props.topic ||
      next.segmentId !== this.props.segmentId;
    if (!changed) return ok({ changed: false });
    this.props = { ...this.props, ...next, version: this.props.version + 1 };
    this.changedContent = this.changedContent || contentChanged;
    return ok({ changed: true });
  }

  /** Programa el envío (ahora o a futuro; no en el pasado). */
  schedule(at: Date, now: Date): Result<void, DomainError> {
    if (this.props.status !== 'draft') {
      return err(
        DomainError.conflict('marketing.campaign_not_draft', 'Solo se programa una campaña en borrador'),
      );
    }
    if (at.getTime() < now.getTime() - 60_000) {
      return err(
        DomainError.validation(
          'marketing.invalid_schedule',
          'La fecha de envío no puede estar en el pasado',
          {
            field: 'scheduledAt',
          },
        ),
      );
    }
    const scheduledAt = at.getTime() < now.getTime() ? now : at;
    this.props = { ...this.props, status: 'scheduled', scheduledAt, version: this.props.version + 1 };
    return ok(undefined);
  }

  /** Vuelve a borrador una programada que aún no empezó (para editarla). */
  unschedule(): Result<void, DomainError> {
    if (this.props.status !== 'scheduled') {
      return err(DomainError.conflict('marketing.campaign_not_scheduled', 'La campaña no está programada'));
    }
    this.props = { ...this.props, status: 'draft', scheduledAt: null, version: this.props.version + 1 };
    return ok(undefined);
  }

  /** Cancela: lo ya enviado queda; los destinatarios pendientes no reciben nada. */
  cancel(now: Date): Result<void, DomainError> {
    if (this.props.status === 'sent' || this.props.status === 'cancelled') {
      return err(DomainError.conflict('marketing.campaign_closed', 'La campaña ya terminó o se canceló'));
    }
    this.props = { ...this.props, status: 'cancelled', cancelledAt: now, version: this.props.version + 1 };
    return ok(undefined);
  }
}
