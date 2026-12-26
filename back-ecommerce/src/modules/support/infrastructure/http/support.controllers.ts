import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiExcludeController,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';
import { type Response } from 'express';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import {
  IDEMPOTENCY_KEY_HEADER,
  IdempotentRequests,
} from '../../../../shared/infrastructure/idempotency/idempotent-requests';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';
import {
  CurrentCustomer,
  CustomerAuth,
  MaybeCustomer,
  OptionalCustomerAuth,
} from '../../../customers/infrastructure/http/customer-auth';
import { type VerifiedCustomer } from '../../../customers/infrastructure/security/customer-security';
import { type CustomerTicketSummary, type TicketSummary } from '../../application/ports';
import {
  AutoCloseTicketsCommand,
  CustomerReplyCommand,
  type CustomerTicketRef,
  CustomerTicketQuery,
  CustomerTicketsQuery,
  type CustomerTicketView,
  GetTicketQuery,
  ListTicketsQuery,
  type OpenedTicket,
  OpenTicketCommand,
  RegisterTicketCommand,
  StaffTicketActionCommand,
  type StaffTicketAction,
  SupportMetricsQuery,
  type TicketDetail,
} from '../../application/support-commands';
import { type SupportMetrics } from '../../domain/metrics';
import {
  type StaffActor,
  type TicketCategory,
  type TicketChannel,
  type TicketPriority,
} from '../../domain/ticket';
import {
  AutoCloseRunDto,
  CustomerMessageDto,
  CustomerTicketDto,
  CustomerTicketListDto,
  CustomerTicketSummaryDto,
  MessageBodyDto,
  MetricsQueryDto,
  OpenedTicketDto,
  OpenTicketDto,
  RegisterTicketDto,
  StaffMessageDto,
  StaffReplyDto,
  SupportMetricsDto,
  TicketDetailDto,
  TicketIdParamsDto,
  TicketListDto,
  TicketsQueryDto,
  TicketSummaryDto,
  TicketTokenParamsDto,
  TicketVersionDto,
  UpdateTicketDto,
  VersionDto,
} from './support-dtos';

// ─── Tienda: abrir un ticket y el enlace del invitado ────────────────────────

@ApiTags('store-support')
@Controller('store/support/tickets')
export class StoreSupportController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    private readonly idempotency: IdempotentRequests,
  ) {}

  @OptionalCustomerAuth()
  @Post()
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.supportTicket)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Abre un ticket desde el formulario de contacto',
    description:
      'Con sesión usa el nombre y correo de la cuenta; sin ella, `name` y `email` son obligatorios.',
  })
  @ApiCreatedResponse({ type: OpenedTicketDto })
  @ApiUnprocessableEntityResponse({ description: '`support.invalid_*`, `support.order_not_found`' })
  async open(
    @Body() body: OpenTicketDto,
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Res({ passthrough: true }) response: Response,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey?: string,
  ): Promise<OpenedTicketDto> {
    const outcome = await this.idempotency.run(
      'support_ticket',
      idempotencyKey,
      { customerId: customer?.customerId ?? null, body },
      201,
      async () => {
        const result = await this.commands.execute<OpenTicketCommand, Result<OpenedTicket, DomainError>>(
          new OpenTicketCommand({
            customerId: customer?.customerId ?? null,
            name: body.name ?? null,
            email: body.email ?? null,
            subject: body.subject,
            category: body.category,
            body: body.body,
            orderId: body.orderId ?? null,
          }),
        );
        return Object.assign(new OpenedTicketDto(), unwrapOrThrow(result));
      },
    );
    if (outcome.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return outcome.body;
  }

  @Public()
  @Get('access/:token')
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.supportMessage)
  @ApiOperation({ summary: 'El ticket con el enlace del correo (invitados)' })
  @ApiOkResponse({ type: CustomerTicketDto })
  @ApiNotFoundResponse({ description: '`support.ticket_not_found`' })
  async byToken(@Param() params: TicketTokenParamsDto): Promise<CustomerTicketDto> {
    return this.view({ kind: 'token', token: params.token });
  }

  @Public()
  @Post('access/:token/messages')
  @HttpCode(204)
  @RateLimit(RATE_LIMITS.supportMessage)
  @ApiOperation({ summary: 'Escribe en el ticket con el enlace del correo' })
  @ApiConflictResponse({ description: '`support.ticket_closed`' })
  async replyByToken(@Param() params: TicketTokenParamsDto, @Body() body: MessageBodyDto): Promise<void> {
    await this.reply({ kind: 'token', token: params.token }, body.body);
  }

  private async view(ref: CustomerTicketRef): Promise<CustomerTicketDto> {
    const result = await this.queries.execute<CustomerTicketQuery, Result<CustomerTicketView, DomainError>>(
      new CustomerTicketQuery(ref),
    );
    return CustomerTicketDto.from(unwrapOrThrow(result));
  }

  private async reply(ref: CustomerTicketRef, body: string): Promise<void> {
    const result = await this.commands.execute<CustomerReplyCommand, Result<void, DomainError>>(
      new CustomerReplyCommand(ref, body),
    );
    unwrapOrThrow(result);
  }
}

// ─── Cliente: «Mis consultas» ────────────────────────────────────────────────

@ApiTags('customer-support')
@CustomerAuth()
@Controller('customers/me/support/tickets')
export class CustomerSupportController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: CustomerTicketListDto })
  async list(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Query() query: PaginationQueryDto,
  ): Promise<CustomerTicketListDto> {
    const result = await this.queries.execute<
      CustomerTicketsQuery,
      { items: CustomerTicketSummary[]; total: number }
    >(new CustomerTicketsQuery(customer.customerId, query.page, query.pageSize));
    return {
      items: result.items.map(CustomerTicketSummaryDto.from),
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
    };
  }

  @Get(':ticketId')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: CustomerTicketDto })
  @ApiNotFoundResponse({ description: '`support.ticket_not_found`' })
  async get(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: TicketIdParamsDto,
  ): Promise<CustomerTicketDto> {
    const result = await this.queries.execute<CustomerTicketQuery, Result<CustomerTicketView, DomainError>>(
      new CustomerTicketQuery({
        kind: 'customer',
        customerId: customer.customerId,
        ticketId: params.ticketId,
      }),
    );
    return CustomerTicketDto.from(unwrapOrThrow(result));
  }

  @Post(':ticketId/messages')
  @HttpCode(204)
  @RateLimit(RATE_LIMITS.supportMessage)
  @ApiConflictResponse({ description: '`support.ticket_closed`' })
  async reply(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: TicketIdParamsDto,
    @Body() body: MessageBodyDto,
  ): Promise<void> {
    const result = await this.commands.execute<CustomerReplyCommand, Result<void, DomainError>>(
      new CustomerReplyCommand(
        { kind: 'customer', customerId: customer.customerId, ticketId: params.ticketId },
        body.body,
      ),
    );
    unwrapOrThrow(result);
  }
}

// ─── Backoffice ──────────────────────────────────────────────────────────────

const MANAGE = 'ecommerce:support.manage';

const actorOf = (staff: AuthenticatedStaff): StaffActor => ({ staffId: staff.userId, name: staff.name });

/** Bandeja, conversación, respuestas, notas, asignación, plazos y métricas (doc 21 §6). */
@ApiTags('backoffice-support')
@StaffAuth()
@Controller('backoffice/support')
export class BackofficeSupportController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get('tickets')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Bandeja: abiertos primero, los que vencen antes arriba' })
  @ApiOkResponse({ type: TicketListDto })
  async list(
    @Query() query: TicketsQueryDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<TicketListDto> {
    const result = await this.queries.execute<ListTicketsQuery, { items: TicketSummary[]; total: number }>(
      new ListTicketsQuery({
        status: query.status ?? null,
        priority: (query.priority as TicketPriority | undefined) ?? null,
        category: (query.category as TicketCategory | undefined) ?? null,
        channel: (query.channel as TicketChannel | undefined) ?? null,
        assignee:
          query.assignee === 'me'
            ? { kind: 'staff', staffId: staff.userId }
            : query.assignee === 'unassigned'
              ? { kind: 'unassigned' }
              : null,
        deadline: query.deadline ?? null,
        q: query.q ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return {
      items: result.items.map(TicketSummaryDto.from),
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
    };
  }

  @Post('tickets')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Registra un ticket que llegó por WhatsApp o teléfono' })
  @ApiCreatedResponse({ type: TicketDetailDto })
  async register(
    @Body() body: RegisterTicketDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<TicketDetailDto> {
    const result = await this.commands.execute<
      RegisterTicketCommand,
      Result<{ id: string; code: string }, DomainError>
    >(
      new RegisterTicketCommand(
        {
          channel: body.channel,
          customerId: body.customerId ?? null,
          name: body.name ?? null,
          email: body.email ?? null,
          subject: body.subject,
          category: body.category,
          priority: body.priority ?? null,
          body: body.body,
          orderId: body.orderId ?? null,
        },
        actorOf(staff),
      ),
    );
    return this.detail(unwrapOrThrow(result).id);
  }

  @Get('tickets/:ticketId')
  @RequirePermissions(MANAGE)
  @ApiOkResponse({ type: TicketDetailDto })
  @ApiNotFoundResponse({ description: '`support.ticket_not_found`' })
  get(@Param() params: TicketIdParamsDto): Promise<TicketDetailDto> {
    return this.detail(params.ticketId);
  }

  @Post('tickets/:ticketId/replies')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({
    summary: 'Responde al cliente (correo `support_reply`) y deja el ticket abierto, en espera o resuelto',
  })
  @ApiOkResponse({ type: TicketVersionDto })
  @ApiConflictResponse({ description: '`support.version_mismatch`, `support.ticket_closed`' })
  reply(
    @Param() params: TicketIdParamsDto,
    @Body() body: StaffReplyDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<TicketVersionDto> {
    return this.act(
      params.ticketId,
      body.version,
      { type: 'reply', body: body.body, status: body.status },
      staff,
    );
  }

  @Post('tickets/:ticketId/notes')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Nota interna (el cliente no la ve)' })
  @ApiOkResponse({ type: TicketVersionDto })
  note(
    @Param() params: TicketIdParamsDto,
    @Body() body: StaffMessageDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<TicketVersionDto> {
    return this.act(params.ticketId, body.version, { type: 'note', body: body.body }, staff);
  }

  @Post('tickets/:ticketId/customer-messages')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Registra lo que el cliente escribió por WhatsApp o dijo por teléfono' })
  @ApiOkResponse({ type: TicketVersionDto })
  customerMessage(
    @Param() params: TicketIdParamsDto,
    @Body() body: CustomerMessageDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<TicketVersionDto> {
    return this.act(
      params.ticketId,
      body.version,
      { type: 'customer_message', body: body.body, channel: body.channel },
      staff,
    );
  }

  @Patch('tickets/:ticketId')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Cambia prioridad (recalcula los plazos), tema o responsable' })
  @ApiOkResponse({ type: TicketVersionDto })
  update(
    @Param() params: TicketIdParamsDto,
    @Body() body: UpdateTicketDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<TicketVersionDto> {
    const action: StaffTicketAction = {
      type: 'update',
      ...(body.priority === undefined ? {} : { priority: body.priority }),
      ...(body.category === undefined ? {} : { category: body.category }),
      ...(body.assignee === undefined ? {} : { assignee: body.assignee }),
    };
    return this.act(params.ticketId, body.version, action, staff);
  }

  @Post('tickets/:ticketId/solve')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOkResponse({ type: TicketVersionDto })
  @ApiConflictResponse({ description: '`support.already_solved`' })
  solve(
    @Param() params: TicketIdParamsDto,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<TicketVersionDto> {
    return this.act(params.ticketId, body.version, { type: 'solve' }, staff);
  }

  @Post('tickets/:ticketId/reopen')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOkResponse({ type: TicketVersionDto })
  @ApiConflictResponse({ description: '`support.already_open`' })
  reopen(
    @Param() params: TicketIdParamsDto,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<TicketVersionDto> {
    return this.act(params.ticketId, body.version, { type: 'reopen' }, staff);
  }

  @Get('metrics')
  @RequirePermissions(MANAGE)
  @ApiOperation({
    summary: 'Métricas del mes: creados, resueltos, % en plazo y mediana de primera respuesta',
  })
  @ApiOkResponse({ type: SupportMetricsDto })
  async metrics(@Query() query: MetricsQueryDto): Promise<SupportMetricsDto> {
    const result = await this.queries.execute<
      SupportMetricsQuery,
      Result<SupportMetrics & { month: string }, DomainError>
    >(new SupportMetricsQuery(query.month));
    return SupportMetricsDto.from(unwrapOrThrow(result));
  }

  private async detail(ticketId: string): Promise<TicketDetailDto> {
    const result = await this.queries.execute<GetTicketQuery, Result<TicketDetail, DomainError>>(
      new GetTicketQuery(ticketId),
    );
    return TicketDetailDto.from(unwrapOrThrow(result));
  }

  private async act(
    ticketId: string,
    version: number,
    action: StaffTicketAction,
    staff: AuthenticatedStaff,
  ): Promise<TicketVersionDto> {
    const result = await this.commands.execute<
      StaffTicketActionCommand,
      Result<{ version: number }, DomainError>
    >(new StaffTicketActionCommand(ticketId, version, action, actorOf(staff)));
    return unwrapOrThrow(result);
  }
}

// ─── Vercel Cron ─────────────────────────────────────────────────────────────

@ApiExcludeController()
@Controller('internal/support')
export class SupportMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('auto-close')
  async autoClose(@Headers('authorization') authorization?: string): Promise<AutoCloseRunDto> {
    const secret = this.config.cronSecret;
    const expected = Buffer.from(`Bearer ${secret ?? ''}`);
    const given = Buffer.from(authorization ?? '');
    if (secret === null || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<AutoCloseTicketsCommand, { checked: number; closed: number }>(
      new AutoCloseTicketsCommand(),
    );
  }
}
