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
  Put,
  Query,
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

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  type AddMembersResult,
  type CustomerRef,
  type CustomerSegmentation,
  type SegmentMember,
  type SegmentSummary,
} from '../../application/ports';
import {
  AddSegmentMembersCommand,
  CreateSegmentCommand,
  GetCustomerSegmentationQuery,
  GetRfmOverviewQuery,
  GetSegmentQuery,
  ListSegmentMembersQuery,
  ListSegmentsQuery,
  PreviewSegmentRulesQuery,
  RecomputeSegmentCommand,
  RemoveSegmentMemberCommand,
  type RfmOverview,
  RunSegmentationCommand,
  type SegmentationRun,
  type SegmentResult,
  UpdateSegmentCommand,
} from '../../application/segment-commands';
import { type RawSegmentDefinition } from '../../domain/segment';
import {
  AddMembersDto,
  AddMembersResultDto,
  CreateSegmentDto,
  CustomerParamsDto,
  CustomerRefDto,
  CustomerSegmentationDto,
  ListSegmentsQueryDto,
  MemberParamsDto,
  MembersQueryDto,
  PreviewResultDto,
  PreviewSegmentDto,
  rawRulesOf,
  RfmOverviewDto,
  SegmentationRunDto,
  SegmentDto,
  SegmentListDto,
  SegmentMemberDto,
  SegmentMemberListDto,
  SegmentParamsDto,
  SegmentResultDto,
  UpdateSegmentDto,
} from './segment-dtos';

const READ = 'ecommerce:customers.read';
const WRITE = 'ecommerce:marketing.write';

const definitionOf = (body: CreateSegmentDto | UpdateSegmentDto): RawSegmentDefinition => ({
  name: body.name,
  description: body.description ?? null,
  rules: body.rules === null || body.rules === undefined ? null : rawRulesOf(body.rules),
});

/** Segmentos de clientes, sus miembros y el RFM (doc 08 §3). */
@ApiTags('backoffice · segmentos')
@StaffAuth()
@Controller('backoffice')
export class BackofficeSegmentsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get('segments')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Segmentos (activos primero, por nombre)' })
  @ApiOkResponse({ type: SegmentListDto })
  async list(@Query() query: ListSegmentsQueryDto): Promise<SegmentListDto> {
    const result = await this.queries.execute<ListSegmentsQuery, { items: SegmentSummary[]; total: number }>(
      new ListSegmentsQuery({
        q: query.q?.trim() || null,
        type: query.type ?? null,
        active: query.active ?? null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
      items: result.items.map(SegmentDto.from),
    };
  }

  @Post('segments')
  @RequirePermissions(WRITE)
  @ApiOperation({
    summary: 'Crea un segmento (activo)',
    description:
      'Uno dinámico calcula sus miembros al instante con las métricas de la última corrida: solo entran ' +
      'clientes activos con el consentimiento de perfilamiento.',
  })
  @ApiCreatedResponse({ type: SegmentResultDto })
  @ApiConflictResponse({ description: '`segments.code_taken`' })
  @ApiUnprocessableEntityResponse({
    description: '`segments.invalid_code`, `segments.invalid_segment`, `segments.invalid_rules`',
  })
  async create(
    @Body() body: CreateSegmentDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<SegmentResultDto> {
    const result = await this.commands.execute<CreateSegmentCommand, Result<SegmentResult, DomainError>>(
      new CreateSegmentCommand(body.code, body.type, definitionOf(body), staff.userId),
    );
    return SegmentResultDto.fromResult(unwrapOrThrow(result));
  }

  @Post('segments/preview')
  @HttpCode(200)
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Cuántos clientes cumplirían estas reglas hoy (sin guardar)' })
  @ApiOkResponse({ type: PreviewResultDto })
  @ApiUnprocessableEntityResponse({ description: '`segments.invalid_rules`' })
  async preview(@Body() body: PreviewSegmentDto): Promise<PreviewResultDto> {
    const result = await this.queries.execute<
      PreviewSegmentRulesQuery,
      Result<{ count: number; sample: CustomerRef[] }, DomainError>
    >(new PreviewSegmentRulesQuery(rawRulesOf(body.rules)));
    const value = unwrapOrThrow(result);
    return { count: value.count, sample: value.sample.map(CustomerRefDto.from) };
  }

  @Get('segments/rfm')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Clientes por segmento RFM, con la acción sugerida' })
  @ApiOkResponse({ type: RfmOverviewDto })
  async rfm(): Promise<RfmOverviewDto> {
    return RfmOverviewDto.from(
      await this.queries.execute<GetRfmOverviewQuery, RfmOverview>(new GetRfmOverviewQuery()),
    );
  }

  @Get('segments/:segmentId')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Segmento' })
  @ApiOkResponse({ type: SegmentDto })
  @ApiNotFoundResponse({ description: '`segments.not_found`' })
  async detail(@Param() params: SegmentParamsDto): Promise<SegmentDto> {
    const result = await this.queries.execute<GetSegmentQuery, Result<SegmentSummary, DomainError>>(
      new GetSegmentQuery(params.segmentId),
    );
    return SegmentDto.from(unwrapOrThrow(result));
  }

  @Put('segments/:segmentId')
  @RequirePermissions(WRITE)
  @ApiOperation({
    summary: 'Cambia nombre, descripción, reglas y si está activo',
    description:
      'Un dinámico activo con reglas nuevas, o que se reactiva, recalcula sus miembros al instante.',
  })
  @ApiOkResponse({ type: SegmentResultDto })
  @ApiConflictResponse({ description: '`segments.version_mismatch` (con `currentVersion`)' })
  async update(@Param() params: SegmentParamsDto, @Body() body: UpdateSegmentDto): Promise<SegmentResultDto> {
    const result = await this.commands.execute<UpdateSegmentCommand, Result<SegmentResult, DomainError>>(
      new UpdateSegmentCommand(params.segmentId, body.version, definitionOf(body), body.isActive),
    );
    return SegmentResultDto.fromResult(unwrapOrThrow(result));
  }

  @Post('segments/:segmentId/recompute')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Recalcula ya los miembros de un dinámico activo' })
  @ApiOkResponse({ type: SegmentResultDto })
  @ApiConflictResponse({ description: '`segments.not_dynamic`, `segments.inactive`' })
  async recompute(@Param() params: SegmentParamsDto): Promise<SegmentResultDto> {
    const result = await this.commands.execute<RecomputeSegmentCommand, Result<SegmentResult, DomainError>>(
      new RecomputeSegmentCommand(params.segmentId),
    );
    return SegmentResultDto.fromResult(unwrapOrThrow(result));
  }

  @Get('segments/:segmentId/members')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Miembros (los más recientes primero)' })
  @ApiOkResponse({ type: SegmentMemberListDto })
  async members(
    @Param() params: SegmentParamsDto,
    @Query() query: MembersQueryDto,
  ): Promise<SegmentMemberListDto> {
    const result = await this.queries.execute<
      ListSegmentMembersQuery,
      Result<{ items: SegmentMember[]; total: number }, DomainError>
    >(new ListSegmentMembersQuery(params.segmentId, query.q?.trim() || null, query.page, query.pageSize));
    const value = unwrapOrThrow(result);
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: value.total,
      items: value.items.map(SegmentMemberDto.fromMember),
    };
  }

  @Post('segments/:segmentId/members')
  @HttpCode(200)
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Agrega clientes con cuenta activa a un segmento estático, por correo' })
  @ApiOkResponse({ type: AddMembersResultDto })
  @ApiConflictResponse({ description: '`segments.not_static`' })
  @ApiUnprocessableEntityResponse({ description: '`segments.invalid_members`' })
  async addMembers(
    @Param() params: SegmentParamsDto,
    @Body() body: AddMembersDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<AddMembersResultDto> {
    const result = await this.commands.execute<
      AddSegmentMembersCommand,
      Result<AddMembersResult, DomainError>
    >(new AddSegmentMembersCommand(params.segmentId, body.emails, staff.userId));
    return AddMembersResultDto.from(unwrapOrThrow(result));
  }

  @Delete('segments/:segmentId/members/:customerId')
  @HttpCode(204)
  @RequirePermissions(WRITE)
  @ApiOperation({ summary: 'Quita a un cliente de un segmento estático' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: '`segments.member_not_found`' })
  async removeMember(@Param() params: MemberParamsDto): Promise<void> {
    unwrapOrThrow(
      await this.commands.execute<RemoveSegmentMemberCommand, Result<void, DomainError>>(
        new RemoveSegmentMemberCommand(params.segmentId, params.customerId),
      ),
    );
  }

  @Get('customers/:customerId/segmentation')
  @RequirePermissions(READ)
  @ApiOperation({ summary: 'Métricas, RFM y segmentos de un cliente' })
  @ApiOkResponse({ type: CustomerSegmentationDto })
  @ApiNotFoundResponse({ description: '`segments.customer_not_found`' })
  async customer(@Param() params: CustomerParamsDto): Promise<CustomerSegmentationDto> {
    const result = await this.queries.execute<
      GetCustomerSegmentationQuery,
      Result<CustomerSegmentation, DomainError>
    >(new GetCustomerSegmentationQuery(params.customerId));
    return CustomerSegmentationDto.from(unwrapOrThrow(result));
  }
}

/** Vercel Cron: métricas, RFM y miembros de los dinámicos. */
@ApiExcludeController()
@Controller('internal/segments')
export class SegmentsMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('run')
  async run(@Headers('authorization') authorization?: string): Promise<SegmentationRunDto> {
    const secret = this.config.cronSecret;
    const expected = Buffer.from(`Bearer ${secret ?? ''}`);
    const given = Buffer.from(authorization ?? '');
    if (secret === null || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return SegmentationRunDto.from(
      await this.commands.execute<RunSegmentationCommand, SegmentationRun>(new RunSegmentationCommand()),
    );
  }
}
