import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';
import { type Request, type Response } from 'express';

import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  IDEMPOTENCY_KEY_HEADER,
  IdempotentRequests,
} from '../../../../shared/infrastructure/idempotency/idempotent-requests';
import {
  CloseComplaintCommand,
  type ComplaintAnswered,
  type ComplaintChange,
  type ComplaintDetail,
  type ComplaintEmailSent,
  FileComplaintCommand,
  type FiledComplaint,
  GetComplaintQuery,
  ListComplaintsQuery,
  LookupComplaintQuery,
  type PublicComplaintView,
  ResendComplaintEmailCommand,
  RespondToComplaintCommand,
  StartComplaintReviewCommand,
} from '../../application/complaint-commands';
import { type ComplaintSummary } from '../../application/ports';
import {
  ComplaintChangeResponseDto,
  ComplaintDetailResponseDto,
  ComplaintListResponseDto,
  ComplaintParamsDto,
  ComplaintVersionRequestDto,
  FiledComplaintResponseDto,
  FileComplaintRequestDto,
  ListComplaintsQueryDto,
  LookupComplaintRequestDto,
  PublicComplaintResponseDto,
  RespondToComplaintRequestDto,
} from './complaint-dtos';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';
import { clientIpOf } from '../../../../shared/infrastructure/http/client-ip';

const MANAGE = 'ecommerce:complaints.manage';

/**
 * Libro de Reclamaciones virtual de la tienda (doc 06 §6): **público**, sin cuenta ni número de
 * pedido obligatorio. El front lo enlaza de forma visible y permanente.
 */
@ApiTags('tienda · libro de reclamaciones')
@Public()
@Controller('store/complaints')
export class StoreComplaintsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    private readonly idempotency: IdempotentRequests,
  ) {}

  @Post()
  @RateLimit(RATE_LIMITS.complaintFile)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Una por envío del formulario (doble clic)',
  })
  @ApiOperation({
    summary: 'Registra una hoja de reclamación (reclamo o queja)',
    description:
      'Asigna el correlativo, fija el plazo de respuesta (15 días hábiles) y envía la constancia con la copia de la hoja al correo del consumidor.',
  })
  @ApiCreatedResponse({ type: FiledComplaintResponseDto })
  @ApiUnprocessableEntityResponse({ description: 'Datos inválidos (`complaints.invalid_*`, documento)' })
  async file(
    @Body() body: FileComplaintRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey?: string,
  ): Promise<FiledComplaintResponseDto> {
    const outcome = await this.idempotency.run('complaint', idempotencyKey, { body }, 201, async () => {
      const result = await this.commands.execute<FileComplaintCommand, Result<FiledComplaint, DomainError>>(
        new FileComplaintCommand(FileComplaintRequestDto.toSheet(body), {
          ip: clientIpOf(request),
          userAgent: request.header('user-agent')?.slice(0, 500) ?? null,
        }),
      );
      return FiledComplaintResponseDto.from(unwrapOrThrow(result));
    });
    if (outcome.replayed) response.setHeader('Idempotent-Replayed', 'true');
    return outcome.body;
  }

  @Post('lookup')
  @RateLimit(RATE_LIMITS.complaintLookup)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Estado y respuesta de una hoja, con su correlativo y el correo del consumidor' })
  @ApiOkResponse({ type: PublicComplaintResponseDto })
  @ApiNotFoundResponse({ description: 'No existe o el correo no coincide' })
  async lookup(@Body() body: LookupComplaintRequestDto): Promise<PublicComplaintResponseDto> {
    const result = await this.queries.execute<LookupComplaintQuery, Result<PublicComplaintView, DomainError>>(
      new LookupComplaintQuery(body.code, body.email),
    );
    return PublicComplaintResponseDto.from(unwrapOrThrow(result));
  }
}

/** Bandeja del Libro de Reclamaciones con semáforo de plazos, respuesta y cierre. */
@ApiTags('backoffice · libro de reclamaciones')
@StaffAuth()
@Controller('backoffice/complaints')
export class ComplaintsBackofficeController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  private async change<T extends ComplaintChange>(command: object): Promise<T> {
    return unwrapOrThrow(await this.commands.execute<object, Result<T, DomainError>>(command));
  }

  @Get()
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Hojas por estado, tipo, texto y plazo; las sin responder primero' })
  @ApiOkResponse({ type: ComplaintListResponseDto })
  async list(@Query() query: ListComplaintsQueryDto): Promise<ComplaintListResponseDto> {
    const result = await this.queries.execute<
      ListComplaintsQuery,
      { items: ComplaintSummary[]; total: number }
    >(
      new ListComplaintsQuery(
        query.status ?? null,
        query.kind ?? null,
        query.q ?? null,
        query.deadline ?? null,
        query.page,
        query.pageSize,
      ),
    );
    return ComplaintListResponseDto.from(result, query);
  }

  @Get(':complaintId')
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Hoja completa con el plazo y los envíos' })
  @ApiOkResponse({ type: ComplaintDetailResponseDto })
  async get(@Param() { complaintId }: ComplaintParamsDto): Promise<ComplaintDetailResponseDto> {
    const result = await this.queries.execute<GetComplaintQuery, Result<ComplaintDetail, DomainError>>(
      new GetComplaintQuery(complaintId),
    );
    return ComplaintDetailResponseDto.from(unwrapOrThrow(result));
  }

  @Post(':complaintId/review')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Marca la hoja en revisión' })
  @ApiOkResponse({ type: ComplaintChangeResponseDto })
  @ApiConflictResponse({ description: 'Versión distinta o la hoja ya no está registrada' })
  review(
    @Param() { complaintId }: ComplaintParamsDto,
    @Body() { version }: ComplaintVersionRequestDto,
  ): Promise<ComplaintChangeResponseDto> {
    return this.change(new StartComplaintReviewCommand(complaintId, version));
  }

  @Post(':complaintId/response')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({
    summary: 'Registra la respuesta (definitiva) y la envía por correo si el consumidor lo eligió',
  })
  @ApiOkResponse({ type: ComplaintChangeResponseDto })
  @ApiConflictResponse({ description: 'Versión distinta o la hoja ya tiene respuesta' })
  respond(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() { complaintId }: ComplaintParamsDto,
    @Body() { version, response }: RespondToComplaintRequestDto,
  ): Promise<ComplaintChangeResponseDto> {
    return this.change<ComplaintAnswered>(
      new RespondToComplaintCommand(complaintId, version, response, staff.userId),
    );
  }

  @Post(':complaintId/close')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Cierra una hoja respondida' })
  @ApiOkResponse({ type: ComplaintChangeResponseDto })
  close(
    @Param() { complaintId }: ComplaintParamsDto,
    @Body() { version }: ComplaintVersionRequestDto,
  ): Promise<ComplaintChangeResponseDto> {
    return this.change(new CloseComplaintCommand(complaintId, version));
  }

  @Post(':complaintId/acknowledgment/resend')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Reenvía la constancia con la copia de la hoja' })
  @ApiOkResponse({ type: ComplaintChangeResponseDto })
  @ApiUnprocessableEntityResponse({ description: 'El correo falló (`complaints.email_failed`)' })
  resendAcknowledgment(@Param() { complaintId }: ComplaintParamsDto): Promise<ComplaintChangeResponseDto> {
    return this.change<ComplaintEmailSent>(new ResendComplaintEmailCommand(complaintId, 'acknowledgment'));
  }

  @Post(':complaintId/response/resend')
  @HttpCode(200)
  @RequirePermissions(MANAGE)
  @ApiOperation({ summary: 'Reenvía la respuesta por correo' })
  @ApiOkResponse({ type: ComplaintChangeResponseDto })
  @ApiUnprocessableEntityResponse({ description: 'Sin respuesta, respuesta en domicilio o correo fallido' })
  resendResponse(@Param() { complaintId }: ComplaintParamsDto): Promise<ComplaintChangeResponseDto> {
    return this.change<ComplaintEmailSent>(new ResendComplaintEmailCommand(complaintId, 'response'));
  }
}
