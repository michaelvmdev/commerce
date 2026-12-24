import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import {
  type RfmOverview,
  type SegmentationRun,
  type SegmentResult,
} from '../../application/segment-commands';
import {
  type AddMembersResult,
  type CustomerRef,
  type CustomerSegmentation,
  type SegmentMember,
  type SegmentSummary,
} from '../../application/ports';
import {
  type RawRules,
  SEGMENT_FIELD_NAMES,
  SEGMENT_LIMITS,
  SEGMENT_TYPES,
  type SegmentRules,
  type SegmentType,
} from '../../domain/segment';

const toBoolean = ({ value }: { value: unknown }) =>
  value === undefined ? undefined : value === true || value === 'true';
const nullable = (_o: object, value: unknown) => value !== null;

// ─── Peticiones ──────────────────────────────────────────────────────────────

export class SegmentConditionDto {
  @ApiProperty({ enum: SEGMENT_FIELD_NAMES, example: 'total_spent_cents' })
  @IsString()
  @MaxLength(60)
  field!: string;

  @ApiProperty({
    enum: ['gte', 'lte', 'eq', 'in', 'not_in'],
    description: 'Números: gte, lte, eq · listas (rfm_segment, customer_type): in, not_in · sí/no: eq',
  })
  @IsString()
  @MaxLength(10)
  op!: string;

  @ApiProperty({
    oneOf: [{ type: 'integer' }, { type: 'boolean' }, { type: 'array', items: { type: 'string' } }],
    example: 100000,
    description: 'Entero (céntimos o días), true/false o lista de valores, según el campo',
  })
  @Allow()
  value!: unknown;
}

export class SegmentRulesDto {
  @ApiProperty({ enum: ['all', 'any'], description: 'Cumplir todas o alguna de las condiciones' })
  @IsIn(['all', 'any'])
  match!: 'all' | 'any';

  @ApiProperty({ type: [SegmentConditionDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SEGMENT_LIMITS.conditions)
  @ValidateNested({ each: true })
  @Type(() => SegmentConditionDto)
  conditions!: SegmentConditionDto[];
}

export const rawRulesOf = (dto: SegmentRulesDto): RawRules => ({
  match: dto.match,
  conditions: dto.conditions.map((c) => ({ field: c.field, op: c.op, value: c.value })),
});

class SegmentDefinitionDto {
  @ApiProperty({ example: 'Clientes VIP' }) @IsString() @MaxLength(SEGMENT_LIMITS.name) name!: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'Gastaron más de S/ 1 000 en el año' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SEGMENT_LIMITS.description)
  description?: string | null;

  @ApiPropertyOptional({ type: SegmentRulesDto, nullable: true, description: 'Solo dinámicos' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsObject()
  @ValidateNested()
  @Type(() => SegmentRulesDto)
  rules?: SegmentRulesDto | null;
}

export class CreateSegmentDto extends SegmentDefinitionDto {
  @ApiProperty({ example: 'vip_2027', description: '3 a 60 letras minúsculas, dígitos o «_»; no cambia' })
  @IsString()
  @MaxLength(60)
  code!: string;

  @ApiProperty({ enum: SEGMENT_TYPES, description: 'No cambia después de crearlo' })
  @IsIn(SEGMENT_TYPES)
  type!: SegmentType;
}

export class UpdateSegmentDto extends SegmentDefinitionDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty() @IsBoolean() isActive!: boolean;
}

export class PreviewSegmentDto {
  @ApiProperty({ type: SegmentRulesDto })
  @IsObject()
  @ValidateNested()
  @Type(() => SegmentRulesDto)
  rules!: SegmentRulesDto;
}

export class AddMembersDto {
  @ApiProperty({
    type: [String],
    example: ['rosa@example.com'],
    description: 'Hasta 500 correos por llamada',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SEGMENT_LIMITS.membersPerCall)
  @IsString({ each: true })
  @MaxLength(254, { each: true })
  emails!: string[];
}

export class SegmentParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() segmentId!: string;
}

export class MemberParamsDto extends SegmentParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() customerId!: string;
}

export class CustomerParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() customerId!: string;
}

export class ListSegmentsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Código o nombre' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({ enum: SEGMENT_TYPES }) @IsOptional() @IsIn(SEGMENT_TYPES) type?: SegmentType;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  active?: boolean;
}

export class MembersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Correo o nombre' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

// ─── Respuestas ──────────────────────────────────────────────────────────────

export class SegmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ enum: SEGMENT_TYPES }) type!: SegmentType;
  @ApiProperty({ type: SegmentRulesDto, nullable: true }) rules!: SegmentRules | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() membersCount!: number;
  @ApiProperty({ nullable: true, type: Date }) lastComputedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
  @ApiProperty() version!: number;

  static from(s: SegmentSummary): SegmentDto {
    return {
      id: s.id,
      code: s.code,
      name: s.name,
      description: s.description,
      type: s.type,
      rules: s.rules,
      isActive: s.isActive,
      membersCount: s.membersCount,
      lastComputedAt: s.lastComputedAt,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      version: s.version,
    };
  }
}

export class MembershipRefreshDto {
  @ApiProperty() members!: number;
  @ApiProperty() added!: number;
  @ApiProperty() removed!: number;
}

export class SegmentResultDto extends SegmentDto {
  @ApiProperty({ type: MembershipRefreshDto, nullable: true, description: 'Si se recalcularon los miembros' })
  refresh!: MembershipRefreshDto | null;

  static fromResult(result: SegmentResult): SegmentResultDto {
    return { ...SegmentDto.from(result.segment), refresh: result.refresh };
  }
}

export class SegmentListDto extends PageMetaDto {
  @ApiProperty({ type: [SegmentDto] }) items!: SegmentDto[];
}

export class CustomerRefDto {
  @ApiProperty({ format: 'uuid' }) customerId!: string;
  @ApiProperty() email!: string;
  @ApiProperty() firstName!: string;
  @ApiProperty() lastName!: string;

  static from(c: CustomerRef): CustomerRefDto {
    return { customerId: c.customerId, email: c.email, firstName: c.firstName, lastName: c.lastName };
  }
}

export class PreviewResultDto {
  @ApiProperty({ description: 'Clientes activos con consentimiento de perfilamiento que cumplen hoy' })
  count!: number;
  @ApiProperty({ type: [CustomerRefDto] }) sample!: CustomerRefDto[];
}

export class SegmentMemberDto extends CustomerRefDto {
  @ApiProperty() addedAt!: Date;
  @ApiProperty({ nullable: true, type: String }) addedBy!: string | null;
  @ApiProperty({ nullable: true, type: String }) rfmSegment!: string | null;
  @ApiProperty() ordersCount!: number;
  @ApiProperty() totalSpentCents!: number;
  @ApiProperty({ nullable: true, type: Date }) lastOrderAt!: Date | null;

  static fromMember(m: SegmentMember): SegmentMemberDto {
    return {
      ...CustomerRefDto.from(m),
      addedAt: m.addedAt,
      addedBy: m.addedBy,
      rfmSegment: m.rfmSegment,
      ordersCount: m.ordersCount,
      totalSpentCents: m.totalSpentCents,
      lastOrderAt: m.lastOrderAt,
    };
  }
}

export class SegmentMemberListDto extends PageMetaDto {
  @ApiProperty({ type: [SegmentMemberDto] }) items!: SegmentMemberDto[];
}

export class AddMembersResultDto {
  @ApiProperty() added!: number;
  @ApiProperty() alreadyMembers!: number;
  @ApiProperty({ type: [String], description: 'Correos sin una cuenta activa' }) notFound!: string[];

  static from(r: AddMembersResult): AddMembersResultDto {
    return { added: r.added, alreadyMembers: r.alreadyMembers, notFound: [...r.notFound] };
  }
}

class RfmScoreDto {
  @ApiProperty({ minimum: 1, maximum: 5 }) recency!: number;
  @ApiProperty({ minimum: 1, maximum: 5 }) frequency!: number;
  @ApiProperty({ minimum: 1, maximum: 5 }) monetary!: number;
  @ApiProperty() segment!: string;
}

class CustomerMetricsDto {
  @ApiProperty() ordersCount!: number;
  @ApiProperty() ordersLast365Days!: number;
  @ApiProperty() totalSpentCents!: number;
  @ApiProperty() spentLast365DaysCents!: number;
  @ApiProperty() averageOrderValueCents!: number;
  @ApiProperty({ nullable: true, type: Date }) firstOrderAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) lastOrderAt!: Date | null;
  @ApiProperty() returnsCount!: number;
  @ApiProperty({ nullable: true, type: Number }) npsLastScore!: number | null;
  @ApiProperty({ type: RfmScoreDto, nullable: true }) rfm!: RfmScoreDto | null;
  @ApiProperty() computedAt!: Date;
}

class CustomerSegmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: SEGMENT_TYPES }) type!: SegmentType;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() addedAt!: Date;
}

export class CustomerSegmentationDto {
  @ApiProperty({ format: 'uuid' }) customerId!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ description: 'Último consentimiento de perfilamiento otorgado' }) profilingConsent!: boolean;
  @ApiProperty({ type: CustomerMetricsDto, nullable: true }) metrics!: CustomerMetricsDto | null;
  @ApiProperty({ type: [CustomerSegmentDto] }) segments!: CustomerSegmentDto[];

  static from(c: CustomerSegmentation): CustomerSegmentationDto {
    return {
      customerId: c.customerId,
      email: c.email,
      profilingConsent: c.profilingConsent,
      metrics:
        c.metrics === null
          ? null
          : { ...c.metrics, rfm: c.metrics.rfm === null ? null : { ...c.metrics.rfm } },
      segments: c.segments.map((s) => ({ ...s })),
    };
  }
}

class RfmSegmentDto {
  @ApiProperty() segment!: string;
  @ApiProperty() name!: string;
  @ApiProperty() action!: string;
  @ApiProperty() customers!: number;
  @ApiProperty() totalSpentCents!: number;
}

export class RfmOverviewDto {
  @ApiProperty({ nullable: true, type: Date, description: 'Última corrida de las métricas' })
  computedAt!: Date | null;
  @ApiProperty({ description: 'Clientes con RFM (alguna compra pagada)' }) ranked!: number;
  @ApiProperty({ type: [RfmSegmentDto] }) segments!: RfmSegmentDto[];

  static from(o: RfmOverview): RfmOverviewDto {
    return { computedAt: o.computedAt, ranked: o.ranked, segments: o.segments.map((s) => ({ ...s })) };
  }
}

export class SegmentationRunDto {
  @ApiProperty() customers!: number;
  @ApiProperty() ranked!: number;
  @ApiProperty() segments!: number;
  @ApiProperty() failed!: number;

  static from(r: SegmentationRun): SegmentationRunDto {
    return { ...r };
  }
}
