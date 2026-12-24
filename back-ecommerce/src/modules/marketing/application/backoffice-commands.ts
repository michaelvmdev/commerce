import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import {
  type Clock,
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { isMarketingTopic, type MarketingTopic, validateWeeklyCap } from '../domain/audience';
import { type CampaignStatus, MarketingCampaign, type RawCampaignDefinition } from '../domain/campaign';
import { type FlowTrigger, MarketingFlow, type RawFlowDefinition } from '../domain/flow';
import {
  CAMPAIGN_REPOSITORY,
  type CampaignDetail,
  type CampaignRepository,
  type CampaignSummary,
  FLOW_REPOSITORY,
  type FlowDetail,
  type FlowRepository,
  type FlowSummary,
  MARKETING_QUERIES,
  MARKETING_REFERENCES,
  MARKETING_SETTINGS,
  type MarketingQueries,
  type MarketingReferences,
  type MarketingSettings,
  type MarketingSettingsStore,
} from './ports';

const versionMismatch = <T>(code: string, currentVersion: number): Result<T, DomainError> =>
  err(DomainError.conflict(code, 'Cambió mientras lo revisabas; recarga', { currentVersion }));
const flowNotFound = <T>(): Result<T, DomainError> =>
  err(DomainError.notFound('marketing.flow_not_found', 'El flujo no existe'));
const campaignNotFound = <T>(): Result<T, DomainError> =>
  err(DomainError.notFound('marketing.campaign_not_found', 'La campaña no existe'));

// ─── Ajustes ──────────────────────────────────────────────────────────────────

export class GetMarketingSettingsQuery {}

@QueryHandler(GetMarketingSettingsQuery)
export class GetMarketingSettingsHandler implements IQueryHandler<
  GetMarketingSettingsQuery,
  MarketingSettings
> {
  constructor(@Inject(MARKETING_SETTINGS) private readonly settings: MarketingSettingsStore) {}

  execute(): Promise<MarketingSettings> {
    return this.settings.get();
  }
}

export class UpdateMarketingSettingsCommand {
  constructor(
    readonly weeklyCap: number,
    readonly version: number,
    readonly staffId: string,
  ) {}
}

@CommandHandler(UpdateMarketingSettingsCommand)
export class UpdateMarketingSettingsHandler implements ICommandHandler<
  UpdateMarketingSettingsCommand,
  Result<MarketingSettings, DomainError>
> {
  constructor(@Inject(MARKETING_SETTINGS) private readonly settings: MarketingSettingsStore) {}

  async execute(command: UpdateMarketingSettingsCommand): Promise<Result<MarketingSettings, DomainError>> {
    const cap = validateWeeklyCap(command.weeklyCap);
    if (!cap.ok) return cap;
    if (!(await this.settings.save(cap.value, command.version, command.staffId))) {
      const current = await this.settings.get();
      return versionMismatch('marketing.version_mismatch', current.version);
    }
    return ok(await this.settings.get());
  }
}

// ─── Flujos ───────────────────────────────────────────────────────────────────

/** Plantillas de marketing que existen, promociones por cupón y segmento que exista. */
async function checkFlowReferences(
  references: MarketingReferences,
  flow: MarketingFlow,
): Promise<Result<void, DomainError>> {
  const { steps, segmentId } = flow.snapshot;
  const codes = [...new Set(steps.map((s) => s.templateCode))];
  const categories = await references.templateCategories(codes);
  const missing = codes.filter((code) => !categories.has(code));
  if (missing.length > 0) {
    return err(
      DomainError.validation('marketing.template_not_found', 'Hay plantillas que no existen', {
        templateCodes: missing,
      }),
    );
  }
  const transactional = codes.filter((code) => categories.get(code) !== 'marketing');
  if (transactional.length > 0) {
    return err(
      DomainError.validation(
        'marketing.template_not_marketing',
        'Un flujo solo envía plantillas de marketing (las transaccionales no son publicidad)',
        { templateCodes: transactional },
      ),
    );
  }
  for (const step of steps) {
    if (step.couponPromotionId === null) continue;
    const check = await references.checkPromotion(step.couponPromotionId);
    if (check !== 'ok') {
      return err(
        DomainError.validation(
          'marketing.promotion_not_usable',
          'La promoción del cupón debe existir, ser por cupón y no ser del sistema',
          { position: step.position, promotionId: step.couponPromotionId, reason: check },
        ),
      );
    }
  }
  if (segmentId !== null && !(await references.segmentExists(segmentId))) {
    return err(DomainError.validation('marketing.segment_not_found', 'El segmento no existe', { segmentId }));
  }
  return ok(undefined);
}

export class CreateFlowCommand {
  constructor(
    readonly code: string,
    readonly trigger: FlowTrigger,
    readonly definition: RawFlowDefinition,
  ) {}
}

@CommandHandler(CreateFlowCommand)
export class CreateFlowHandler implements ICommandHandler<
  CreateFlowCommand,
  Result<FlowDetail, DomainError>
> {
  constructor(
    @Inject(FLOW_REPOSITORY) private readonly flows: FlowRepository,
    @Inject(MARKETING_REFERENCES) private readonly references: MarketingReferences,
    @Inject(MARKETING_QUERIES) private readonly queries: MarketingQueries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: CreateFlowCommand): Promise<Result<FlowDetail, DomainError>> {
    const flow = MarketingFlow.create(this.ids.next(), command.code, command.trigger, command.definition);
    if (!flow.ok) return flow;
    const references = await checkFlowReferences(this.references, flow.value);
    if (!references.ok) return references;
    if (!(await this.flows.create(flow.value))) {
      return err(DomainError.conflict('marketing.code_taken', 'Ya existe un flujo con ese código'));
    }
    const detail = await this.queries.flowDetail(flow.value.id);
    return detail === null ? flowNotFound() : ok(detail);
  }
}

export class UpdateFlowCommand {
  constructor(
    readonly flowId: string,
    readonly version: number,
    readonly definition: RawFlowDefinition,
    readonly isActive: boolean,
  ) {}
}

@CommandHandler(UpdateFlowCommand)
export class UpdateFlowHandler implements ICommandHandler<
  UpdateFlowCommand,
  Result<FlowDetail, DomainError>
> {
  constructor(
    @Inject(FLOW_REPOSITORY) private readonly flows: FlowRepository,
    @Inject(MARKETING_REFERENCES) private readonly references: MarketingReferences,
    @Inject(MARKETING_QUERIES) private readonly queries: MarketingQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: UpdateFlowCommand): Promise<Result<FlowDetail, DomainError>> {
    const flow = await this.flows.findById(command.flowId);
    if (flow === null) return flowNotFound();
    if (flow.version !== command.version)
      return versionMismatch('marketing.flow_version_mismatch', flow.version);
    const expected = flow.version;
    const updated = flow.update(command.definition, command.isActive, this.clock.now());
    if (!updated.ok) return updated;
    if (updated.value.changed) {
      const references = await checkFlowReferences(this.references, flow);
      if (!references.ok) return references;
      try {
        await this.flows.save(flow, expected);
      } catch (error) {
        if (error instanceof ConcurrencyConflictError) {
          const current = await this.flows.findById(command.flowId);
          return versionMismatch('marketing.flow_version_mismatch', current?.version ?? expected + 1);
        }
        throw error;
      }
    }
    const detail = await this.queries.flowDetail(flow.id);
    return detail === null ? flowNotFound() : ok(detail);
  }
}

export class ListFlowsQuery {}

@QueryHandler(ListFlowsQuery)
export class ListFlowsHandler implements IQueryHandler<ListFlowsQuery, FlowSummary[]> {
  constructor(@Inject(MARKETING_QUERIES) private readonly queries: MarketingQueries) {}

  execute(): Promise<FlowSummary[]> {
    return this.queries.listFlows();
  }
}

export class GetFlowQuery {
  constructor(readonly flowId: string) {}
}

@QueryHandler(GetFlowQuery)
export class GetFlowHandler implements IQueryHandler<GetFlowQuery, Result<FlowDetail, DomainError>> {
  constructor(@Inject(MARKETING_QUERIES) private readonly queries: MarketingQueries) {}

  async execute(query: GetFlowQuery): Promise<Result<FlowDetail, DomainError>> {
    const detail = await this.queries.flowDetail(query.flowId);
    return detail === null ? flowNotFound() : ok(detail);
  }
}

// ─── Campañas ─────────────────────────────────────────────────────────────────

async function checkSegment(
  references: MarketingReferences,
  segmentId: string | null,
): Promise<Result<void, DomainError>> {
  if (segmentId === null || (await references.segmentExists(segmentId))) return ok(undefined);
  return err(DomainError.validation('marketing.segment_not_found', 'El segmento no existe', { segmentId }));
}

export class CreateCampaignCommand {
  constructor(
    readonly code: string,
    readonly definition: RawCampaignDefinition,
    readonly staffId: string,
  ) {}
}

@CommandHandler(CreateCampaignCommand)
export class CreateCampaignHandler implements ICommandHandler<
  CreateCampaignCommand,
  Result<CampaignDetail, DomainError>
> {
  constructor(
    @Inject(CAMPAIGN_REPOSITORY) private readonly campaigns: CampaignRepository,
    @Inject(MARKETING_REFERENCES) private readonly references: MarketingReferences,
    @Inject(MARKETING_QUERIES) private readonly queries: MarketingQueries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(command: CreateCampaignCommand): Promise<Result<CampaignDetail, DomainError>> {
    const campaign = MarketingCampaign.create(this.ids.next(), command.code, command.definition);
    if (!campaign.ok) return campaign;
    const segment = await checkSegment(this.references, campaign.value.snapshot.segmentId);
    if (!segment.ok) return segment;
    if (!(await this.campaigns.create(campaign.value, command.staffId))) {
      return err(DomainError.conflict('marketing.code_taken', 'Ya existe una campaña con ese código'));
    }
    const detail = await this.queries.campaignDetail(campaign.value.id);
    return detail === null ? campaignNotFound() : ok(detail);
  }
}

export type CampaignChange =
  | { readonly kind: 'update'; readonly definition: RawCampaignDefinition }
  | { readonly kind: 'schedule'; readonly at: Date | null }
  | { readonly kind: 'unschedule' }
  | { readonly kind: 'cancel' };

export class ChangeCampaignCommand {
  constructor(
    readonly campaignId: string,
    readonly version: number,
    readonly change: CampaignChange,
    readonly staffId: string,
  ) {}
}

@CommandHandler(ChangeCampaignCommand)
export class ChangeCampaignHandler implements ICommandHandler<
  ChangeCampaignCommand,
  Result<CampaignDetail, DomainError>
> {
  constructor(
    @Inject(CAMPAIGN_REPOSITORY) private readonly campaigns: CampaignRepository,
    @Inject(MARKETING_REFERENCES) private readonly references: MarketingReferences,
    @Inject(MARKETING_QUERIES) private readonly queries: MarketingQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: ChangeCampaignCommand): Promise<Result<CampaignDetail, DomainError>> {
    const campaign = await this.campaigns.findById(command.campaignId);
    if (campaign === null) return campaignNotFound();
    if (campaign.version !== command.version) {
      return versionMismatch('marketing.campaign_version_mismatch', campaign.version);
    }
    const expected = campaign.version;
    const now = this.clock.now();
    const change = command.change;
    let result: Result<unknown, DomainError>;
    switch (change.kind) {
      case 'update': {
        result = campaign.update(change.definition);
        if (result.ok) {
          const segment = await checkSegment(this.references, campaign.snapshot.segmentId);
          if (!segment.ok) return segment;
        }
        break;
      }
      case 'schedule':
        result = campaign.schedule(change.at ?? now, now);
        break;
      case 'unschedule':
        result = campaign.unschedule();
        break;
      case 'cancel':
        result = campaign.cancel(now);
        break;
    }
    if (!result.ok) return result;
    if (campaign.version !== expected) {
      try {
        await this.campaigns.save(campaign, expected, command.staffId);
      } catch (error) {
        if (error instanceof ConcurrencyConflictError) {
          const current = await this.campaigns.findById(command.campaignId);
          return versionMismatch('marketing.campaign_version_mismatch', current?.version ?? expected + 1);
        }
        throw error;
      }
    }
    const detail = await this.queries.campaignDetail(campaign.id);
    return detail === null ? campaignNotFound() : ok(detail);
  }
}

export class ListCampaignsQuery {
  constructor(
    readonly filter: {
      readonly status: CampaignStatus | null;
      readonly q: string | null;
      readonly page: number;
      readonly pageSize: number;
    },
  ) {}
}

@QueryHandler(ListCampaignsQuery)
export class ListCampaignsHandler implements IQueryHandler<
  ListCampaignsQuery,
  { items: CampaignSummary[]; total: number }
> {
  constructor(@Inject(MARKETING_QUERIES) private readonly queries: MarketingQueries) {}

  execute(query: ListCampaignsQuery): Promise<{ items: CampaignSummary[]; total: number }> {
    return this.queries.listCampaigns(query.filter);
  }
}

export class GetCampaignQuery {
  constructor(readonly campaignId: string) {}
}

@QueryHandler(GetCampaignQuery)
export class GetCampaignHandler implements IQueryHandler<
  GetCampaignQuery,
  Result<CampaignDetail, DomainError>
> {
  constructor(@Inject(MARKETING_QUERIES) private readonly queries: MarketingQueries) {}

  async execute(query: GetCampaignQuery): Promise<Result<CampaignDetail, DomainError>> {
    const detail = await this.queries.campaignDetail(query.campaignId);
    return detail === null ? campaignNotFound() : ok(detail);
  }
}

export class PreviewAudienceQuery {
  constructor(
    readonly segmentId: string | null,
    readonly topic: string,
  ) {}
}

@QueryHandler(PreviewAudienceQuery)
export class PreviewAudienceHandler implements IQueryHandler<
  PreviewAudienceQuery,
  Result<{ recipients: number }, DomainError>
> {
  constructor(
    @Inject(MARKETING_QUERIES) private readonly queries: MarketingQueries,
    @Inject(MARKETING_REFERENCES) private readonly references: MarketingReferences,
  ) {}

  async execute(query: PreviewAudienceQuery): Promise<Result<{ recipients: number }, DomainError>> {
    if (!isMarketingTopic(query.topic)) {
      return err(
        DomainError.validation('marketing.invalid_campaign', 'Tema desconocido', { field: 'topic' }),
      );
    }
    const segment = await checkSegment(this.references, query.segmentId);
    if (!segment.ok) return segment;
    return ok({
      recipients: await this.queries.audienceSize(query.segmentId, query.topic as MarketingTopic),
    });
  }
}
