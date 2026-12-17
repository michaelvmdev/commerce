import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { type ReturnSummary } from '../../application/ports';
import { type ReturnDetail, type ReturnOptions } from '../../application/return-commands';
import { RETURN_LIMITS, type ReturnRequestProps, type ReturnStatus } from '../../domain/return-request';

const nullable = (_o: object, value: unknown) => value !== null;
const RETURN_STATUSES: readonly ReturnStatus[] = [
  'requested',
  'approved',
  'rejected',
  'cancelled',
  'inspected',
  'rejected_after_inspection',
  'resolved',
];

// ─── Peticiones ─────────────────────────────────────────────────────────────

export class OrderReturnParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() orderId!: string;
}

export class OrderReturnItemParamsDto extends OrderReturnParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() returnId!: string;
}

export class ReturnParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() returnId!: string;
}

class ReturnItemRequestDto {
  @ApiProperty({ format: 'uuid', description: 'Línea del pedido' }) @IsUUID() orderLineId!: string;
  @ApiProperty({ example: 1, minimum: 1 }) @IsInt() @Min(1) quantity!: number;
}

export class RequestReturnDto {
  @ApiProperty({ example: 'size_fit', description: 'Código de `GET …/returns/options`' })
  @IsString()
  @MaxLength(40)
  reasonCode!: string;

  @ApiProperty({ type: [ReturnItemRequestDto] })
  @ValidateNested({ each: true })
  @Type(() => ReturnItemRequestDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(RETURN_LIMITS.items)
  items!: ReturnItemRequestDto[];

  @ApiPropertyOptional({
    nullable: true,
    example: 'La talla M me queda grande',
    description: 'Obligatorio si el motivo es un defecto o un daño',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(RETURN_LIMITS.comment)
  comment?: string | null;
}

export class VersionDto {
  @ApiProperty({ description: 'Versión que se vio (409 si cambió)' }) @IsInt() @Min(0) version!: number;
}

export class RejectReturnDto extends VersionDto {
  @ApiProperty({ example: 'Las fotos muestran señales de uso' })
  @IsString()
  @MaxLength(RETURN_LIMITS.rejectionReason)
  reason!: string;
}

export class ListReturnsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: RETURN_STATUSES }) @IsOptional() @IsIn(RETURN_STATUSES) status?: ReturnStatus;
  @ApiPropertyOptional({ description: 'Número de devolución o de pedido, o parte del correo' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

// ─── Respuestas ─────────────────────────────────────────────────────────────

class ReturnReasonDto {
  @ApiProperty({ example: 'size_fit' }) code!: string;
  @ApiProperty({ example: 'Talla / no me quedó' }) name!: string;
  @ApiProperty({ description: 'La tienda paga el retorno (y devuelve el envío)' })
  storePaysShipping!: boolean;
  @ApiProperty({ description: 'Se aprueba sola (si no, la revisa el personal)' }) restockable!: boolean;
  @ApiProperty() isDefect!: boolean;
}

class ReturnableLineDto {
  @ApiProperty({ format: 'uuid' }) orderLineId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productTitle!: string;
  @ApiProperty({ nullable: true, type: String }) variantTitle!: string | null;
  @ApiProperty() deliveredQuantity!: number;
  @ApiProperty({ description: 'Unidades en otras devoluciones vigentes' }) returnedQuantity!: number;
  @ApiProperty() returnableQuantity!: number;
  @ApiProperty({ nullable: true, type: String, example: '2027-01-14', description: 'Último día (Lima)' })
  deadline!: string | null;
  @ApiProperty({
    nullable: true,
    enum: ['gift', 'not_delivered', 'window_expired', 'already_returned'],
  })
  notReturnableReason!: string | null;
}

export class ReturnOptionsDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty() orderNumber!: number;
  @ApiProperty({ example: 30, description: 'Días desde la entrega' }) windowDays!: number;
  @ApiProperty({ type: [ReturnableLineDto] }) lines!: ReturnableLineDto[];
  @ApiProperty({ type: [ReturnReasonDto] }) reasons!: ReturnReasonDto[];

  static from(options: ReturnOptions): ReturnOptionsDto {
    return {
      ...options,
      lines: options.lines.map((line) => ({ ...line })),
      reasons: options.reasons.map((reason) => ({ ...reason })),
    };
  }
}

class ReturnItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) orderLineId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productTitle!: string;
  @ApiProperty({ nullable: true, type: String }) variantTitle!: string | null;
  @ApiProperty() quantity!: number;
  @ApiProperty({ description: 'Con IGV' }) refundCents!: number;
  @ApiProperty({ nullable: true, enum: ['resellable', 'damaged', 'defective'] }) condition!: string | null;
  @ApiProperty({ nullable: true, type: Boolean, description: 'Resultado de la inspección' })
  accepted!: boolean | null;
  @ApiProperty({ nullable: true, type: String }) inspectionNotes!: string | null;
}

export class ReturnResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 7 }) number!: number;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty() orderNumber!: number;
  @ApiProperty({ enum: RETURN_STATUSES }) status!: ReturnStatus;
  @ApiProperty({ type: ReturnReasonDto }) reason!: ReturnReasonDto;
  @ApiProperty({ nullable: true, type: String }) comment!: string | null;
  @ApiProperty({ type: [ReturnItemDto] }) items!: ReturnItemDto[];
  @ApiProperty({ description: 'Envío que se devuelve si se acepta algo' }) shippingRefundCents!: number;
  @ApiProperty() estimatedRefundCents!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'Tras la inspección' })
  approvedRefundCents!: number | null;
  @ApiProperty({ nullable: true, type: String }) rejectionReason!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'DEV-7' }) receiptNumber!: string | null;
  @ApiProperty({ nullable: true, type: Date }) approvedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) rejectedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) cancelledAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) receivedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) inspectedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) resolvedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() version!: number;

  static from(s: ReturnRequestProps): ReturnResponseDto {
    return {
      id: s.id,
      number: s.number,
      orderId: s.orderId,
      orderNumber: s.orderNumber,
      status: s.status,
      reason: { ...s.reason },
      comment: s.comment,
      items: s.items.map((item) => ({
        id: item.id,
        orderLineId: item.orderLineId,
        sku: item.sku,
        productTitle: item.productTitle,
        variantTitle: item.variantTitle,
        quantity: item.quantity,
        refundCents: item.refundCents,
        condition: item.condition,
        accepted: item.accepted,
        inspectionNotes: item.inspectionNotes,
      })),
      shippingRefundCents: s.shippingRefundCents,
      estimatedRefundCents: s.estimatedRefundCents,
      approvedRefundCents: s.approvedRefundCents,
      rejectionReason: s.rejectionReason,
      receiptNumber: s.receiptNumber,
      approvedAt: s.approvedAt,
      rejectedAt: s.rejectedAt,
      cancelledAt: s.cancelledAt,
      receivedAt: s.receivedAt,
      inspectedAt: s.inspectedAt,
      resolvedAt: s.resolvedAt,
      createdAt: s.createdAt,
      version: s.version,
    };
  }
}

class ReturnRefundDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['pending', 'succeeded', 'failed'] }) status!: string;
}

export class BackofficeReturnResponseDto extends ReturnResponseDto {
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) customerId!: string | null;
  @ApiProperty() customerName!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) approvedByStaffId!: string | null;
  @ApiProperty({ nullable: true, type: ReturnRefundDto }) refund!: ReturnRefundDto | null;

  static fromDetail({ request, refund }: ReturnDetail): BackofficeReturnResponseDto {
    return {
      ...ReturnResponseDto.from(request),
      customerId: request.customerId,
      customerName: request.customerName,
      email: request.email,
      approvedByStaffId: request.approvedByStaffId,
      refund,
    };
  }
}

class ReturnSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() number!: number;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty() orderNumber!: number;
  @ApiProperty({ enum: RETURN_STATUSES }) status!: ReturnStatus;
  @ApiProperty() reasonName!: string;
  @ApiProperty() customerName!: string;
  @ApiProperty() email!: string;
  @ApiProperty() estimatedRefundCents!: number;
  @ApiProperty({ nullable: true, type: Number }) approvedRefundCents!: number | null;
  @ApiProperty() createdAt!: Date;
}

export class ReturnListResponseDto extends PageMetaDto {
  @ApiProperty({ type: [ReturnSummaryDto] }) items!: ReturnSummaryDto[];

  static from(
    result: { items: ReturnSummary[]; total: number },
    query: { page: number; pageSize: number },
  ): ReturnListResponseDto {
    return {
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
      items: result.items.map((item) => ({ ...item })),
    };
  }
}
