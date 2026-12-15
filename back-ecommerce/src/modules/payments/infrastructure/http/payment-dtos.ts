import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { BackofficeOrderResponseDto, OrderResponseDto } from '../../../orders/infrastructure/http/order-dtos';
import {
  type OrderPayments,
  type PayOrderInput,
  type PayOutcome,
  type PayStatus,
  type PaymentSettings,
} from '../../application/payment-commands';
import { type PaymentProps } from '../../domain/payment';

const nullable = (_o: object, value: unknown) => value !== null;

// ─── Peticiones ───────────────────────────────────────────────────────────────

class ThreeDsParametersDto {
  @ApiProperty({ example: '05' }) @IsString() @MaxLength(10) eci!: string;
  @ApiProperty() @IsString() @MaxLength(200) xid!: string;
  @ApiProperty() @IsString() @MaxLength(200) cavv!: string;
  @ApiProperty({ example: '2.1.0' }) @IsString() @MaxLength(20) protocolVersion!: string;
  @ApiProperty() @IsString() @MaxLength(200) directoryServerTransactionId!: string;
}

export class PayOrderRequestDto {
  @ApiProperty({
    example: 'tkn_test_0CjjdWhFpEAZlxlz',
    description: 'Token de Culqi creado en el navegador: `tkn_…` (tarjeta) o `ype_…` (Yape)',
  })
  @IsString()
  @MaxLength(60)
  @Matches(/^(tkn|ype)_(test|live)_[A-Za-z0-9]+$/, { message: 'sourceId no es un token de Culqi' })
  sourceId!: string;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    maximum: 48,
    description: 'Cuotas (si la tarjeta las permite)',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsInt()
  @Min(0)
  @Max(48)
  installments?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'deviceId (UUID v4) del flujo 3DS de Culqi' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(100)
  deviceFingerprintId?: string | null;

  @ApiPropertyOptional({
    type: ThreeDsParametersDto,
    nullable: true,
    description: 'Solo al reintentar tras la autenticación 3DS (respuesta `requires_authentication`)',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @ValidateNested()
  @Type(() => ThreeDsParametersDto)
  authentication3DS?: ThreeDsParametersDto | null;

  static toInput(dto: PayOrderRequestDto): PayOrderInput {
    const tds = dto.authentication3DS ?? null;
    return {
      sourceId: dto.sourceId,
      installments: dto.installments ?? null,
      deviceFingerprintId: dto.deviceFingerprintId ?? null,
      authentication3DS:
        tds === null
          ? null
          : {
              eci: tds.eci,
              xid: tds.xid,
              cavv: tds.cavv,
              protocolVersion: tds.protocolVersion,
              directoryServerTransactionId: tds.directoryServerTransactionId,
            },
    };
  }
}

export class RefundOrderRequestDto {
  @ApiProperty({ example: 2950, description: 'Monto a devolver, en céntimos' })
  @IsInt()
  @Min(1)
  amountCents!: number;
  @ApiProperty({ example: 'Producto agotado: se devuelve el total' })
  @IsString()
  @MinLength(1)
  @MaxLength(250)
  reason!: string;
  @ApiPropertyOptional({ description: 'Cancelar además el pedido (devolución total y sin preparar)' })
  @IsOptional()
  @IsBoolean()
  cancelOrder?: boolean;
  @ApiProperty({ description: 'Versión del pedido que se vio (409 si cambió)' })
  @IsInt()
  @Min(0)
  version!: number;
}

export class PaymentParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() paymentId!: string;
}

// ─── Respuestas ───────────────────────────────────────────────────────────────

export class PaymentSettingsResponseDto {
  @ApiProperty({ example: 'culqi' }) provider!: 'culqi';
  @ApiProperty({ description: 'false = la tienda aún no puede cobrar' }) enabled!: boolean;
  @ApiProperty({ nullable: true, type: String, example: 'pk_test_…', description: 'Para Culqi Checkout' })
  publicKey!: string | null;
  @ApiProperty({ example: 'PEN' }) currency!: 'PEN';

  static from(settings: PaymentSettings): PaymentSettingsResponseDto {
    return Object.assign(new PaymentSettingsResponseDto(), settings);
  }
}

/** Lo que ve el cliente de su pago (sin códigos internos). */
export class PaymentResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'paid' }) status!: string;
  @ApiProperty({ example: 'card' }) method!: string;
  @ApiProperty() amountCents!: number;
  @ApiProperty() refundedCents!: number;
  @ApiProperty({ nullable: true, type: String, example: 'Visa' }) cardBrand!: string | null;
  @ApiProperty({ nullable: true, type: String, example: '1111' }) cardLast4!: string | null;
  @ApiProperty({ nullable: true, type: Number }) installments!: number | null;
  @ApiProperty({ nullable: true, type: Date }) paidAt!: Date | null;

  static from(payment: PaymentProps): PaymentResponseDto {
    return Object.assign(new PaymentResponseDto(), {
      id: payment.id,
      status: payment.status,
      method: payment.method,
      amountCents: payment.amountCents,
      refundedCents: payment.refundedCents,
      cardBrand: payment.cardBrand,
      cardLast4: payment.cardLast4,
      installments: payment.installments,
      paidAt: payment.paidAt,
    });
  }
}

export class PayOrderResponseDto {
  @ApiProperty({
    enum: ['paid', 'requires_authentication', 'processing'],
    description:
      '`requires_authentication`: completar 3DS con la librería de Culqi y reintentar con `authentication3DS` y una nueva Idempotency-Key; `processing`: consultar el pedido en unos minutos',
  })
  status!: PayStatus;
  @ApiProperty({ nullable: true, type: String }) userMessage!: string | null;
  @ApiProperty({ type: PaymentResponseDto }) payment!: PaymentResponseDto;
  @ApiProperty({ type: OrderResponseDto }) order!: OrderResponseDto;

  static from(outcome: PayOutcome): PayOrderResponseDto {
    return Object.assign(new PayOrderResponseDto(), {
      status: outcome.status,
      userMessage: outcome.userMessage,
      payment: PaymentResponseDto.from(outcome.payment),
      order: OrderResponseDto.from(outcome.order),
    });
  }
}

class PaymentAttemptDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() method!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true, type: String }) chargeId!: string | null;
  @ApiProperty({ nullable: true, type: String }) errorCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) message!: string | null;
  @ApiProperty({ nullable: true, type: String }) ip!: string | null;
  @ApiProperty() createdAt!: Date;
}

class RefundDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() amountCents!: number;
  @ApiProperty() reason!: string;
  @ApiProperty({ enum: ['pending', 'succeeded', 'failed'] }) status!: string;
  @ApiProperty({ nullable: true, type: String }) providerRefundId!: string | null;
  @ApiProperty() requestedByType!: string;
  @ApiProperty({ nullable: true, type: String }) requestedById!: string | null;
  @ApiProperty({ nullable: true, type: String }) failureMessage!: string | null;
  @ApiProperty({ nullable: true, type: Date }) processedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
}

export class BackofficePaymentDto extends PaymentResponseDto {
  @ApiProperty({ description: 'Cargo suelto (duplicado o tardío) registrado para devolverlo' })
  stray!: boolean;
  @ApiProperty({ nullable: true, type: String, example: 'chr_test_…' }) providerChargeId!: string | null;
  @ApiProperty({ nullable: true, type: String }) cardBin!: string | null;
  @ApiProperty({ nullable: true, type: Number }) providerFeeCents!: number | null;
  @ApiProperty({ nullable: true, type: String }) failureCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) failureMessage!: string | null;
  @ApiProperty({ description: 'Lo que aún se puede devolver' }) refundableCents!: number;
  @ApiProperty({ type: [PaymentAttemptDto] }) attempts!: PaymentAttemptDto[];
  @ApiProperty({ type: [RefundDto] }) refunds!: RefundDto[];
  @ApiProperty() version!: number;

  static fromProps(payment: PaymentProps): BackofficePaymentDto {
    const pending = payment.refunds
      .filter((r) => r.status === 'pending')
      .reduce((s, r) => s + r.amountCents, 0);
    const paid = ['paid', 'partially_refunded', 'refunded', 'disputed'].includes(payment.status);
    return Object.assign(new BackofficePaymentDto(), PaymentResponseDto.from(payment), {
      stray: payment.stray,
      providerChargeId: payment.providerChargeId,
      cardBin: payment.cardBin,
      providerFeeCents: payment.providerFeeCents,
      failureCode: payment.failureCode,
      failureMessage: payment.failureMessage,
      refundableCents: paid ? Math.max(payment.amountCents - payment.refundedCents - pending, 0) : 0,
      attempts: payment.attempts.map((a) => ({
        id: a.id,
        method: a.method,
        status: a.status,
        chargeId: a.chargeId,
        errorCode: a.errorCode,
        message: a.message,
        ip: a.ip,
        createdAt: a.createdAt,
      })),
      refunds: payment.refunds.map((r) => ({
        id: r.id,
        amountCents: r.amountCents,
        reason: r.reason,
        status: r.status,
        providerRefundId: r.providerRefundId,
        requestedByType: r.requestedBy.type,
        requestedById: r.requestedBy.id,
        failureMessage: r.failureMessage,
        processedAt: r.processedAt,
        createdAt: r.createdAt,
      })),
      version: payment.version,
    });
  }
}

export class OrderPaymentsResponseDto {
  @ApiProperty({ type: BackofficeOrderResponseDto }) order!: BackofficeOrderResponseDto;
  @ApiProperty({ type: [BackofficePaymentDto] }) payments!: BackofficePaymentDto[];

  static from(result: OrderPayments): OrderPaymentsResponseDto {
    return Object.assign(new OrderPaymentsResponseDto(), {
      order: BackofficeOrderResponseDto.from(result.order),
      payments: result.payments.map((payment) => BackofficePaymentDto.fromProps(payment)),
    });
  }
}
