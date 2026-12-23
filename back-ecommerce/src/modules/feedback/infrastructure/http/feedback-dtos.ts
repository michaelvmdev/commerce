import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import {
  type PublicSurveyView,
  type SurveyAnswerResult,
  type SurveyMetrics,
} from '../../application/feedback-commands';
import {
  type FollowUpSummary,
  type FollowUpView,
  type ResponseDetail,
  type ResponseSummary,
} from '../../application/ports';
import { type SurveyScore } from '../../domain/metrics';
import { SURVEY_LIMITS, SURVEY_TYPES, type SurveyProps, type SurveyType } from '../../domain/survey';
import { COMMENT_MAX, FEEDBACK_THEMES, NOTE_LIMITS } from '../../domain/survey-response';

const nullable = (_o: object, value: unknown) => value !== null;
const toBoolean = ({ value }: { value: unknown }) => value === true || value === 'true';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const NPS_CATEGORIES = ['promoter', 'passive', 'detractor'] as const;
const FOLLOW_UP_STATUSES = ['open', 'resolved'] as const;

// ─── Peticiones ──────────────────────────────────────────────────────────────

export class SurveyTokenParamsDto {
  @ApiProperty({ description: 'Token del enlace del correo' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{20,100}$/)
  token!: string;
}

export class SurveyCodeParamsDto {
  @ApiProperty({ example: 'nps_post_delivery' }) @IsString() @MaxLength(60) code!: string;
}

export class ResponseParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() responseId!: string;
}

export class FollowUpParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() followUpId!: string;
}

export class AnswerSurveyDto {
  @ApiProperty({ example: 9, description: 'NPS 0–10, CSAT 1–5, CES 1–7' }) @IsInt() score!: number;

  @ApiPropertyOptional({ nullable: true, maxLength: COMMENT_MAX })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(COMMENT_MAX + 100)
  comment?: string | null;
}

export class SurveyDefinitionDto {
  @ApiProperty({ example: 'NPS después de la entrega' })
  @IsString()
  @MaxLength(SURVEY_LIMITS.name + 50)
  name!: string;

  @ApiProperty({ example: 7, description: 'Días tras la última entrega del pedido' })
  @IsInt()
  delayDays!: number;

  @ApiPropertyOptional({
    nullable: true,
    example: 90,
    description: 'No volver a invitar al mismo correo a una encuesta del mismo tipo antes de N días',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsInt()
  frequencyDays?: number | null;

  @ApiProperty({ example: 'Del 0 al 10, ¿qué tan probable es que nos recomiendes a un amigo o familiar?' })
  @IsString()
  @MaxLength(SURVEY_LIMITS.question + 50)
  question!: string;

  @ApiPropertyOptional({ nullable: true, example: '¿Cuál es la principal razón de tu puntaje?' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(SURVEY_LIMITS.question + 50)
  commentQuestion?: string | null;
}

export class CreateSurveyDto extends SurveyDefinitionDto {
  @ApiProperty({ example: 'csat_post_delivery' }) @IsString() @MaxLength(60) code!: string;
  @ApiProperty({ enum: SURVEY_TYPES }) @IsIn(SURVEY_TYPES) type!: SurveyType;
}

export class UpdateSurveyDto extends SurveyDefinitionDto {
  @ApiProperty({ description: 'Versión que se vio (409 si cambió)' }) @IsInt() @Min(0) version!: number;
  @ApiProperty() @IsBoolean() isActive!: boolean;
}

export class MetricsQueryDto {
  @ApiPropertyOptional({ example: '2027-01-01', description: 'Fecha de Lima (por defecto, hace 90 días)' })
  @IsOptional()
  @Matches(ISO_DATE)
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ example: '2027-03-31', description: 'Fecha de Lima, inclusive (por defecto, hoy)' })
  @IsOptional()
  @Matches(ISO_DATE)
  @IsISO8601({ strict: true })
  to?: string;
}

export class ResponsesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: 'nps_post_delivery' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  survey?: string;

  @ApiPropertyOptional({ enum: NPS_CATEGORIES })
  @IsOptional()
  @IsIn(NPS_CATEGORIES)
  category?: (typeof NPS_CATEGORIES)[number];

  @ApiPropertyOptional({ description: 'Solo detractores e insatisfechos' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  needsFollowUp?: boolean;

  @ApiPropertyOptional({ description: 'Solo con comentario' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  withComment?: boolean;

  @ApiPropertyOptional({ enum: FEEDBACK_THEMES }) @IsOptional() @IsIn(FEEDBACK_THEMES) theme?: string;

  @ApiPropertyOptional({ example: '2027-01-01' })
  @IsOptional()
  @Matches(ISO_DATE)
  @IsISO8601({ strict: true })
  from?: string;
  @ApiPropertyOptional({ example: '2027-01-31' })
  @IsOptional()
  @Matches(ISO_DATE)
  @IsISO8601({ strict: true })
  to?: string;
}

export class ThemesDto {
  @ApiProperty({ enum: FEEDBACK_THEMES, isArray: true })
  @IsString({ each: true })
  @ArrayMaxSize(FEEDBACK_THEMES.length)
  themes!: string[];
}

export class FollowUpsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: FOLLOW_UP_STATUSES })
  @IsOptional()
  @IsIn(FOLLOW_UP_STATUSES)
  status?: (typeof FOLLOW_UP_STATUSES)[number];

  @ApiPropertyOptional({ description: 'Abiertos con el plazo de 48 h vencido' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  overdue?: boolean;

  @ApiPropertyOptional({ description: 'Solo los míos' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  mine?: boolean;
}

export class AssignFollowUpDto {
  @ApiProperty({ description: 'Versión que se vio (409 si cambió)' }) @IsInt() @Min(0) version!: number;
  @ApiProperty({ description: 'true: lo tomo yo · false: lo dejo sin responsable' })
  @IsBoolean()
  assignToMe!: boolean;
}

export class ResolveFollowUpDto {
  @ApiProperty({ description: 'Versión que se vio (409 si cambió)' }) @IsInt() @Min(0) version!: number;

  @ApiProperty({ description: `Qué se hizo (${NOTE_LIMITS.min} a ${NOTE_LIMITS.max} caracteres)` })
  @IsString()
  @MaxLength(NOTE_LIMITS.max + 100)
  note!: string;
}

// ─── Respuestas ──────────────────────────────────────────────────────────────

class ScaleDto {
  @ApiProperty() min!: number;
  @ApiProperty() max!: number;
}

export class PublicSurveyDto {
  @ApiProperty({ enum: SURVEY_TYPES }) type!: SurveyType;
  @ApiProperty() name!: string;
  @ApiProperty() question!: string;
  @ApiProperty({ nullable: true, type: String }) commentQuestion!: string | null;
  @ApiProperty({ type: ScaleDto }) scale!: ScaleDto;
  @ApiProperty({ enum: ['open', 'answered', 'expired'] }) status!: 'open' | 'answered' | 'expired';
  @ApiProperty() expiresAt!: Date;

  static from(view: PublicSurveyView): PublicSurveyDto {
    return { ...view, scale: { ...view.scale } };
  }
}

export class SurveyAnswerResultDto {
  @ApiProperty({ enum: NPS_CATEGORIES, nullable: true }) npsCategory!: string | null;
  @ApiProperty({ enum: ['review', 'none'], description: '`review`: invitar a dejar una reseña' })
  nextStep!: 'review' | 'none';

  static from(result: SurveyAnswerResult): SurveyAnswerResultDto {
    return { ...result };
  }
}

export class SurveyDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: SURVEY_TYPES }) type!: SurveyType;
  @ApiProperty() name!: string;
  @ApiProperty() delayDays!: number;
  @ApiProperty({ nullable: true, type: Number }) frequencyDays!: number | null;
  @ApiProperty() question!: string;
  @ApiProperty({ nullable: true, type: String }) commentQuestion!: string | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() version!: number;

  static from(props: SurveyProps): SurveyDto {
    return { ...props };
  }
}

class SurveyScoreDto {
  @ApiProperty() responses!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'NPS (−100 a 100), CSAT % de 4–5, CES % de 5–7' })
  score!: number | null;
  @ApiProperty({ nullable: true, type: Number }) average!: number | null;
  @ApiProperty({ nullable: true, type: Number }) promoters!: number | null;
  @ApiProperty({ nullable: true, type: Number }) passives!: number | null;
  @ApiProperty({ nullable: true, type: Number }) detractors!: number | null;
}

class MonthScoreDto extends SurveyScoreDto {
  @ApiProperty({ example: '2027-01' }) month!: string;
}

class ThemeCountDto {
  @ApiProperty({ enum: FEEDBACK_THEMES }) theme!: string;
  @ApiProperty() count!: number;
}

export class SurveyMetricsDto {
  @ApiProperty() code!: string;
  @ApiProperty({ enum: SURVEY_TYPES }) type!: SurveyType;
  @ApiProperty() from!: Date;
  @ApiProperty() to!: Date;
  @ApiProperty() invitations!: number;
  @ApiProperty({ nullable: true, type: Number, description: '% de respuestas sobre lo enviado' })
  responseRate!: number | null;
  @ApiProperty({ type: SurveyScoreDto }) total!: SurveyScoreDto;
  @ApiProperty({ type: [MonthScoreDto] }) months!: MonthScoreDto[];
  @ApiProperty({ type: [ThemeCountDto] }) themes!: ThemeCountDto[];

  static from(metrics: SurveyMetrics): SurveyMetricsDto {
    const score = (s: SurveyScore): SurveyScoreDto => ({ ...s });
    return {
      ...metrics,
      total: score(metrics.total),
      months: metrics.months.map((m) => ({ ...score(m), month: m.month })),
      themes: metrics.themes.map((t) => ({ ...t })),
    };
  }
}

export class ResponseSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() surveyCode!: string;
  @ApiProperty({ enum: SURVEY_TYPES }) surveyType!: SurveyType;
  @ApiProperty() score!: number;
  @ApiProperty({ enum: NPS_CATEGORIES, nullable: true }) npsCategory!: string | null;
  @ApiProperty({ nullable: true, type: String }) comment!: string | null;
  @ApiProperty({ type: [String] }) themes!: string[];
  @ApiProperty() email!: string;
  @ApiProperty({ nullable: true, type: String }) customerId!: string | null;
  @ApiProperty({ nullable: true, type: Number }) orderNumber!: number | null;
  @ApiProperty({ enum: FOLLOW_UP_STATUSES, nullable: true }) followUpStatus!: string | null;
  @ApiProperty() respondedAt!: Date;

  static from(view: ResponseSummary): ResponseSummaryDto {
    return { ...view, themes: [...view.themes] };
  }
}

export class ResponseListDto extends PageMetaDto {
  @ApiProperty({ type: [ResponseSummaryDto] }) items!: ResponseSummaryDto[];
}

export class FollowUpDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: FOLLOW_UP_STATUSES }) status!: string;
  @ApiProperty({ nullable: true, type: String }) assignedToStaffId!: string | null;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ nullable: true, type: Date }) dueAt!: Date | null;
  @ApiProperty() overdue!: boolean;
  @ApiProperty({ nullable: true, type: Date }) resolvedAt!: Date | null;
  @ApiProperty({ nullable: true, type: String }) resolvedByStaffId!: string | null;
  @ApiProperty() version!: number;

  static from(view: FollowUpView): FollowUpDto {
    return { ...view };
  }
}

export class ResponseDetailDto extends ResponseSummaryDto {
  @ApiProperty() surveyName!: string;
  @ApiProperty() question!: string;
  @ApiProperty({ nullable: true, type: String }) commentQuestion!: string | null;
  @ApiProperty({ nullable: true, type: String }) customerName!: string | null;
  @ApiProperty({ nullable: true, type: String }) orderId!: string | null;
  @ApiProperty({ type: FollowUpDto, nullable: true }) followUp!: FollowUpDto | null;

  static fromDetail(view: ResponseDetail): ResponseDetailDto {
    return {
      ...ResponseSummaryDto.from(view),
      surveyName: view.surveyName,
      question: view.question,
      commentQuestion: view.commentQuestion,
      customerName: view.customerName,
      orderId: view.orderId,
      followUp: view.followUp === null ? null : FollowUpDto.from(view.followUp),
    };
  }
}

export class FollowUpSummaryDto extends FollowUpDto {
  @ApiProperty({ format: 'uuid' }) responseId!: string;
  @ApiProperty() surveyCode!: string;
  @ApiProperty() score!: number;
  @ApiProperty({ nullable: true, type: String }) comment!: string | null;
  @ApiProperty() email!: string;
  @ApiProperty({ nullable: true, type: Number }) orderNumber!: number | null;
  @ApiProperty() respondedAt!: Date;

  static fromSummary(view: FollowUpSummary): FollowUpSummaryDto {
    return { ...view };
  }
}

export class FollowUpListDto extends PageMetaDto {
  @ApiProperty({ type: [FollowUpSummaryDto] }) items!: FollowUpSummaryDto[];
}

export class FollowUpResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: FOLLOW_UP_STATUSES }) status!: string;
  @ApiProperty() version!: number;
}

export class ThemesResultDto {
  @ApiProperty({ enum: FEEDBACK_THEMES, isArray: true }) themes!: string[];
}

export class InvitationsRunDto {
  @ApiProperty() surveys!: number;
  @ApiProperty() candidates!: number;
  @ApiProperty() sent!: number;
  @ApiProperty() skipped!: number;
  @ApiProperty() failed!: number;
}

/** Fecha de Lima `AAAA-MM-DD` → primer o último instante del día (Lima es UTC−5 sin horario de verano). */
export function limaDayBounds(date: string, edge: 'start' | 'end'): Date {
  const start = new Date(`${date}T05:00:00.000Z`);
  return edge === 'start' ? start : new Date(start.getTime() + 86_400_000 - 1);
}
