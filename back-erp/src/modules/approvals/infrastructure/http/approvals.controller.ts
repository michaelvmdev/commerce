import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { APPROVAL_DOCUMENT_TYPE_PATTERN } from '@commerce/contracts';
import { type DomainError, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  type ApprovalRef,
  CancelApprovalCommand,
  CreateApprovalPolicyCommand,
  DecideApprovalCommand,
  type PolicyRef,
  UpdateApprovalPolicyCommand,
} from '../../application/approval-commands';
import {
  type ApprovalPolicyView,
  type ApprovalRequestDetailView,
  type ApprovalRequestSummaryView,
  DECIDE_PERMISSION,
  GetApprovalRequestQuery,
  ListApprovalPoliciesQuery,
  ListApprovalRequestsQuery,
  type Page,
  type RequestScope,
} from '../../application/queries';
import { type ApprovalPolicyInput } from '../../domain/approval-policy';

const STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
const SYSTEMS = ['erp', 'ecommerce'] as const;
const SCOPES = ['all', 'to_decide'] as const;
const ROLE_CODE = /^[a-z][a-z_]{1,39}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const POLICIES_PERMISSION = 'erp:settings.manage';

// ─── Solicitudes ─────────────────────────────────────────────────────────────

class ListRequestsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: SCOPES,
    default: 'all',
    description: '`to_decide` = mi bandeja: pendientes que puedo decidir ahora (las más antiguas primero)',
  })
  @IsOptional()
  @IsIn(SCOPES)
  scope?: (typeof SCOPES)[number];

  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: (typeof STATUSES)[number];
  @ApiPropertyOptional({ enum: SYSTEMS }) @IsOptional() @IsIn(SYSTEMS) system?: (typeof SYSTEMS)[number];

  @ApiPropertyOptional({ example: 'ecommerce_promotion' })
  @IsOptional()
  @Matches(APPROVAL_DOCUMENT_TYPE_PATTERN)
  documentType?: string;
}

class MyRequestsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: (typeof STATUSES)[number];
}

class IdParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

class ApproveRequestDto {
  @ApiProperty({ description: 'Versión de la solicitud que viste' }) @IsInt() @Min(0) version!: number;
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @IsString() @MaxLength(1000) comment?: string;
}

class RejectRequestDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty({ maxLength: 1000, description: 'Motivo (obligatorio)' })
  @IsString()
  @MaxLength(1000)
  comment!: string;
}

class CancelRequestDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @IsString() @MaxLength(1000) reason?: string;
}

class StaffRefDto {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() name!: string;
}

class ApprovalRefResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty() version!: number;
}

class RequestSummaryResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: SYSTEMS }) system!: string;
  @ApiProperty() documentType!: string;
  @ApiProperty() documentId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ nullable: true, type: Number }) amountCents!: number | null;
  @ApiProperty({ nullable: true, type: String }) currency!: string | null;
  @ApiProperty({ nullable: true, type: Number }) discountPercent!: number | null;
  @ApiProperty({ enum: STATUSES }) status!: string;
  @ApiProperty() currentLevel!: number;
  @ApiProperty() levelCount!: number;
  @ApiProperty({ type: StaffRefDto }) requestedBy!: StaffRefDto;
  @ApiProperty() requestedAt!: Date;
  @ApiProperty({ nullable: true, type: Date }) decidedAt!: Date | null;
}

class RequestPageResponseDto extends PageMetaDto {
  @ApiProperty({ type: [RequestSummaryResponseDto] }) items!: RequestSummaryResponseDto[];
}

class SummaryLineDto {
  @ApiProperty() label!: string;
  @ApiProperty() value!: string;
}

class LevelDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(5) level!: number;

  @ApiProperty({ type: [String], example: ['manager', 'admin'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @Matches(ROLE_CODE, { each: true, message: 'código de rol inválido' })
  roles!: string[];
}

class DecisionResponseDto {
  @ApiProperty() level!: number;
  @ApiProperty({ type: StaffRefDto }) decidedBy!: StaffRefDto;
  @ApiProperty({ enum: ['approved', 'rejected'] }) decision!: string;
  @ApiProperty({ nullable: true, type: String }) comment!: string | null;
  @ApiProperty() decidedAt!: Date;
}

class PolicyRefDto {
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) id!: string | null;
  @ApiProperty() name!: string;
}

class RequestDetailResponseDto extends RequestSummaryResponseDto {
  @ApiProperty({ nullable: true, type: Number }) documentVersion!: number | null;
  @ApiProperty({ type: [SummaryLineDto] }) summary!: SummaryLineDto[];
  @ApiProperty({ type: PolicyRefDto, nullable: true }) policy!: PolicyRefDto | null;
  @ApiProperty({ type: [LevelDto] }) levels!: LevelDto[];
  @ApiProperty() requires2fa!: boolean;
  @ApiProperty({ type: [DecisionResponseDto] }) decisions!: DecisionResponseDto[];
  @ApiProperty({ nullable: true, type: String }) cancelReason!: string | null;
  @ApiProperty({ description: 'Se aprobó sola: ninguna política la exigía' }) automatic!: boolean;
  @ApiProperty({ description: 'Puedo decidir el nivel pendiente' }) canDecide!: boolean;
  @ApiProperty() version!: number;
}

/**
 * Motor común de aprobaciones (doc 17 §3.7). La bandeja (`scope=to_decide`) y las decisiones
 * exigen `erp:approvals.decide` (y además un rol del nivel pendiente); `GET /approvals/mine`
 * y retirar una solicitud propia, solo la sesión.
 */
@ApiTags('approvals')
@Controller('approvals')
@StaffAuth()
export class ApprovalRequestsController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get('requests')
  @RequirePermissions(DECIDE_PERMISSION)
  @ApiOkResponse({ type: RequestPageResponseDto })
  list(
    @Query() query: ListRequestsQueryDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<Page<ApprovalRequestSummaryView>> {
    const scope: RequestScope = query.scope ?? 'all';
    return this.queryBus.execute(
      new ListApprovalRequestsQuery(scope, staff, {
        status: query.status,
        system: query.system,
        documentType: query.documentType,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
  }

  @Get('mine')
  @ApiOkResponse({ type: RequestPageResponseDto, description: 'Solicitudes que pedí yo' })
  mine(
    @Query() query: MyRequestsQueryDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<Page<ApprovalRequestSummaryView>> {
    return this.queryBus.execute(
      new ListApprovalRequestsQuery('mine', staff, {
        status: query.status,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
  }

  @Get('requests/:id')
  @ApiOkResponse({ type: RequestDetailResponseDto })
  async get(
    @Param() params: IdParamsDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ApprovalRequestDetailView> {
    return unwrapOrThrow(
      await this.queryBus.execute<GetApprovalRequestQuery, Result<ApprovalRequestDetailView, DomainError>>(
        new GetApprovalRequestQuery(params.id, staff),
      ),
    );
  }

  @Post('requests/:id/approve')
  @HttpCode(200)
  @RequirePermissions(DECIDE_PERMISSION)
  @ApiOkResponse({ type: ApprovalRefResponseDto })
  approve(
    @Param() params: IdParamsDto,
    @Body() body: ApproveRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ApprovalRef> {
    return this.decide(
      new DecideApprovalCommand(params.id, body.version, 'approved', body.comment ?? null, staff),
    );
  }

  @Post('requests/:id/reject')
  @HttpCode(200)
  @RequirePermissions(DECIDE_PERMISSION)
  @ApiOkResponse({ type: ApprovalRefResponseDto })
  reject(
    @Param() params: IdParamsDto,
    @Body() body: RejectRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ApprovalRef> {
    return this.decide(new DecideApprovalCommand(params.id, body.version, 'rejected', body.comment, staff));
  }

  @Post('requests/:id/cancel')
  @HttpCode(200)
  @ApiOkResponse({ type: ApprovalRefResponseDto, description: 'Solo quien la pidió (solicitudes del ERP)' })
  async cancel(
    @Param() params: IdParamsDto,
    @Body() body: CancelRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ApprovalRef> {
    return unwrapOrThrow(
      await this.commandBus.execute<CancelApprovalCommand, Result<ApprovalRef, DomainError>>(
        new CancelApprovalCommand(params.id, body.version, body.reason ?? null, staff),
      ),
    );
  }

  private async decide(command: DecideApprovalCommand): Promise<ApprovalRef> {
    return unwrapOrThrow(
      await this.commandBus.execute<DecideApprovalCommand, Result<ApprovalRef, DomainError>>(command),
    );
  }
}

// ─── Políticas ───────────────────────────────────────────────────────────────

class ConditionsDto {
  @ApiPropertyOptional({ description: 'Monto desde (incluido), céntimos' })
  @IsOptional()
  @IsInt()
  @Min(0)
  minAmountCents?: number;

  @ApiPropertyOptional({ description: 'Monto hasta (incluido), céntimos' })
  @IsOptional()
  @IsInt()
  @Min(0)
  maxAmountCents?: number;

  @ApiPropertyOptional({ description: 'Descuento desde (incluido), %' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  minDiscountPercent?: number;
}

class PolicyBodyDto {
  @ApiProperty({ example: 'Promoción con descuento desde 30 %' }) @IsString() @MaxLength(160) name!: string;

  @ApiProperty({ type: ConditionsDto })
  @ValidateNested()
  @Type(() => ConditionsDto)
  conditions!: ConditionsDto;

  @ApiProperty({ type: [LevelDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => LevelDto)
  levels!: LevelDto[];

  @ApiProperty() @IsBoolean() requires2fa!: boolean;
  @ApiProperty({ default: 0 }) @IsInt() @Min(-1000) @Max(1000) priority!: number;
  @ApiProperty() @IsBoolean() isActive!: boolean;

  @ApiProperty({ nullable: true, type: String, example: '2027-01-01' })
  @IsOptional()
  @Matches(ISO_DATE)
  validFrom!: string | null;

  @ApiProperty({ nullable: true, type: String })
  @IsOptional()
  @Matches(ISO_DATE)
  validTo!: string | null;

  toInput(): ApprovalPolicyInput {
    const { minAmountCents, maxAmountCents, minDiscountPercent } = this.conditions;
    return {
      name: this.name,
      conditions: {
        ...(minAmountCents === undefined ? {} : { minAmountCents }),
        ...(maxAmountCents === undefined ? {} : { maxAmountCents }),
        ...(minDiscountPercent === undefined ? {} : { minDiscountPercent }),
      },
      levels: this.levels.map((level) => ({ level: level.level, roles: level.roles })),
      requires2fa: this.requires2fa,
      priority: this.priority,
      isActive: this.isActive,
      validFrom: this.validFrom ?? null,
      validTo: this.validTo ?? null,
    };
  }
}

class CreatePolicyDto extends PolicyBodyDto {
  @ApiProperty({ example: 'ecommerce_promotion', description: 'Fijo tras crearla' })
  @Matches(APPROVAL_DOCUMENT_TYPE_PATTERN)
  documentType!: string;
}

class UpdatePolicyDto extends PolicyBodyDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
}

class PoliciesQueryDto {
  @ApiPropertyOptional() @IsOptional() @Matches(APPROVAL_DOCUMENT_TYPE_PATTERN) documentType?: string;
}

class PolicyResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() documentType!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: ConditionsDto }) conditions!: ConditionsDto;
  @ApiProperty({ type: [LevelDto] }) levels!: LevelDto[];
  @ApiProperty() requires2fa!: boolean;
  @ApiProperty() priority!: number;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ nullable: true, type: String }) validFrom!: string | null;
  @ApiProperty({ nullable: true, type: String }) validTo!: string | null;
  @ApiProperty() version!: number;
}

class PolicyRefResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
}

/**
 * Políticas de aprobación (`erp:settings.manage`). Las de documentos del e-commerce
 * (`ecommerce_*`) se publican a la tienda con `ApprovalPoliciesChanged`.
 */
@ApiTags('approvals')
@Controller('approvals/policies')
@StaffAuth()
@RequirePermissions(POLICIES_PERMISSION)
export class ApprovalPoliciesController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get()
  @ApiOkResponse({ type: [PolicyResponseDto] })
  list(@Query() query: PoliciesQueryDto): Promise<ApprovalPolicyView[]> {
    return this.queryBus.execute(new ListApprovalPoliciesQuery(query.documentType));
  }

  @Post()
  @ApiCreatedResponse({ type: PolicyRefResponseDto })
  async create(@Body() body: CreatePolicyDto): Promise<PolicyRef> {
    return unwrapOrThrow(
      await this.commandBus.execute<CreateApprovalPolicyCommand, Result<PolicyRef, DomainError>>(
        new CreateApprovalPolicyCommand(body.documentType, body.toInput()),
      ),
    );
  }

  @Put(':id')
  @ApiOkResponse({ type: PolicyRefResponseDto })
  async update(@Param() params: IdParamsDto, @Body() body: UpdatePolicyDto): Promise<PolicyRef> {
    return unwrapOrThrow(
      await this.commandBus.execute<UpdateApprovalPolicyCommand, Result<PolicyRef, DomainError>>(
        new UpdateApprovalPolicyCommand(params.id, body.version, body.toInput()),
      ),
    );
  }
}
