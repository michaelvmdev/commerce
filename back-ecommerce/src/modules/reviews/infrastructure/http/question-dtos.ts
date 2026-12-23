import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import {
  type BackofficeAnswerView,
  type BackofficeQuestionDetail,
  type BackofficeQuestionSummary,
  type CustomerQuestionView,
  PUBLIC_QUESTION_SORTS,
  type PublicAnswerView,
  type PublicQuestionSort,
  type PublicQuestionView,
} from '../../application/question-ports';
import { type ProductQuestionsPage } from '../../application/question-commands';
import { QUESTION_LIMITS, QUESTION_STATUSES, type QuestionStatus } from '../../domain/question';
import { REJECTION_CODES, type RejectionCode, REVIEW_LIMITS } from '../../domain/review';
import { VersionDto } from './review-dtos';

const nullable = (_o: object, value: unknown) => value !== null;
const toBoolean = ({ value }: { value: unknown }) => value === true || value === 'true';

// ─── Peticiones ──────────────────────────────────────────────────────────────

export class QuestionParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() questionId!: string;
}

export class AnswerParamsDto extends QuestionParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() answerId!: string;
}

export class AskQuestionDto {
  @ApiProperty({ example: '¿La talla M le queda a alguien de 1,70 m?', description: '10 a 500 caracteres' })
  @IsString()
  @MaxLength(QUESTION_LIMITS.body + 100)
  body!: string;
}

export class AnswerQuestionDto {
  @ApiProperty({ description: '2 a 2 000 caracteres' })
  @IsString()
  @MaxLength(QUESTION_LIMITS.answer + 100)
  body!: string;
}

export class StoreAnswerDto extends VersionDto {
  @ApiProperty({ description: 'Respuesta pública de la tienda (2 a 2 000 caracteres)' })
  @IsString()
  @MaxLength(QUESTION_LIMITS.answer + 100)
  body!: string;
}

export class RejectQuestionDto extends VersionDto {
  @ApiProperty({ enum: REJECTION_CODES, description: 'Motivo de la guía de contenido' })
  @IsIn(REJECTION_CODES)
  code!: RejectionCode;

  @ApiPropertyOptional({ nullable: true, description: 'Obligatoria con «other» (hasta 250)' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(REVIEW_LIMITS.rejectionNote + 100)
  note?: string | null;
}

export class PublicQuestionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: PUBLIC_QUESTION_SORTS,
    default: 'recent',
    description: '`answered` = las más respondidas primero',
  })
  @IsOptional()
  @IsIn(PUBLIC_QUESTION_SORTS)
  sort?: PublicQuestionSort;
}

export class BackofficeQuestionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: QUESTION_STATUSES })
  @IsOptional()
  @IsIn(QUESTION_STATUSES)
  status?: QuestionStatus;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() productId?: string;

  @ApiPropertyOptional({ description: 'Publicadas sin respuesta publicada' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  unanswered?: boolean;

  @ApiPropertyOptional({ description: 'Con respuestas de compradores por moderar' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  pendingAnswers?: boolean;

  @ApiPropertyOptional({ description: 'Texto de la pregunta, producto o correo' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

// ─── Respuestas ──────────────────────────────────────────────────────────────

export class PublicAnswerDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'Tienda' }) displayName!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ description: 'Respuesta de la tienda' }) isStore!: boolean;
  @ApiProperty({ description: 'Respuesta de alguien que compró y recibió el producto' })
  isVerifiedBuyer!: boolean;
  @ApiProperty() publishedAt!: Date;

  static from(view: PublicAnswerView): PublicAnswerDto {
    return { ...view };
  }
}

export class PublicQuestionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'Rosa H.' }) displayName!: string;
  @ApiProperty() body!: string;
  @ApiProperty() publishedAt!: Date;
  @ApiProperty({ type: [PublicAnswerDto], description: 'Primero la de la tienda' })
  answers!: PublicAnswerDto[];

  static from(view: PublicQuestionView): PublicQuestionDto {
    return { ...view, answers: view.answers.map(PublicAnswerDto.from) };
  }
}

export class ProductQuestionsDto extends PageMetaDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ enum: PUBLIC_QUESTION_SORTS }) sort!: PublicQuestionSort;
  @ApiProperty({ type: [PublicQuestionDto] }) items!: PublicQuestionDto[];

  static from(page: ProductQuestionsPage): ProductQuestionsDto {
    return {
      productId: page.productId,
      sort: page.sort,
      page: page.page,
      pageSize: page.pageSize,
      total: page.total,
      items: page.items.map(PublicQuestionDto.from),
    };
  }
}

export class CustomerQuestionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productTitle!: string;
  @ApiProperty() productSlug!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ enum: QUESTION_STATUSES }) status!: QuestionStatus;
  @ApiProperty({ nullable: true, type: String, description: 'Por qué no se publicó' })
  rejectionReason!: string | null;
  @ApiProperty({ nullable: true, type: Date }) publishedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() version!: number;
  @ApiProperty({ type: [PublicAnswerDto] }) answers!: PublicAnswerDto[];

  static from(view: CustomerQuestionView): CustomerQuestionDto {
    return { ...view, answers: view.answers.map(PublicAnswerDto.from) };
  }
}

export class BuyerAnswerResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['pending'], description: 'Se publica cuando la modera el personal' })
  status!: 'pending';
}

export class BackofficeQuestionSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productTitle!: string;
  @ApiProperty({ nullable: true, type: String }) customerEmail!: string | null;
  @ApiProperty() displayName!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ enum: QUESTION_STATUSES }) status!: QuestionStatus;
  @ApiProperty({ type: [String] }) flags!: string[];
  @ApiProperty() answersCount!: number;
  @ApiProperty({ description: 'Respuestas de compradores por moderar' }) pendingAnswers!: number;
  @ApiProperty() createdAt!: Date;
}

export class BackofficeQuestionListDto extends PageMetaDto {
  @ApiProperty({ type: [BackofficeQuestionSummaryDto] }) items!: BackofficeQuestionSummaryDto[];

  static from(
    result: { items: BackofficeQuestionSummary[]; total: number },
    query: { page: number; pageSize: number },
  ): BackofficeQuestionListDto {
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
      items: result.items.map((item) => ({ ...item, flags: [...item.flags] })),
    };
  }
}

export class BackofficeAnswerDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['staff', 'customer'] }) authorType!: 'staff' | 'customer';
  @ApiProperty({ format: 'uuid' }) authorId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty() body!: string;
  @ApiProperty() isVerifiedBuyer!: boolean;
  @ApiProperty({ enum: QUESTION_STATUSES }) status!: QuestionStatus;
  @ApiProperty({ type: [String] }) flags!: string[];
  @ApiProperty({ nullable: true, type: String }) rejectionReason!: string | null;
  @ApiProperty({ nullable: true, type: Date }) moderatedAt!: Date | null;
  @ApiProperty({ nullable: true, type: String }) moderatedByStaffId!: string | null;
  @ApiProperty({ nullable: true, type: Date }) publishedAt!: Date | null;
  @ApiProperty() createdAt!: Date;

  static from(view: BackofficeAnswerView): BackofficeAnswerDto {
    return { ...view, flags: [...view.flags] };
  }
}

export class BackofficeQuestionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productTitle!: string;
  @ApiProperty() productSlug!: string;
  @ApiProperty({ nullable: true, type: String }) customerId!: string | null;
  @ApiProperty({ nullable: true, type: String }) customerEmail!: string | null;
  @ApiProperty() displayName!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ enum: QUESTION_STATUSES }) status!: QuestionStatus;
  @ApiProperty({ type: [String] }) flags!: string[];
  @ApiProperty({ nullable: true, type: String }) rejectionReason!: string | null;
  @ApiProperty({ nullable: true, type: Date }) moderatedAt!: Date | null;
  @ApiProperty({ nullable: true, type: String }) moderatedByStaffId!: string | null;
  @ApiProperty({ nullable: true, type: Date }) publishedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() version!: number;
  @ApiProperty({ type: [BackofficeAnswerDto] }) answers!: BackofficeAnswerDto[];

  static from(view: BackofficeQuestionDetail): BackofficeQuestionDto {
    return { ...view, flags: [...view.flags], answers: view.answers.map(BackofficeAnswerDto.from) };
  }
}
