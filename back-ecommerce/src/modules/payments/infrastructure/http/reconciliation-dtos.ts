import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

import { type ReconciliationListFilter } from '../../application/ports';
import {
  RECONCILIATION_CHECKS,
  RECONCILIATION_LIMITS,
  type PaymentReconciliationProps,
  type ReconciliationCheck,
  type ReconciliationStatus,
} from '../../domain/reconciliation';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES: readonly ReconciliationStatus[] = ['clean', 'exceptions', 'reviewed'];

export class ReconciliationDateParamsDto {
  @ApiProperty({ example: '2026-12-17', description: 'Fecha de Lima' })
  @Matches(ISO_DATE, { message: 'date debe tener el formato AAAA-MM-DD' })
  date!: string;
}

export class ListReconciliationsQueryDto {
  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(ISO_DATE, { message: 'from debe tener el formato AAAA-MM-DD' })
  from?: string;
  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(ISO_DATE, { message: 'to debe tener el formato AAAA-MM-DD' })
  to?: string;
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: ReconciliationStatus;
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;
  @ApiPropertyOptional({ default: 31, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;

  toFilter(): ReconciliationListFilter {
    return {
      from: this.from ?? null,
      to: this.to ?? null,
      status: this.status ?? null,
      page: this.page ?? 1,
      pageSize: this.pageSize ?? 31,
    };
  }
}

export class RunReconciliationRequestDto {
  @ApiPropertyOptional({ example: '2026-12-17', description: 'Fecha de Lima; por defecto, ayer' })
  @IsOptional()
  @Matches(ISO_DATE, { message: 'date debe tener el formato AAAA-MM-DD' })
  date?: string;
}

export class ReviewReconciliationRequestDto {
  @ApiProperty({ description: 'Versión de la conciliación que se revisó' })
  @IsInt()
  @Min(0)
  version!: number;
  @ApiPropertyOptional({
    description: `Qué se hizo con las diferencias (obligatorio si las hay, ${RECONCILIATION_LIMITS.minNotes} a ${RECONCILIATION_LIMITS.notes} caracteres)`,
  })
  @IsOptional()
  @IsString()
  @MaxLength(RECONCILIATION_LIMITS.notes)
  notes?: string;
}

export class ReconciliationExceptionDto {
  @ApiProperty({ enum: RECONCILIATION_CHECKS }) check!: ReconciliationCheck;
  @ApiProperty({ example: '#10458', description: 'Pedido, cargo o devolución a revisar' }) reference!: string;
  @ApiProperty() message!: string;
  @ApiProperty({ type: Number, nullable: true }) amountCents!: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'Pago a sincronizar (`POST payments/:id/sync`)' })
  paymentId!: string | null;
  @ApiProperty({ type: String, nullable: true }) chargeId!: string | null;
}

export class ReconciliationSummaryDto {
  @ApiProperty() gatewayCharges!: number;
  @ApiProperty() gatewayChargesCents!: number;
  @ApiProperty() localCharges!: number;
  @ApiProperty() localChargesCents!: number;
  @ApiProperty() gatewayRefunds!: number;
  @ApiProperty() gatewayRefundsCents!: number;
  @ApiProperty() localRefunds!: number;
  @ApiProperty() localRefundsCents!: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  exceptionsByCheck!: Partial<Record<ReconciliationCheck, number>>;
}

export class ReconciliationReviewDto {
  @ApiProperty() staffId!: string;
  @ApiProperty({ type: String, nullable: true }) notes!: string | null;
  @ApiProperty() at!: Date;
}

export class ReconciliationResponseDto {
  @ApiProperty({ example: '2026-12-17' }) date!: string;
  @ApiProperty({ enum: STATUSES }) status!: ReconciliationStatus;
  @ApiProperty({ type: ReconciliationSummaryDto }) summary!: ReconciliationSummaryDto;
  @ApiProperty({ type: [ReconciliationExceptionDto] }) exceptions!: ReconciliationExceptionDto[];
  @ApiProperty() runs!: number;
  @ApiProperty() lastRunAt!: Date;
  @ApiProperty({ type: ReconciliationReviewDto, nullable: true }) review!: ReconciliationReviewDto | null;
  @ApiProperty() version!: number;

  static from(props: PaymentReconciliationProps): ReconciliationResponseDto {
    return Object.assign(new ReconciliationResponseDto(), {
      ...props,
      summary: { ...props.summary },
      exceptions: props.exceptions.map((exception) => ({ ...exception })),
      review: props.review === null ? null : { ...props.review },
    });
  }
}

export class ReconciliationListResponseDto {
  @ApiProperty({ type: [ReconciliationResponseDto] }) items!: ReconciliationResponseDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;

  static from(
    result: { items: PaymentReconciliationProps[]; total: number },
    filter: ReconciliationListFilter,
  ): ReconciliationListResponseDto {
    return Object.assign(new ReconciliationListResponseDto(), {
      items: result.items.map((item) => ReconciliationResponseDto.from(item)),
      total: result.total,
      page: filter.page,
      pageSize: filter.pageSize,
    });
  }
}
