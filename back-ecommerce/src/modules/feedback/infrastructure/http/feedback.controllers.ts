import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiExcludeController,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { type Clock, type DomainError, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import { CLOCK } from '../../../../shared/application/tokens';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';
import {
  AnswerSurveyCommand,
  CreateSurveyCommand,
  GetResponseQuery,
  GetSurveyByTokenQuery,
  GetSurveyMetricsQuery,
  ListFollowUpsQuery,
  ListResponsesQuery,
  ListSurveysQuery,
  ManageFollowUpCommand,
  type PublicSurveyView,
  SendSurveyInvitationsCommand,
  type SendSurveyInvitationsResult,
  SetResponseThemesCommand,
  type SurveyAnswerResult,
  type SurveyMetrics,
  UpdateSurveyCommand,
} from '../../application/feedback-commands';
import { type FollowUpSummary, type ResponseDetail, type ResponseSummary } from '../../application/ports';
import { type SurveyDefinition, type SurveyProps } from '../../domain/survey';
import { type FeedbackTheme } from '../../domain/survey-response';
import {
  AnswerSurveyDto,
  AssignFollowUpDto,
  CreateSurveyDto,
  FollowUpListDto,
  FollowUpParamsDto,
  FollowUpResultDto,
  FollowUpsQueryDto,
  FollowUpSummaryDto,
  InvitationsRunDto,
  limaDayBounds,
  MetricsQueryDto,
  PublicSurveyDto,
  ResolveFollowUpDto,
  ResponseDetailDto,
  ResponseListDto,
  ResponseParamsDto,
  ResponsesQueryDto,
  ResponseSummaryDto,
  type SurveyDefinitionDto,
  SurveyAnswerResultDto,
  SurveyCodeParamsDto,
  SurveyDto,
  SurveyMetricsDto,
  SurveyTokenParamsDto,
  ThemesDto,
  ThemesResultDto,
  UpdateSurveyDto,
} from './feedback-dtos';

const definitionOf = (body: SurveyDefinitionDto): SurveyDefinition => ({
  name: body.name,
  delayDays: body.delayDays,
  frequencyDays: body.frequencyDays ?? null,
  question: body.question,
  commentQuestion: body.commentQuestion ?? null,
});

/** La encuesta que se abre con el enlace del correo, sin cuenta. */
@ApiTags('store-surveys')
@Controller('store/surveys')
export class StoreSurveysController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Public()
  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.surveyResponse)
  @ApiOperation({ summary: 'Encuesta del enlace: pregunta, escala y si sigue abierta' })
  @ApiOkResponse({ type: PublicSurveyDto })
  @ApiNotFoundResponse({ description: '`feedback.invitation_not_found`' })
  async get(@Param() params: SurveyTokenParamsDto): Promise<PublicSurveyDto> {
    const result = await this.queries.execute<GetSurveyByTokenQuery, Result<PublicSurveyView, DomainError>>(
      new GetSurveyByTokenQuery(params.token),
    );
    return PublicSurveyDto.from(unwrapOrThrow(result));
  }

  @Public()
  @Post(':token/response')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.surveyResponse)
  @ApiOperation({
    summary: 'Responde la encuesta (una sola vez)',
    description: 'El puntaje llega preseleccionado desde el correo; el comentario es opcional.',
  })
  @ApiOkResponse({ type: SurveyAnswerResultDto })
  @ApiConflictResponse({ description: '`feedback.already_answered`' })
  @ApiUnprocessableEntityResponse({
    description: '`feedback.invalid_score`, `invalid_comment`, `invitation_expired`',
  })
  async answer(
    @Param() params: SurveyTokenParamsDto,
    @Body() body: AnswerSurveyDto,
  ): Promise<SurveyAnswerResultDto> {
    const result = await this.commands.execute<AnswerSurveyCommand, Result<SurveyAnswerResult, DomainError>>(
      new AnswerSurveyCommand(params.token, body.score, body.comment ?? null),
    );
    return SurveyAnswerResultDto.from(unwrapOrThrow(result));
  }
}

const MANAGE = 'ecommerce:feedback.manage';

/** Encuestas, métricas NPS/CSAT/CES y seguimiento de detractores (atención al cliente). */
@ApiTags('backoffice · encuestas')
@StaffAuth()
@Controller('backoffice/feedback')
export class BackofficeFeedbackController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get('surveys')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Encuestas configuradas' })
  @ApiOkResponse({ type: [SurveyDto] })
  async surveys(): Promise<SurveyDto[]> {
    const surveys = await this.queries.execute<ListSurveysQuery, SurveyProps[]>(new ListSurveysQuery());
    return surveys.map(SurveyDto.from);
  }

  @Post('surveys')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Crea una encuesta (nace inactiva)' })
  @ApiCreatedResponse({ type: SurveyDto })
  @ApiConflictResponse({ description: '`feedback.survey_code_taken`' })
  async create(@Body() body: CreateSurveyDto): Promise<SurveyDto> {
    const result = await this.commands.execute<CreateSurveyCommand, Result<SurveyProps, DomainError>>(
      new CreateSurveyCommand(body.code, body.type, definitionOf(body)),
    );
    return SurveyDto.from(unwrapOrThrow(result));
  }

  @Put('surveys/:code')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Cambia textos, plazos y si está activa' })
  @ApiOkResponse({ type: SurveyDto })
  @ApiConflictResponse({ description: '`feedback.survey_version_mismatch`' })
  async update(@Param() params: SurveyCodeParamsDto, @Body() body: UpdateSurveyDto): Promise<SurveyDto> {
    const result = await this.commands.execute<UpdateSurveyCommand, Result<SurveyProps, DomainError>>(
      new UpdateSurveyCommand(params.code, body.version, definitionOf(body), body.isActive),
    );
    return SurveyDto.from(unwrapOrThrow(result));
  }

  @Get('surveys/:code/metrics')
  @RequirePermissions(MANAGE)
  @ApiOperation({
    summary: 'NPS (o CSAT/CES) del periodo, por mes y por tema',
    description: 'Siempre con la cantidad de respuestas: con pocas, el valor varía mucho.',
  })
  @ApiOkResponse({ type: SurveyMetricsDto })
  async metrics(
    @Param() params: SurveyCodeParamsDto,
    @Query() query: MetricsQueryDto,
  ): Promise<SurveyMetricsDto> {
    const today = limaDate(this.clock.now());
    const to = query.to ?? today;
    const from = query.from ?? limaDate(new Date(limaDayBounds(to, 'start').getTime() - 89 * 86_400_000));
    const result = await this.queries.execute<GetSurveyMetricsQuery, Result<SurveyMetrics, DomainError>>(
      new GetSurveyMetricsQuery(params.code, limaDayBounds(from, 'start'), limaDayBounds(to, 'end')),
    );
    return SurveyMetricsDto.from(unwrapOrThrow(result));
  }

  @Get('responses')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Respuestas (las más recientes primero)' })
  @ApiOkResponse({ type: ResponseListDto })
  async responses(@Query() query: ResponsesQueryDto): Promise<ResponseListDto> {
    const result = await this.queries.execute<
      ListResponsesQuery,
      { items: ResponseSummary[]; total: number }
    >(
      new ListResponsesQuery({
        surveyCode: query.survey ?? null,
        category: query.category ?? null,
        needsFollowUp: query.needsFollowUp ?? false,
        withComment: query.withComment ?? false,
        theme: (query.theme as FeedbackTheme | undefined) ?? null,
        from: query.from === undefined ? null : limaDayBounds(query.from, 'start'),
        to: query.to === undefined ? null : limaDayBounds(query.to, 'end'),
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
      items: result.items.map(ResponseSummaryDto.from),
    };
  }

  @Get('responses/:responseId')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Respuesta con la encuesta, el cliente, el pedido y el seguimiento' })
  @ApiOkResponse({ type: ResponseDetailDto })
  async response(@Param() params: ResponseParamsDto): Promise<ResponseDetailDto> {
    const result = await this.queries.execute<GetResponseQuery, Result<ResponseDetail, DomainError>>(
      new GetResponseQuery(params.responseId),
    );
    return ResponseDetailDto.fromDetail(unwrapOrThrow(result));
  }

  @Put('responses/:responseId/themes')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Clasifica el comentario por temas' })
  @ApiOkResponse({ type: ThemesResultDto })
  async themes(@Param() params: ResponseParamsDto, @Body() body: ThemesDto): Promise<ThemesResultDto> {
    return unwrapOrThrow(
      await this.commands.execute<SetResponseThemesCommand, Result<{ themes: FeedbackTheme[] }, DomainError>>(
        new SetResponseThemesCommand(params.responseId, body.themes),
      ),
    );
  }

  @Get('follow-ups')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Seguimientos de detractores (abiertos primero, por vencimiento)' })
  @ApiOkResponse({ type: FollowUpListDto })
  async followUps(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Query() query: FollowUpsQueryDto,
  ): Promise<FollowUpListDto> {
    const result = await this.queries.execute<
      ListFollowUpsQuery,
      { items: FollowUpSummary[]; total: number }
    >(
      new ListFollowUpsQuery({
        status: query.status ?? null,
        overdue: query.overdue ?? false,
        assignedToStaffId: query.mine === true ? staff.userId : null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
      items: result.items.map(FollowUpSummaryDto.fromSummary),
    };
  }

  @Post('follow-ups/:followUpId/assign')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Tomo el caso (o lo dejo sin responsable)' })
  @ApiOkResponse({ type: FollowUpResultDto })
  async assign(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: FollowUpParamsDto,
    @Body() body: AssignFollowUpDto,
  ): Promise<FollowUpResultDto> {
    return this.manage(
      new ManageFollowUpCommand(params.followUpId, staff.userId, body.version, {
        kind: 'assign',
        staffId: body.assignToMe ? staff.userId : null,
      }),
    );
  }

  @Post('follow-ups/:followUpId/resolve')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Cierra el ciclo con la acción tomada' })
  @ApiOkResponse({ type: FollowUpResultDto })
  @ApiConflictResponse({ description: '`feedback.follow_up_resolved`, `follow_up_version_mismatch`' })
  async resolve(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: FollowUpParamsDto,
    @Body() body: ResolveFollowUpDto,
  ): Promise<FollowUpResultDto> {
    return this.manage(
      new ManageFollowUpCommand(params.followUpId, staff.userId, body.version, {
        kind: 'resolve',
        note: body.note,
      }),
    );
  }

  private async manage(command: ManageFollowUpCommand): Promise<FollowUpResultDto> {
    return unwrapOrThrow(
      await this.commands.execute<
        ManageFollowUpCommand,
        Result<{ id: string; status: string; version: number }, DomainError>
      >(command),
    );
  }
}

/** Vercel Cron: invitaciones a las encuestas activas. */
@ApiExcludeController()
@Controller('internal/feedback')
export class FeedbackMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('invitations')
  async invitations(@Headers('authorization') authorization?: string): Promise<InvitationsRunDto> {
    const secret = this.config.cronSecret;
    const expected = Buffer.from(`Bearer ${secret ?? ''}`);
    const given = Buffer.from(authorization ?? '');
    if (secret === null || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<SendSurveyInvitationsCommand, SendSurveyInvitationsResult>(
      new SendSurveyInvitationsCommand(),
    );
  }
}
