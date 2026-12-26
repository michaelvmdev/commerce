import { timingSafeEqual } from 'node:crypto';

import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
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
import { type Clock, type DomainError, type Result } from '@commerce/kernel';
import { type Request } from 'express';
import { Inject } from '@nestjs/common';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  type InboundEmailOutcome,
  ReceiveInboundEmailCommand,
} from '../../../../shared/application/inbound-email';
import { CLOCK } from '../../../../shared/application/tokens';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  ActivateTemplateVersionCommand,
  AddSuppressionCommand,
  ApplyEmailProviderEventCommand,
  CreateTemplateVersionCommand,
  GetNotificationLogQuery,
  GetNotificationTemplateQuery,
  ListNotificationLogQuery,
  ListNotificationTemplatesQuery,
  ListSuppressionsQuery,
  PreviewTemplateQuery,
  type ProviderEventResult,
  RemoveSuppressionCommand,
  ResendNotificationCommand,
  type ResendOutcome,
  RetryNotificationsCommand,
  SetTemplateEnabledCommand,
  type TemplateDetail,
  type TemplateSummary,
} from '../../application/notification-commands';
import { type RetryResult } from '../../application/notification-dispatcher';
import { type NotificationLogRecord, type SuppressionEntry } from '../../application/ports';
import { type RenderedMessage } from '../../domain/template';
import {
  ActivateTemplateVersionDto,
  AddSuppressionDto,
  CreateTemplateVersionDto,
  ListNotificationLogQueryDto,
  ListSuppressionsQueryDto,
  NotificationLogDetailDto,
  NotificationLogDto,
  NotificationLogListDto,
  PreviewTemplateDto,
  RenderedMessageDto,
  ResendOutcomeDto,
  SuppressionDto,
  SuppressionListDto,
  TemplateDetailDto,
  TemplateSummaryDto,
} from './notification-dtos';
import { parseResendEvent, receivedEmailId, verifySvixSignature } from './resend-webhook';

const MANAGE = 'ecommerce:notifications.manage';

@ApiTags('backoffice · notificaciones')
@StaffAuth()
@Controller('backoffice/notifications')
export class NotificationsBackofficeController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  // ─── Plantillas ─────────────────────────────────────────────────────────────

  @Get('templates')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Plantillas y de dónde sale su contenido (versión, de fábrica o ninguno)' })
  @ApiOkResponse({ type: [TemplateSummaryDto] })
  async listTemplates(): Promise<TemplateSummaryDto[]> {
    return this.queries.execute<ListNotificationTemplatesQuery, TemplateSummary[]>(
      new ListNotificationTemplatesQuery(),
    );
  }

  @Get('templates/:code')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Plantilla con sus versiones, variables obligatorias y de ejemplo' })
  @ApiOkResponse({ type: TemplateDetailDto })
  @ApiNotFoundResponse({ description: '`notifications.template_not_found`' })
  async getTemplate(@Param('code') code: string): Promise<TemplateDetailDto> {
    const result = await this.queries.execute<
      GetNotificationTemplateQuery,
      Result<TemplateDetail, DomainError>
    >(new GetNotificationTemplateQuery(code));
    return TemplateDetailDto.from(unwrapOrThrow(result));
  }

  @Post('templates/:code/versions')
  @RequirePermissions(MANAGE)
  @ApiOperation({
    summary: 'Nueva versión (inmutable). Debe usar las variables obligatorias en HTML y texto',
  })
  @ApiCreatedResponse({ type: TemplateDetailDto })
  @ApiUnprocessableEntityResponse({
    description: '`notifications.template_syntax`, `missing_variables`, `invalid_subject`, `empty_body`…',
  })
  @ApiConflictResponse({ description: 'Otra persona creó una versión a la vez: reintentar' })
  async createVersion(
    @Param('code') code: string,
    @Body() body: CreateTemplateVersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<TemplateDetailDto> {
    const result = await this.commands.execute<
      CreateTemplateVersionCommand,
      Result<TemplateDetail, DomainError>
    >(
      new CreateTemplateVersionCommand(
        code,
        { subject: body.subject, bodyHtml: body.bodyHtml, bodyText: body.bodyText },
        body.activate ?? true,
        staff.userId,
      ),
    );
    return TemplateDetailDto.from(unwrapOrThrow(result));
  }

  @Post('templates/:code/activate')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Activa una versión, o vuelve a la de fábrica con `versionNumber: null`' })
  @ApiOkResponse({ type: TemplateDetailDto })
  async activate(
    @Param('code') code: string,
    @Body() body: ActivateTemplateVersionDto,
  ): Promise<TemplateDetailDto> {
    const result = await this.commands.execute<
      ActivateTemplateVersionCommand,
      Result<TemplateDetail, DomainError>
    >(new ActivateTemplateVersionCommand(code, body.versionNumber ?? null));
    return TemplateDetailDto.from(unwrapOrThrow(result));
  }

  @Post('templates/:code/enable')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Vuelve a enviar esta comunicación' })
  @ApiOkResponse({ type: TemplateDetailDto })
  async enable(@Param('code') code: string): Promise<TemplateDetailDto> {
    return this.setEnabled(code, true);
  }

  @Post('templates/:code/disable')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Deja de enviarla (queda `suppressed`). Las obligatorias no se desactivan' })
  @ApiOkResponse({ type: TemplateDetailDto })
  @ApiUnprocessableEntityResponse({ description: '`notifications.template_mandatory`' })
  async disable(@Param('code') code: string): Promise<TemplateDetailDto> {
    return this.setEnabled(code, false);
  }

  @Post('templates/:code/preview')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({
    summary: 'Renderiza sin enviar: el contenido dado (o el vigente) con variables de ejemplo',
  })
  @ApiOkResponse({ type: RenderedMessageDto })
  async preview(@Param('code') code: string, @Body() body: PreviewTemplateDto): Promise<RenderedMessageDto> {
    const result = await this.queries.execute<PreviewTemplateQuery, Result<RenderedMessage, DomainError>>(
      new PreviewTemplateQuery(
        code,
        body.content === undefined
          ? null
          : {
              subject: body.content.subject,
              bodyHtml: body.content.bodyHtml,
              bodyText: body.content.bodyText,
            },
        body.variables ?? null,
      ),
    );
    return unwrapOrThrow(result);
  }

  // ─── Registro de envíos ─────────────────────────────────────────────────────

  @Get('log')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Envíos (más recientes primero) por destinatario, estado y plantilla' })
  @ApiOkResponse({ type: NotificationLogListDto })
  async listLog(@Query() query: ListNotificationLogQueryDto): Promise<NotificationLogListDto> {
    const result = await this.queries.execute<
      ListNotificationLogQuery,
      { items: NotificationLogRecord[]; total: number }
    >(
      new ListNotificationLogQuery(
        query.recipient ?? null,
        query.status ?? null,
        query.template ?? null,
        query.page,
        query.pageSize,
      ),
    );
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
      items: result.items.map((record) => NotificationLogDto.from(record)),
    };
  }

  @Get('log/:id')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Detalle de un envío con sus variables' })
  @ApiOkResponse({ type: NotificationLogDetailDto })
  @ApiNotFoundResponse({ description: '`notifications.not_found`' })
  async getLog(@Param('id') id: string): Promise<NotificationLogDetailDto> {
    const result = await this.queries.execute<
      GetNotificationLogQuery,
      Result<NotificationLogRecord, DomainError>
    >(new GetNotificationLogQuery(id));
    return NotificationLogDetailDto.from(unwrapOrThrow(result));
  }

  @Post('log/:id/resend')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Reenvía con las mismas variables y la versión vigente (envío nuevo)' })
  @ApiOkResponse({ type: ResendOutcomeDto })
  @ApiUnprocessableEntityResponse({ description: '`notifications.not_resendable` (enlace de un solo uso)' })
  async resend(@Param('id') id: string): Promise<ResendOutcomeDto> {
    const result = await this.commands.execute<ResendNotificationCommand, Result<ResendOutcome, DomainError>>(
      new ResendNotificationCommand(id),
    );
    return unwrapOrThrow(result);
  }

  // ─── Supresión ──────────────────────────────────────────────────────────────

  @Get('suppressions')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Direcciones suprimidas (rebote duro, queja de spam, baja o manual)' })
  @ApiOkResponse({ type: SuppressionListDto })
  async listSuppressions(@Query() query: ListSuppressionsQueryDto): Promise<SuppressionListDto> {
    const result = await this.queries.execute<
      ListSuppressionsQuery,
      { items: SuppressionEntry[]; total: number }
    >(new ListSuppressionsQuery(query.q ?? null, query.reason ?? null, query.page, query.pageSize));
    return { page: query.page, pageSize: query.pageSize, total: result.total, items: result.items };
  }

  @Post('suppressions')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Suprime una dirección (no recibirá marketing)' })
  @ApiCreatedResponse({ type: SuppressionDto })
  @ApiConflictResponse({ description: '`notifications.already_suppressed`' })
  async addSuppression(@Body() body: AddSuppressionDto): Promise<SuppressionDto> {
    const result = await this.commands.execute<AddSuppressionCommand, Result<SuppressionEntry, DomainError>>(
      new AddSuppressionCommand(body.address, body.reason ?? 'manual'),
    );
    return unwrapOrThrow(result);
  }

  @Delete('suppressions/:id')
  @HttpCode(204)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Quita una dirección de la lista (p. ej. el cliente corrigió su casilla)' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: '`notifications.suppression_not_found`' })
  async removeSuppression(@Param('id') id: string): Promise<void> {
    unwrapOrThrow(
      await this.commands.execute<RemoveSuppressionCommand, Result<void, DomainError>>(
        new RemoveSuppressionCommand(id),
      ),
    );
  }

  private async setEnabled(code: string, enabled: boolean): Promise<TemplateDetailDto> {
    const result = await this.commands.execute<
      SetTemplateEnabledCommand,
      Result<TemplateDetail, DomainError>
    >(new SetTemplateEnabledCommand(code, enabled));
    return TemplateDetailDto.from(unwrapOrThrow(result));
  }
}

/**
 * Webhook de **Resend** (entregas, aperturas, rebotes, quejas): configurarlo en el panel de
 * Resend con `RESEND_WEBHOOK_SECRET`. Firma Svix sobre el cuerpo crudo; 503 sin secreto, 401 con
 * firma inválida o vencida; 200 en lo demás (un evento que no interesa se ignora).
 */
@ApiExcludeController()
@Controller('notifications/resend')
export class ResendWebhookController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Public()
  @Post('webhook')
  @HttpCode(200)
  async receive(
    @Req() request: Request & { rawBody?: Buffer },
    @Headers('svix-id') id?: string,
    @Headers('svix-timestamp') timestamp?: string,
    @Headers('svix-signature') signature?: string,
  ): Promise<{ result: ProviderEventResult | InboundEmailOutcome | 'ignored' }> {
    const secret = this.config.resendWebhookSecret;
    if (secret === null) throw new ServiceUnavailableException('Webhook de Resend no configurado');
    const raw = request.rawBody ?? Buffer.alloc(0);
    if (!verifySvixSignature(secret, { id, timestamp, signature }, raw, this.clock.now())) {
      throw new UnauthorizedException('Firma del webhook inválida');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      return { result: 'ignored' };
    }
    const received = receivedEmailId(payload);
    if (received !== null) {
      const result = await this.commands.execute<ReceiveInboundEmailCommand, InboundEmailOutcome>(
        new ReceiveInboundEmailCommand('resend', received),
      );
      return { result };
    }
    const parsed = parseResendEvent(payload);
    if (parsed === null) return { result: 'ignored' };
    const result = await this.commands.execute<ApplyEmailProviderEventCommand, ProviderEventResult>(
      new ApplyEmailProviderEventCommand('resend', parsed.messageId, parsed.recipients, parsed.event),
    );
    return { result };
  }
}

/**
 * Reintento de envíos fallidos para **Vercel Cron** (`vercel.json`), con
 * `Authorization: Bearer $CRON_SECRET`. Sin secreto responde siempre 401.
 */
@ApiExcludeController()
@Controller('internal/notifications')
export class NotificationMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('retry')
  async retry(@Headers('authorization') authorization?: string): Promise<RetryResult> {
    const secret = this.config.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<RetryNotificationsCommand, RetryResult>(new RetryNotificationsCommand());
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
