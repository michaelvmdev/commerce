import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import {
  type BackofficeReviewDetail,
  type BackofficeReviewSummary,
  type CustomerReviewView,
  PUBLIC_REVIEW_SORTS,
  type PublicReviewSort,
  type PublicReviewView,
  type RatingSettingsRow,
  type ReviewableProduct,
} from '../../application/ports';
import { type ProductReviewsPage, type RatingSettingsOverview } from '../../application/review-commands';
import { type RatingSummary } from '../../domain/rating';
import {
  REJECTION_CODES,
  type RejectionCode,
  REPORT_REASONS,
  REVIEW_ASPECTS,
  REVIEW_FITS,
  REVIEW_LIMITS,
  REVIEW_STATUSES,
  type ReviewProps,
  type ReviewStatus,
} from '../../domain/review';

const nullable = (_o: object, value: unknown) => value !== null;
const toBoolean = ({ value }: { value: unknown }) => value === true || value === 'true';

// ─── Peticiones ──────────────────────────────────────────────────────────────

export class ReviewParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() reviewId!: string;
}

export class ProductSlugParamsDto {
  @ApiProperty({ example: 'polo-nino-algodon' }) @IsString() @MaxLength(200) slug!: string;
}

export class RatingScopeParamsDto {
  @ApiProperty({ example: 'global', description: '`global` o el id de una categoría' })
  @IsString()
  @MaxLength(60)
  scope!: string;
}

class AspectRatingDto {
  @ApiProperty({ enum: REVIEW_ASPECTS }) @IsIn(REVIEW_ASPECTS) aspect!: string;
  @ApiProperty({ minimum: 1, maximum: 5 }) @IsInt() @Min(1) @Max(5) rating!: number;
}

/** Contenido de la reseña; el dominio valida longitudes y combina los problemas en un 422. */
export class ReviewContentDto {
  @ApiProperty({ minimum: 1, maximum: 5, example: 5 }) @IsInt() rating!: number;

  @ApiPropertyOptional({ nullable: true, maxLength: REVIEW_LIMITS.title, example: 'Muy buena tela' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(REVIEW_LIMITS.title + 100)
  title?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: `De ${REVIEW_LIMITS.bodyMin} a ${REVIEW_LIMITS.body} caracteres`,
    example: 'El polo es suave y no se encogió después de varias lavadas.',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(REVIEW_LIMITS.body + 100)
  body?: string | null;

  @ApiPropertyOptional({ nullable: true, enum: REVIEW_FITS, description: 'Ajuste de talla' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(20)
  fit?: string | null;

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf(nullable) @IsBoolean() wouldRecommend?:
    boolean | null;

  @ApiPropertyOptional({ type: [AspectRatingDto] })
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => AspectRatingDto)
  @ArrayMaxSize(REVIEW_ASPECTS.length)
  aspects?: AspectRatingDto[];
}

export class WriteReviewDto extends ReviewContentDto {
  @ApiProperty({ format: 'uuid', description: 'Producto entregado (de `GET …/reviews/pending`)' })
  @IsUUID()
  productId!: string;
}

export class EditReviewDto extends ReviewContentDto {
  @ApiProperty({ description: 'Versión que se vio (409 si cambió)' }) @IsInt() @Min(0) version!: number;
}

export class VersionQueryDto {
  @ApiProperty({ description: 'Versión que se vio (409 si cambió)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

export class VersionDto {
  @ApiProperty({ description: 'Versión que se vio (409 si cambió)' }) @IsInt() @Min(0) version!: number;
}

export class VoteDto {
  @ApiProperty({ description: '¿Te fue útil?' }) @IsBoolean() helpful!: boolean;
}

export class ReportReviewDto {
  @ApiProperty({ enum: REPORT_REASONS }) @IsString() @MaxLength(20) reason!: string;

  @ApiPropertyOptional({ nullable: true, description: 'Obligatorio con «other»' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(REVIEW_LIMITS.reportDetails + 100)
  details?: string | null;
}

export class PublicReviewsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: PUBLIC_REVIEW_SORTS, default: 'helpful' })
  @IsOptional()
  @IsIn(PUBLIC_REVIEW_SORTS)
  sort?: PublicReviewSort;

  @ApiPropertyOptional({ minimum: 1, maximum: 5, description: 'Solo las de esas estrellas' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;
}

export class BackofficeReviewsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: REVIEW_STATUSES }) @IsOptional() @IsIn(REVIEW_STATUSES) status?: ReviewStatus;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() productId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional({ description: 'Solo con reportes abiertos' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  reported?: boolean;

  @ApiPropertyOptional({ description: 'Solo con marcas de los filtros automáticos' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  flagged?: boolean;

  @ApiPropertyOptional({ description: 'Texto de la reseña, producto o correo del autor' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class RejectReviewDto extends VersionDto {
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

export class RespondReviewDto extends VersionDto {
  @ApiProperty({ description: 'Respuesta pública (2 a 2 000 caracteres)' })
  @IsString()
  @MaxLength(REVIEW_LIMITS.response + 100)
  body!: string;
}

export class RatingSettingsDto {
  @ApiProperty({ example: 4.2, minimum: 1, maximum: 5, description: '`m`: promedio de referencia' })
  @IsNumber({ maxDecimalPlaces: 2 })
  meanRating!: number;

  @ApiProperty({ example: 10, minimum: 0, description: '`C`: peso de confianza (cantidad de reseñas)' })
  @IsInt()
  confidenceWeight!: number;
}

// ─── Respuestas ──────────────────────────────────────────────────────────────

class AspectDto {
  @ApiProperty({ enum: REVIEW_ASPECTS }) aspect!: string;
  @ApiProperty() rating!: number;
}

class ResponseDto {
  @ApiProperty() body!: string;
  @ApiProperty() at!: Date;
}

class HistogramDto {
  @ApiProperty() '1'!: number;
  @ApiProperty() '2'!: number;
  @ApiProperty() '3'!: number;
  @ApiProperty() '4'!: number;
  @ApiProperty() '5'!: number;
}

class FitSummaryDto {
  @ApiProperty() small!: number;
  @ApiProperty() trueToSize!: number;
  @ApiProperty() large!: number;
  @ApiProperty({ enum: REVIEW_FITS, nullable: true, type: String, description: 'Lo que dice la mayoría' })
  verdict!: string | null;
}

export class RatingSummaryDto {
  @ApiProperty() count!: number;
  @ApiProperty({ nullable: true, type: Number, example: 4.6 }) average!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Promedio bayesiano (orden por valoración)' })
  bayesian!: number | null;
  @ApiProperty({ type: HistogramDto }) histogram!: HistogramDto;
  @ApiProperty({ type: FitSummaryDto, nullable: true }) fit!: FitSummaryDto | null;

  static from(summary: RatingSummary): RatingSummaryDto {
    return {
      ...summary,
      histogram: { ...summary.histogram },
      fit: summary.fit === null ? null : { ...summary.fit },
    };
  }
}

export class PublicReviewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'Juan P.' }) displayName!: string;
  @ApiProperty() rating!: number;
  @ApiProperty({ nullable: true, type: String }) title!: string | null;
  @ApiProperty({ nullable: true, type: String }) body!: string | null;
  @ApiProperty({ enum: REVIEW_FITS, nullable: true, type: String }) fit!: string | null;
  @ApiProperty({ nullable: true, type: Boolean }) wouldRecommend!: boolean | null;
  @ApiProperty({ type: [AspectDto] }) aspects!: AspectDto[];
  @ApiProperty({ nullable: true, type: String, description: 'Variante que compró («M / Rojo»)' })
  variantTitle!: string | null;
  @ApiProperty() isVerifiedPurchase!: boolean;
  @ApiProperty() isIncentivized!: boolean;
  @ApiProperty() helpfulYes!: number;
  @ApiProperty() helpfulNo!: number;
  @ApiProperty({ type: ResponseDto, nullable: true, description: 'Respuesta de la tienda' })
  response!: ResponseDto | null;
  @ApiProperty() publishedAt!: Date;
  @ApiProperty({ nullable: true, type: Date }) editedAt!: Date | null;

  static from(view: PublicReviewView): PublicReviewDto {
    return {
      ...view,
      aspects: view.aspects.map((a) => ({ ...a })),
      response: view.response && { ...view.response },
    };
  }
}

export class ProductReviewsDto extends PageMetaDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ enum: PUBLIC_REVIEW_SORTS }) sort!: string;
  @ApiProperty({ type: RatingSummaryDto }) summary!: RatingSummaryDto;
  @ApiProperty({ type: [PublicReviewDto] }) items!: PublicReviewDto[];

  static from(page: ProductReviewsPage): ProductReviewsDto {
    return {
      productId: page.productId,
      page: page.page,
      pageSize: page.pageSize,
      total: page.total,
      sort: page.sort,
      summary: RatingSummaryDto.from(page.summary),
      items: page.items.map((item) => PublicReviewDto.from(item)),
    };
  }
}

export class VoteResultDto {
  @ApiProperty() helpfulYes!: number;
  @ApiProperty() helpfulNo!: number;
}

export class CustomerReviewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productTitle!: string;
  @ApiProperty() productSlug!: string;
  @ApiProperty({ nullable: true, type: String }) variantTitle!: string | null;
  @ApiProperty({ enum: REVIEW_STATUSES }) status!: string;
  @ApiProperty() rating!: number;
  @ApiProperty({ nullable: true, type: String }) title!: string | null;
  @ApiProperty({ nullable: true, type: String }) body!: string | null;
  @ApiProperty({ enum: REVIEW_FITS, nullable: true, type: String }) fit!: string | null;
  @ApiProperty({ nullable: true, type: Boolean }) wouldRecommend!: boolean | null;
  @ApiProperty({ type: [AspectDto] }) aspects!: AspectDto[];
  @ApiProperty({ nullable: true, type: String, description: 'Por qué no se publicó' })
  rejectionReason!: string | null;
  @ApiProperty({ type: ResponseDto, nullable: true }) response!: ResponseDto | null;
  @ApiProperty() helpfulYes!: number;
  @ApiProperty() helpfulNo!: number;
  @ApiProperty({ nullable: true, type: Date }) publishedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) editedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() version!: number;

  static from(view: CustomerReviewView): CustomerReviewDto {
    return {
      ...view,
      aspects: view.aspects.map((a) => ({ ...a })),
      response: view.response && { ...view.response },
    };
  }
}

export class ReviewableProductDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productTitle!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ nullable: true, type: String }) imageUrl!: string | null;
  @ApiProperty({ nullable: true, type: String }) variantTitle!: string | null;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty() orderNumber!: number;
  @ApiProperty() deliveredAt!: Date;

  static from(product: ReviewableProduct): ReviewableProductDto {
    return {
      productId: product.productId,
      productTitle: product.productTitle,
      slug: product.slug,
      imageUrl: product.imageUrl,
      variantTitle: product.variantTitle,
      orderId: product.orderId,
      orderNumber: product.orderNumber,
      deliveredAt: product.deliveredAt,
    };
  }
}

class BackofficeReviewSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productTitle!: string;
  @ApiProperty() customerEmail!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ enum: REVIEW_STATUSES }) status!: string;
  @ApiProperty() rating!: number;
  @ApiProperty({ nullable: true, type: String }) title!: string | null;
  @ApiProperty({ nullable: true, type: String }) excerpt!: string | null;
  @ApiProperty({ type: [String], description: 'Marcas de los filtros automáticos' }) flags!: string[];
  @ApiProperty() openReports!: number;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ nullable: true, type: Date }) editedAt!: Date | null;
}

export class BackofficeReviewListDto extends PageMetaDto {
  @ApiProperty({ type: [BackofficeReviewSummaryDto] }) items!: BackofficeReviewSummaryDto[];

  static from(
    result: { items: BackofficeReviewSummary[]; total: number },
    query: { page: number; pageSize: number },
  ): BackofficeReviewListDto {
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
      items: result.items.map((item) => ({ ...item, flags: [...item.flags] })),
    };
  }
}

class ReviewReportDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: REPORT_REASONS }) reason!: string;
  @ApiProperty({ nullable: true, type: String }) details!: string | null;
  @ApiProperty({ enum: ['open', 'dismissed', 'upheld'] }) status!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ nullable: true, type: Date }) resolvedAt!: Date | null;
}

export class BackofficeReviewDto extends CustomerReviewDto {
  @ApiProperty({ format: 'uuid' }) customerId!: string;
  @ApiProperty() customerEmail!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) orderId!: string | null;
  @ApiProperty({ nullable: true, type: Number }) orderNumber!: number | null;
  @ApiProperty({ type: [String] }) flags!: string[];
  @ApiProperty({ enum: REJECTION_CODES, nullable: true, type: String }) rejectionCode!: string | null;
  @ApiProperty({ nullable: true, type: Date }) moderatedAt!: Date | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) moderatedByStaffId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) respondedByStaffId!: string | null;
  @ApiProperty({ type: [ReviewReportDto] }) reports!: ReviewReportDto[];

  static fromDetail(detail: BackofficeReviewDetail): BackofficeReviewDto {
    return {
      ...CustomerReviewDto.from(detail),
      customerId: detail.customerId,
      customerEmail: detail.customerEmail,
      displayName: detail.displayName,
      orderId: detail.orderId,
      orderNumber: detail.orderNumber,
      flags: [...detail.flags],
      rejectionCode: detail.rejectionCode,
      moderatedAt: detail.moderatedAt,
      moderatedByStaffId: detail.moderatedByStaffId,
      respondedByStaffId: detail.respondedByStaffId,
      reports: detail.reports.map((report) => ({ ...report })),
    };
  }
}

/** Para los comandos que devuelven el agregado: solo lo que cambia con la moderación. */
export class ModerationResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: REVIEW_STATUSES }) status!: string;
  @ApiProperty({ nullable: true, type: Date }) publishedAt!: Date | null;
  @ApiProperty({ type: ResponseDto, nullable: true }) response!: ResponseDto | null;
  @ApiProperty() version!: number;

  static from(props: ReviewProps): ModerationResultDto {
    return {
      id: props.id,
      status: props.status,
      publishedAt: props.publishedAt,
      response: props.response === null ? null : { body: props.response.body, at: props.response.at },
      version: props.version,
    };
  }
}

class RatingSettingsRowDto {
  @ApiProperty({ example: 'global' }) scope!: string;
  @ApiProperty() meanRating!: number;
  @ApiProperty() confidenceWeight!: number;
  @ApiProperty() updatedAt!: Date;
}

class SuggestedSettingsDto {
  @ApiProperty() meanRating!: number;
  @ApiProperty() confidenceWeight!: number;
}

export class RatingSettingsOverviewDto {
  @ApiProperty({ type: [RatingSettingsRowDto] }) settings!: RatingSettingsRowDto[];
  @ApiProperty({
    type: SuggestedSettingsDto,
    nullable: true,
    description: '`m` = promedio del catálogo y `C` = mediana de reseñas por producto',
  })
  suggested!: SuggestedSettingsDto | null;

  static from(overview: RatingSettingsOverview): RatingSettingsOverviewDto {
    return {
      settings: overview.settings.map((row: RatingSettingsRow) => ({ ...row })),
      suggested: overview.suggested === null ? null : { ...overview.suggested },
    };
  }
}

export class RecomputedDto {
  @ApiProperty({ description: 'Productos recalculados' }) recomputed!: number;
}
