import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiExcludeController,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';
import { type Request } from 'express';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';
import {
  clientContext,
  CurrentCustomer,
  CustomerAuth,
  MaybeCustomer,
  OptionalCustomerAuth,
} from '../../../customers/infrastructure/http/customer-auth';
import { type VerifiedCustomer } from '../../../customers/infrastructure/security/customer-security';
import {
  type CampaignChange,
  ChangeCampaignCommand,
  CreateCampaignCommand,
  CreateFlowCommand,
  GetCampaignQuery,
  GetFlowQuery,
  GetMarketingSettingsQuery,
  ListCampaignsQuery,
  ListFlowsQuery,
  PreviewAudienceQuery,
  UpdateFlowCommand,
  UpdateMarketingSettingsCommand,
} from '../../application/backoffice-commands';
import { type MarketingRun, RunMarketingCommand } from '../../application/marketing-runner';
import {
  type AlertSubscription,
  type CampaignDetail,
  type CampaignSummary,
  type FlowDetail,
  type FlowSummary,
  type MarketingSettings,
  type PreferencesView,
} from '../../application/ports';
import {
  GetPreferencesQuery,
  GetUnsubscribeQuery,
  ListMyAlertsQuery,
  RemoveMyAlertCommand,
  SubscribeAlertCommand,
  UnsubscribeCommand,
  type UnsubscribeView,
  UpdatePreferencesCommand,
} from '../../application/store-commands';
import { type CampaignStatus } from '../../domain/campaign';
import { type RawFlowDefinition } from '../../domain/flow';
import {
  AlertDto,
  alertKindOf,
  AlertParamsDto,
  AlertRouteParamsDto,
  AudienceDto,
  AudienceQueryDto,
  CampaignDetailDto,
  CampaignListDto,
  CampaignSummaryDto,
  CreateCampaignDto,
  CreateFlowDto,
  type FlowDefinitionDto,
  FlowDetailDto,
  FlowSummaryDto,
  ListCampaignsQueryDto,
  MarketingRunDto,
  MarketingSettingsDto,
  PreferencesDto,
  ScheduleCampaignDto,
  SubscribeAlertDto,
  SubscribeResultDto,
  UnsubscribeDto,
  UnsubscribeQueryDto,
  UpdateCampaignDto,
  UpdateFlowDto,
  UpdateMarketingSettingsDto,
  UpdatePreferencesDto,
  VersionDto,
} from './marketing-dtos';

const WRITE = 'ecommerce:marketing.write';

function definitionOf(dto: FlowDefinitionDto): RawFlowDefinition {
  return {
    name: dto.name,
    priority: dto.priority,
    topic: dto.topic,
    segmentId: dto.segmentId ?? null,
    inactivityDays: dto.inactivityDays ?? null,
    steps: dto.steps.map((step) => ({
      delayMinutes: step.delayMinutes,
      templateCode: step.templateCode,
      couponPromotionId: step.couponPromotionId ?? null,
      couponValidDays: step.couponValidDays ?? null,
    })),
  };
}

/**
 * Backoffice de marketing (doc 09 §4): tope de frecuencia, flujos automatizados (bienvenida,
 * carrito abandonado, recuperación, poscompra) y campañas por segmento, con sus métricas.
 */
@ApiTags('backoffice-marketing')
@StaffAuth()
@Controller('backoffice/marketing')
export class BackofficeMarketingController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get('settings')
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Reglas de presión (tope semanal de correos de marketing por cliente)' })
  @ApiOkResponse({ type: MarketingSettingsDto })
  async settings(): Promise<MarketingSettingsDto> {
    return MarketingSettingsDto.from(
      await this.queries.execute<GetMarketingSettingsQuery, MarketingSettings>(
        new GetMarketingSettingsQuery(),
      ),
    );
  }

  @Put('settings')
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Cambia el tope semanal' })
  @ApiOkResponse({ type: MarketingSettingsDto })
  @ApiConflictResponse({ description: '`marketing.version_mismatch`' })
  @ApiUnprocessableEntityResponse({ description: '`marketing.invalid_settings`' })
  async updateSettings(
    @Body() body: UpdateMarketingSettingsDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<MarketingSettingsDto> {
    const result = await this.commands.execute<
      UpdateMarketingSettingsCommand,
      Result<MarketingSettings, DomainError>
    >(new UpdateMarketingSettingsCommand(body.weeklyCap, body.version, staff.userId));
    return MarketingSettingsDto.from(unwrapOrThrow(result));
  }

  // ─── Flujos ───────────────────────────────────────────────────────────────

  @Get('flows')
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Flujos con sus pasos e inscripciones' })
  @ApiOkResponse({ type: [FlowSummaryDto] })
  async flows(): Promise<FlowSummaryDto[]> {
    const flows = await this.queries.execute<ListFlowsQuery, FlowSummary[]>(new ListFlowsQuery());
    return flows.map((flow) => FlowSummaryDto.from(flow));
  }

  @Post('flows')
  @RequirePermissions(WRITE)
  @ApiOperation({
    summary: 'Crea un flujo (inactivo)',
    description:
      'Disparador fijo; de 1 a 5 pasos con espera, plantilla de marketing y, opcional, una promoción por cupón para un código personal.',
  })
  @ApiCreatedResponse({ type: FlowDetailDto })
  @ApiConflictResponse({ description: '`marketing.code_taken`' })
  @ApiUnprocessableEntityResponse({
    description:
      '`marketing.invalid_flow`, `invalid_code`, `template_not_found`, `template_not_marketing`, `promotion_not_usable`, `segment_not_found`',
  })
  async createFlow(@Body() body: CreateFlowDto): Promise<FlowDetailDto> {
    const result = await this.commands.execute<CreateFlowCommand, Result<FlowDetail, DomainError>>(
      new CreateFlowCommand(body.code, body.trigger, definitionOf(body)),
    );
    return FlowDetailDto.from(unwrapOrThrow(result));
  }

  @Get('flows/:flowId')
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Flujo con salidas por motivo y métricas de envío e ingresos atribuidos' })
  @ApiOkResponse({ type: FlowDetailDto })
  @ApiNotFoundResponse({ description: '`marketing.flow_not_found`' })
  async flow(@Param('flowId', ParseUUIDPipe) flowId: string): Promise<FlowDetailDto> {
    const result = await this.queries.execute<GetFlowQuery, Result<FlowDetail, DomainError>>(
      new GetFlowQuery(flowId),
    );
    return FlowDetailDto.from(unwrapOrThrow(result));
  }

  @Put('flows/:flowId')
  @RequirePermissions(WRITE)
  @ApiOperation({
    summary: 'Cambia el flujo y si está activo',
    description: 'Activar inscribe desde ahora (la bienvenida no toma suscripciones anteriores).',
  })
  @ApiOkResponse({ type: FlowDetailDto })
  @ApiConflictResponse({ description: '`marketing.flow_version_mismatch`' })
  async updateFlow(
    @Param('flowId', ParseUUIDPipe) flowId: string,
    @Body() body: UpdateFlowDto,
  ): Promise<FlowDetailDto> {
    const result = await this.commands.execute<UpdateFlowCommand, Result<FlowDetail, DomainError>>(
      new UpdateFlowCommand(flowId, body.version, definitionOf(body), body.isActive),
    );
    return FlowDetailDto.from(unwrapOrThrow(result));
  }

  // ─── Campañas ─────────────────────────────────────────────────────────────

  @Get('campaigns')
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Campañas (las más recientes primero)' })
  @ApiOkResponse({ type: CampaignListDto })
  async campaigns(@Query() query: ListCampaignsQueryDto): Promise<CampaignListDto> {
    const page = await this.queries.execute<ListCampaignsQuery, { items: CampaignSummary[]; total: number }>(
      new ListCampaignsQuery({
        status: (query.status as CampaignStatus | undefined) ?? null,
        q: query.q?.trim() || null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: page.total,
      items: page.items.map((c) => CampaignSummaryDto.from(c)),
    };
  }

  @Get('audience')
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Cuántos recibirían hoy una campaña de ese segmento y tema' })
  @ApiOkResponse({ type: AudienceDto })
  async audience(@Query() query: AudienceQueryDto): Promise<AudienceDto> {
    const result = await this.queries.execute<
      PreviewAudienceQuery,
      Result<{ recipients: number }, DomainError>
    >(new PreviewAudienceQuery(query.segmentId ?? null, query.topic ?? 'offers'));
    return unwrapOrThrow(result);
  }

  @Post('campaigns')
  @RequirePermissions(WRITE)
  @ApiOperation({
    summary: 'Crea una campaña en borrador',
    description:
      'El contenido se guarda como la plantilla `campaign_<código>` de notifications (versionada) y debe usar `{{unsubscribeUrl}}`.',
  })
  @ApiCreatedResponse({ type: CampaignDetailDto })
  @ApiConflictResponse({ description: '`marketing.code_taken`' })
  @ApiUnprocessableEntityResponse({
    description:
      '`marketing.invalid_campaign`, `invalid_code`, `segment_not_found`, `notifications.template_*`',
  })
  async createCampaign(
    @Body() body: CreateCampaignDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<CampaignDetailDto> {
    const result = await this.commands.execute<CreateCampaignCommand, Result<CampaignDetail, DomainError>>(
      new CreateCampaignCommand(
        body.code,
        { name: body.name, topic: body.topic, segmentId: body.segmentId ?? null, content: body.content },
        staff.userId,
      ),
    );
    return CampaignDetailDto.from(unwrapOrThrow(result));
  }

  @Get('campaigns/:campaignId')
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Campaña con contenido, destinatarios, omitidos por motivo y métricas' })
  @ApiOkResponse({ type: CampaignDetailDto })
  @ApiNotFoundResponse({ description: '`marketing.campaign_not_found`' })
  async campaign(@Param('campaignId', ParseUUIDPipe) campaignId: string): Promise<CampaignDetailDto> {
    const result = await this.queries.execute<GetCampaignQuery, Result<CampaignDetail, DomainError>>(
      new GetCampaignQuery(campaignId),
    );
    return CampaignDetailDto.from(unwrapOrThrow(result));
  }

  @Put('campaigns/:campaignId')
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Edita una campaña en borrador (un contenido nuevo es una versión nueva)' })
  @ApiOkResponse({ type: CampaignDetailDto })
  @ApiConflictResponse({ description: '`marketing.campaign_version_mismatch`, `campaign_not_editable`' })
  async updateCampaign(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @Body() body: UpdateCampaignDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<CampaignDetailDto> {
    return this.change(
      campaignId,
      body.version,
      {
        kind: 'update',
        definition: {
          name: body.name,
          topic: body.topic,
          segmentId: body.segmentId ?? null,
          content: body.content,
        },
      },
      staff,
    );
  }

  @Post('campaigns/:campaignId/schedule')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOperation({
    summary: 'Programa el envío (sin fecha = ahora)',
    description:
      'A la hora, el Cron fija los destinatarios (consentimiento, tema, segmento, sin supresión) y envía por lotes de 500 respetando el tope semanal.',
  })
  @ApiOkResponse({ type: CampaignDetailDto })
  @ApiConflictResponse({ description: '`marketing.campaign_not_draft`' })
  @ApiUnprocessableEntityResponse({ description: '`marketing.invalid_schedule`' })
  async schedule(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @Body() body: ScheduleCampaignDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<CampaignDetailDto> {
    const at = body.scheduledAt ? new Date(body.scheduledAt) : null;
    return this.change(campaignId, body.version, { kind: 'schedule', at }, staff);
  }

  @Post('campaigns/:campaignId/unschedule')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Vuelve a borrador una campaña programada que no empezó' })
  @ApiOkResponse({ type: CampaignDetailDto })
  @ApiConflictResponse({ description: '`marketing.campaign_not_scheduled`' })
  async unschedule(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<CampaignDetailDto> {
    return this.change(campaignId, body.version, { kind: 'unschedule' }, staff);
  }

  @Post('campaigns/:campaignId/cancel')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Cancela: lo enviado queda, los pendientes no reciben nada' })
  @ApiOkResponse({ type: CampaignDetailDto })
  @ApiConflictResponse({ description: '`marketing.campaign_closed`' })
  async cancel(
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<CampaignDetailDto> {
    return this.change(campaignId, body.version, { kind: 'cancel' }, staff);
  }

  private async change(
    campaignId: string,
    version: number,
    change: CampaignChange,
    staff: AuthenticatedStaff,
  ): Promise<CampaignDetailDto> {
    const result = await this.commands.execute<ChangeCampaignCommand, Result<CampaignDetail, DomainError>>(
      new ChangeCampaignCommand(campaignId, version, change, staff.userId),
    );
    return CampaignDetailDto.from(unwrapOrThrow(result));
  }
}

/** Centro de preferencias y avisos pedidos por el cliente con sesión (doc 09 §5). */
@ApiTags('customer-marketing')
@Controller('customers/me')
@CustomerAuth()
export class CustomerMarketingController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get('notification-preferences')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Mis preferencias de comunicación',
    description: 'Consentimiento de marketing por correo y temas (sin preferencia guardada = habilitado).',
  })
  @ApiOkResponse({ type: PreferencesDto })
  async preferences(@CurrentCustomer() customer: VerifiedCustomer): Promise<PreferencesDto> {
    const result = await this.queries.execute<GetPreferencesQuery, Result<PreferencesView, DomainError>>(
      new GetPreferencesQuery(customer.customerId),
    );
    return PreferencesDto.from(unwrapOrThrow(result));
  }

  @Put('notification-preferences')
  @ApiOperation({ summary: 'Cambia los temas (el consentimiento general va por /customers/me/consents)' })
  @ApiOkResponse({ type: PreferencesDto })
  @ApiUnprocessableEntityResponse({ description: '`marketing.invalid_preferences`' })
  async updatePreferences(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Body() body: UpdatePreferencesDto,
  ): Promise<PreferencesDto> {
    const result = await this.commands.execute<
      UpdatePreferencesCommand,
      Result<PreferencesView, DomainError>
    >(new UpdatePreferencesCommand(customer.customerId, body.topics));
    return PreferencesDto.from(unwrapOrThrow(result));
  }

  @Get('product-alerts')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Mis avisos de «volvió a stock» y «bajó de precio» (pendientes primero)' })
  @ApiOkResponse({ type: [AlertDto] })
  async alerts(@CurrentCustomer() customer: VerifiedCustomer): Promise<AlertDto[]> {
    const alerts = await this.queries.execute<ListMyAlertsQuery, AlertSubscription[]>(
      new ListMyAlertsQuery(customer.customerId),
    );
    return alerts.map((alert) => AlertDto.from(alert));
  }

  @Delete('product-alerts/:kind/:alertId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Quita un aviso' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: '`marketing.alert_not_found`' })
  async removeAlert(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: AlertParamsDto,
  ): Promise<void> {
    const result = await this.commands.execute<RemoveMyAlertCommand, Result<void, DomainError>>(
      new RemoveMyAlertCommand(customer.customerId, alertKindOf(params.kind), params.alertId),
    );
    unwrapOrThrow(result);
  }
}

/** Tienda: pedir un aviso de producto (con o sin cuenta) y la baja en un clic del marketing. */
@ApiTags('store-marketing')
@Controller('store')
export class StoreMarketingController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Post('product-alerts/:kind')
  @OptionalCustomerAuth()
  @RateLimit(RATE_LIMITS.productAlert)
  @ApiOperation({
    summary: 'Avísame cuando vuelva a stock o baje de precio',
    description:
      'Con sesión usa el correo de la cuenta; sin sesión, `email`. Se avisa una sola vez (transaccional: es lo que pidió). Repetirlo no duplica.',
  })
  @ApiCreatedResponse({ type: SubscribeResultDto })
  @ApiNotFoundResponse({ description: '`marketing.variant_not_found`' })
  @ApiConflictResponse({ description: '`marketing.already_in_stock`, `no_price`, `too_many_alerts`' })
  @ApiUnprocessableEntityResponse({ description: '`marketing.invalid_email`, `invalid_threshold`' })
  async subscribe(
    @Param() params: AlertRouteParamsDto,
    @Body() body: SubscribeAlertDto,
    @MaybeCustomer() customer: VerifiedCustomer | null,
  ): Promise<SubscribeResultDto> {
    const result = await this.commands.execute<
      SubscribeAlertCommand,
      Result<{ status: 'created' | 'exists' }, DomainError>
    >(
      new SubscribeAlertCommand(
        alertKindOf(params.kind),
        body.variantId,
        customer?.customerId ?? null,
        body.email ?? null,
        body.thresholdCents ?? null,
      ),
    );
    return unwrapOrThrow(result);
  }

  @Public()
  @Get('unsubscribe')
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.unsubscribe)
  @ApiOperation({
    summary: 'Página de baja: a quién corresponde el enlace (correo enmascarado) y si sigue suscrito',
  })
  @ApiOkResponse({ type: UnsubscribeDto })
  @ApiUnprocessableEntityResponse({ description: '`marketing.invalid_unsubscribe_token`' })
  async unsubscribeInfo(@Query() query: UnsubscribeQueryDto): Promise<UnsubscribeDto> {
    const result = await this.queries.execute<GetUnsubscribeQuery, Result<UnsubscribeView, DomainError>>(
      new GetUnsubscribeQuery(query.token),
    );
    return UnsubscribeDto.from(unwrapOrThrow(result));
  }

  @Public()
  @Post('unsubscribe')
  @HttpCode(200)
  @RateLimit(RATE_LIMITS.unsubscribe)
  @ApiOperation({
    summary: 'Baja del marketing en un clic (RFC 8058)',
    description:
      'Sin sesión, con el token del correo. Retira el consentimiento de marketing por correo; los correos de pedidos siguen llegando. Repetirla no cambia nada.',
  })
  @ApiOkResponse({ type: UnsubscribeDto })
  @ApiUnprocessableEntityResponse({ description: '`marketing.invalid_unsubscribe_token`' })
  async unsubscribe(@Query() query: UnsubscribeQueryDto, @Req() request: Request): Promise<UnsubscribeDto> {
    const context = clientContext(request);
    const result = await this.commands.execute<UnsubscribeCommand, Result<UnsubscribeView, DomainError>>(
      new UnsubscribeCommand(query.token, context.ip, context.userAgent),
    );
    return UnsubscribeDto.from(unwrapOrThrow(result));
  }
}

/** Vercel Cron cada 15 min: flujos, campañas y avisos de stock y precio. */
@ApiExcludeController()
@Controller('internal/marketing')
export class MarketingCronController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('run')
  async run(@Headers('authorization') authorization?: string): Promise<MarketingRunDto> {
    const secret = this.config.cronSecret;
    const expected = Buffer.from(`Bearer ${secret ?? ''}`);
    const given = Buffer.from(authorization ?? '');
    if (secret === null || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<RunMarketingCommand, MarketingRun>(new RunMarketingCommand());
  }
}
