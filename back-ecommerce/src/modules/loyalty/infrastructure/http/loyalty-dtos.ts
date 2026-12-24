import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import {
  type AccountDetail,
  type LiabilityReport,
  type MyLoyalty,
  type PendingPoints,
  type ProgramDetail,
  type RedeemResult,
} from '../../application/loyalty-commands';
import { type AccountSummary, type CouponView, type TransactionView } from '../../application/ports';
import { ADJUSTMENT_LIMITS, ENTRY_TYPES } from '../../domain/ledger';
import { PROGRAM_LIMITS } from '../../domain/program';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const COUPON_STATUSES = ['available', 'reserved', 'used', 'expired', 'cancelled'] as const;
const ACCOUNT_STATUSES = ['active', 'frozen', 'closed', 'expired'] as const;

// ─── Peticiones ──────────────────────────────────────────────────────────────

export class RedeemPointsDto {
  @ApiProperty({ example: 1000, description: 'Uno de los montos de canje del programa' })
  @IsInt()
  @Min(1)
  @Max(PROGRAM_LIMITS.points.max)
  points!: number;
}

export class CouponParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() couponId!: string;
}

export class CustomerParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() customerId!: string;
}

export class UpdateProgramDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty({ example: 'Programa de puntos' })
  @IsString()
  @MaxLength(PROGRAM_LIMITS.name.max)
  name!: string;
  @ApiProperty() @IsBoolean() isActive!: boolean;
  @ApiProperty({ example: '1', description: 'Puntos por cada S/ 1 pagado en productos (hasta 4 decimales)' })
  @IsString()
  @MaxLength(12)
  pointsPerSol!: string;
  @ApiProperty({ example: 100, description: 'Céntimos que valen 100 puntos' })
  @IsInt()
  centsPerHundredPoints!: number;
  @ApiProperty({ example: 500 }) @IsInt() minRedeemPoints!: number;
  @ApiProperty({ example: 50, description: '% máximo del subtotal que cubre un cupón de puntos' })
  @IsInt()
  maxRedeemPercent!: number;
  @ApiProperty({ nullable: true, type: Number, example: 12, description: 'null = no vencen' })
  @ValidateIf((_o, value) => value !== null)
  @IsInt()
  expirationMonths!: number | null;
  @ApiProperty({ type: [Number], example: [500, 1000, 2000, 5000] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PROGRAM_LIMITS.redemptionOptions)
  @IsInt({ each: true })
  redemptionPoints!: number[];
  @ApiProperty({ example: 90 }) @IsInt() couponValidDays!: number;
}

export class AdjustPointsDto {
  @ApiProperty({ example: 500, description: 'Positivo suma, negativo resta (sin 0)' })
  @IsInt()
  @Min(-ADJUSTMENT_LIMITS.points)
  @Max(ADJUSTMENT_LIMITS.points)
  points!: number;
  @ApiProperty({ example: 'Compensación por el reclamo 2026-000123' })
  @IsString()
  @MaxLength(ADJUSTMENT_LIMITS.reason.max)
  reason!: string;
}

export class ListAccountsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Correo o nombre' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

export class LiabilityQueryDto {
  @ApiPropertyOptional({ example: '2027-01-01', description: 'Fecha de Lima (inclusive)' })
  @IsOptional()
  @Matches(ISO_DATE)
  @IsISO8601({ strict: true })
  from?: string;
  @ApiPropertyOptional({ example: '2027-01-31', description: 'Fecha de Lima (inclusive)' })
  @IsOptional()
  @Matches(ISO_DATE)
  @IsISO8601({ strict: true })
  to?: string;
}

// ─── Respuestas ──────────────────────────────────────────────────────────────

export class CouponDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'PTSK7M2Q9XAB' }) code!: string;
  @ApiProperty() points!: number;
  @ApiProperty({ description: 'Descuento en céntimos' }) valueCents!: number;
  @ApiProperty({ enum: COUPON_STATUSES }) status!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() expiresAt!: Date;

  static from(c: CouponView): CouponDto {
    return {
      id: c.couponCodeId,
      code: c.code,
      points: c.points,
      valueCents: c.valueCents,
      status: c.status,
      createdAt: c.createdAt,
      expiresAt: c.expiresAt,
    };
  }
}

export class ExpiringDto {
  @ApiProperty() points!: number;
  @ApiProperty() expiresAt!: Date;
}

export class PendingOrderDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ example: '10042' }) orderNumber!: string;
  @ApiProperty() points!: number;
  @ApiProperty() paidAt!: Date;
}

export class PendingDto {
  @ApiProperty({ description: 'Llegan al cerrarse cada pedido (pasado el plazo de devolución)' })
  points!: number;
  @ApiProperty({ type: [PendingOrderDto] }) orders!: PendingOrderDto[];

  static from(p: PendingPoints): PendingDto {
    return { points: p.points, orders: p.orders.map((o) => ({ ...o })) };
  }
}

export class RedemptionOptionDto {
  @ApiProperty() points!: number;
  @ApiProperty() valueCents!: number;
  @ApiProperty({ description: 'Compra mínima (céntimos) para usar el cupón' }) minimumSubtotalCents!: number;
}

export class StoreRedemptionOptionDto extends RedemptionOptionDto {
  @ApiProperty({ description: 'Alcanzan los puntos' }) affordable!: boolean;
}

export class StoreProgramDto {
  @ApiProperty() active!: boolean;
  @ApiProperty() name!: string;
  @ApiProperty({ example: '1' }) pointsPerSol!: string;
  @ApiProperty() centsPerHundredPoints!: number;
  @ApiProperty() minRedeemPoints!: number;
  @ApiProperty() maxRedeemPercent!: number;
  @ApiProperty({ nullable: true, type: Number }) expirationMonths!: number | null;
  @ApiProperty() couponValidDays!: number;
  @ApiProperty({ type: [StoreRedemptionOptionDto] }) options!: StoreRedemptionOptionDto[];
}

export class MyLoyaltyDto {
  @ApiProperty({ type: StoreProgramDto }) program!: StoreProgramDto;
  @ApiProperty({ description: 'Saldo del libro (suma de movimientos)' }) balance!: number;
  @ApiProperty({ description: 'Lo que se puede canjear hoy' }) spendable!: number;
  @ApiProperty({ type: PendingDto }) pending!: PendingDto;
  @ApiProperty({ type: [ExpiringDto], description: 'Lo que vence en los próximos 30 días' })
  expiringSoon!: ExpiringDto[];
  @ApiProperty({ type: [CouponDto] }) coupons!: CouponDto[];

  static from(v: MyLoyalty): MyLoyaltyDto {
    return {
      program: { ...v.program, options: v.program.options.map((o) => ({ ...o })) },
      balance: v.balance,
      spendable: v.spendable,
      pending: PendingDto.from(v.pending),
      expiringSoon: v.expiringSoon.map((e) => ({ ...e })),
      coupons: v.coupons.map((c) => CouponDto.from(c)),
    };
  }
}

export class RedeemResultDto {
  @ApiProperty({ type: CouponDto }) coupon!: CouponDto;
  @ApiProperty() balance!: number;

  static from(r: RedeemResult): RedeemResultDto {
    return { coupon: CouponDto.from(r.coupon), balance: r.balance };
  }
}

export class BalanceDto {
  @ApiProperty() balance!: number;
}

export class TransactionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ENTRY_TYPES }) type!: string;
  @ApiProperty({ description: 'Positivo = suma, negativo = resta' }) points!: number;
  @ApiProperty() balanceAfter!: number;
  @ApiProperty({ nullable: true, type: String }) reason!: string | null;
  @ApiProperty({ nullable: true, type: String }) orderNumber!: string | null;
  @ApiProperty({ nullable: true, type: String }) couponCode!: string | null;
  @ApiProperty({ nullable: true, type: Date }) expiresAt!: Date | null;
  @ApiProperty() createdAt!: Date;

  static from(t: TransactionView): TransactionDto {
    return {
      id: t.id,
      type: t.type,
      points: t.points,
      balanceAfter: t.balanceAfter,
      reason: t.reason,
      orderNumber: t.orderNumber,
      couponCode: t.couponCode,
      expiresAt: t.expiresAt,
      createdAt: t.createdAt,
    };
  }
}

export class BackofficeTransactionDto extends TransactionDto {
  @ApiProperty({ enum: ['customer', 'staff', 'system'] }) createdByType!: string;
  @ApiProperty({ nullable: true, type: String }) createdById!: string | null;

  static fromView(t: TransactionView): BackofficeTransactionDto {
    return { ...TransactionDto.from(t), createdByType: t.createdByType, createdById: t.createdById };
  }
}

export class TransactionListDto extends PageMetaDto {
  @ApiProperty({ type: [TransactionDto] }) items!: TransactionDto[];
}

export class BackofficeTransactionListDto extends PageMetaDto {
  @ApiProperty({ type: [BackofficeTransactionDto] }) items!: BackofficeTransactionDto[];
}

export class ProgramDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'PUNTOS' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ example: '1' }) pointsPerSol!: string;
  @ApiProperty() centsPerHundredPoints!: number;
  @ApiProperty() minRedeemPoints!: number;
  @ApiProperty() maxRedeemPercent!: number;
  @ApiProperty({ nullable: true, type: Number }) expirationMonths!: number | null;
  @ApiProperty({ type: [Number] }) redemptionPoints!: number[];
  @ApiProperty() couponValidDays!: number;
  @ApiProperty({ nullable: true, type: Date, description: 'Primera activación' }) startedAt!: Date | null;
  @ApiProperty() version!: number;
  @ApiProperty({ type: [RedemptionOptionDto] }) options!: RedemptionOptionDto[];

  static from(p: ProgramDetail): ProgramDto {
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      isActive: p.isActive,
      pointsPerSol: p.pointsPerSol,
      centsPerHundredPoints: p.centsPerHundredPoints,
      minRedeemPoints: p.minRedeemPoints,
      maxRedeemPercent: p.maxRedeemPercent,
      expirationMonths: p.expirationMonths,
      redemptionPoints: [...p.redemptionPoints],
      couponValidDays: p.couponValidDays,
      startedAt: p.startedAt,
      version: p.version,
      options: p.options.map((o) => ({ ...o })),
    };
  }
}

export class AccountSummaryDto {
  @ApiProperty({ format: 'uuid' }) customerId!: string;
  @ApiProperty() email!: string;
  @ApiProperty() name!: string;
  @ApiProperty() balance!: number;
  @ApiProperty({ enum: ACCOUNT_STATUSES }) status!: string;
  @ApiProperty() updatedAt!: Date;

  static from(a: AccountSummary): AccountSummaryDto {
    return { ...a };
  }
}

export class AccountListDto extends PageMetaDto {
  @ApiProperty({ type: [AccountSummaryDto] }) items!: AccountSummaryDto[];
}

export class CustomerRefDto {
  @ApiProperty({ format: 'uuid' }) customerId!: string;
  @ApiProperty() email!: string;
  @ApiProperty() name!: string;
}

export class AccountDetailDto {
  @ApiProperty({ type: CustomerRefDto }) customer!: CustomerRefDto;
  @ApiProperty({ enum: ACCOUNT_STATUSES }) status!: string;
  @ApiProperty() balance!: number;
  @ApiProperty() spendable!: number;
  @ApiProperty({ type: PendingDto }) pending!: PendingDto;
  @ApiProperty({ type: [ExpiringDto] }) expiringSoon!: ExpiringDto[];
  @ApiProperty({ type: [CouponDto] }) coupons!: CouponDto[];

  static from(a: AccountDetail): AccountDetailDto {
    return {
      customer: { ...a.customer },
      status: a.status,
      balance: a.balance,
      spendable: a.spendable,
      pending: PendingDto.from(a.pending),
      expiringSoon: a.expiringSoon.map((e) => ({ ...e })),
      coupons: a.coupons.map((c) => CouponDto.from(c)),
    };
  }
}

export class PointsByTypeDto {
  @ApiProperty() earn!: number;
  @ApiProperty() bonus!: number;
  @ApiProperty() redeem!: number;
  @ApiProperty() refund!: number;
  @ApiProperty() revert!: number;
  @ApiProperty() expire!: number;
  @ApiProperty() adjust!: number;
}

export class LiabilityDto {
  @ApiProperty({ type: PointsByTypeDto, description: 'Suma de puntos por tipo en el periodo' })
  byType!: PointsByTypeDto;
  @ApiProperty({ description: 'Saldo vigente de las cuentas activas' }) outstandingPoints!: number;
  @ApiProperty({ description: 'Valor del saldo al canje de hoy (céntimos)' }) outstandingCents!: number;
  @ApiProperty() debtPoints!: number;
  @ApiProperty() accounts!: number;
  @ApiProperty({ description: 'Puntos en cupones vigentes sin usar' }) openCouponPoints!: number;
  @ApiProperty() openCouponCents!: number;
  @ApiProperty() centsPerHundredPoints!: number;

  static from(l: LiabilityReport): LiabilityDto {
    return {
      byType: { ...l.byType },
      outstandingPoints: l.outstandingPoints,
      outstandingCents: l.outstandingCents,
      debtPoints: l.debtPoints,
      accounts: l.accounts,
      openCouponPoints: l.openCouponPoints,
      openCouponCents: l.openCouponCents,
      centsPerHundredPoints: l.centsPerHundredPoints,
    };
  }
}

export class MaintenanceResultDto {
  @ApiProperty() expiredAccounts!: number;
  @ApiProperty() refundedCoupons!: number;
  @ApiProperty() earned!: number;
  @ApiProperty() reverted!: number;
  @ApiProperty() failed!: number;
}
