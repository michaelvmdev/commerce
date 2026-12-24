import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsDefined,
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

import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import {
  type OrderTier,
  type PromotionAction,
  type PromotionClass,
  type PromotionCondition,
  type PromotionDefinition,
  PROMOTION_LIMITS,
  type PromotionStatus,
  type TargetKind,
  type TargetRole,
} from '../../domain/promotion';

const nullable = (_o: object, value: unknown) => value !== null;

const ACTION_TYPES = [
  'percentage_off',
  'amount_off_each',
  'fixed_price',
  'buy_x_get_y',
  'percentage_off_order',
  'amount_off_order',
  'tiered_order',
  'free_shipping',
  'amount_off_shipping',
] as const;
const CONDITION_TYPES = ['min_subtotal', 'min_quantity'] as const;
const TARGET_ROLES: readonly TargetRole[] = ['apply', 'buy', 'get'];
const TARGET_KINDS: readonly TargetKind[] = ['product', 'variant', 'category', 'brand', 'tag'];
const STATUSES: readonly PromotionStatus[] = ['draft', 'pending_approval', 'active', 'paused', 'archived'];

export class PromotionIdParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

export class CouponCodeParamsDto extends PromotionIdParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() codeId!: string;
}

export class VersionedRequestDto {
  @ApiProperty({ example: 0, description: 'Versión que el usuario vio (409 si cambió)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

export class WithdrawApprovalRequestDto extends VersionedRequestDto {
  @ApiPropertyOptional({ maxLength: 500, description: 'Motivo (lo ve quien debía aprobar)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ListPromotionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Texto en el código o el nombre' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  text?: string;

  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: PromotionStatus;
}

export class TierDto {
  @ApiProperty({ example: 20000 }) @IsInt() minSubtotalCents!: number;
  @ApiPropertyOptional({ nullable: true, example: 2000 })
  @IsOptional()
  @ValidateIf(nullable)
  @IsInt()
  amountCents?: number | null;
  @ApiPropertyOptional({ nullable: true, example: null })
  @IsOptional()
  @ValidateIf(nullable)
  @IsInt()
  percent?: number | null;
}

/** Acción plana: según `type` se usan unos campos u otros (el dominio valida la combinación). */
export class ActionDto {
  @ApiProperty({ enum: ACTION_TYPES }) @IsIn(ACTION_TYPES) type!: PromotionAction['type'];
  @ApiPropertyOptional({ description: 'percentage_off, percentage_off_order (1–100)' })
  @IsOptional()
  @IsInt()
  percent?: number;
  @ApiPropertyOptional({ description: 'amount_off_each, amount_off_order, amount_off_shipping' })
  @IsOptional()
  @IsInt()
  amountCents?: number;
  @ApiPropertyOptional({ description: 'fixed_price' }) @IsOptional() @IsInt() priceCents?: number;
  @ApiPropertyOptional({ description: 'buy_x_get_y: unidades que se pagan' })
  @IsOptional()
  @IsInt()
  buy?: number;
  @ApiPropertyOptional({ description: 'buy_x_get_y: unidades con beneficio' })
  @IsOptional()
  @IsInt()
  get?: number;
  @ApiPropertyOptional({ description: 'buy_x_get_y: % de descuento de las «get» (100 = gratis)' })
  @IsOptional()
  @IsInt()
  getPercent?: number;
  @ApiPropertyOptional({ type: [TierDto], description: 'tiered_order' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PROMOTION_LIMITS.tiers)
  @ValidateNested({ each: true })
  @Type(() => TierDto)
  tiers?: TierDto[];
  @ApiPropertyOptional({
    type: [String],
    example: ['standard'],
    description: 'free_shipping, amount_off_shipping: códigos de método (vacío = todos)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PROMOTION_LIMITS.methodCodes)
  @IsString({ each: true })
  methodCodes?: string[];
}

export class ConditionDto {
  @ApiProperty({ enum: CONDITION_TYPES }) @IsIn(CONDITION_TYPES) type!: PromotionCondition['type'];
  @ApiPropertyOptional({ description: 'min_subtotal' }) @IsOptional() @IsInt() amountCents?: number;
  @ApiPropertyOptional({ description: 'min_quantity' }) @IsOptional() @IsInt() quantity?: number;
}

export class TargetDto {
  @ApiPropertyOptional({ enum: TARGET_ROLES, default: 'apply' })
  @IsOptional()
  @IsIn(TARGET_ROLES)
  role?: TargetRole;
  @ApiProperty({ enum: TARGET_KINDS }) @IsIn(TARGET_KINDS) kind!: TargetKind;
  @ApiProperty({ description: 'Id del producto, variante, categoría o marca; texto de la etiqueta' })
  @IsString()
  @MaxLength(120)
  refId!: string;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() exclude?: boolean;
}

export class EligibilityDto {
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() requiresAccount?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() firstOrderOnly?: boolean;
  @ApiPropertyOptional({ type: [String], description: 'Solo estos clientes (vacío = todos)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PROMOTION_LIMITS.customers)
  @IsUUID('all', { each: true })
  customerIds?: string[];
  @ApiPropertyOptional({
    type: [String],
    example: ['15', '0701'],
    description: 'Solo promociones de envío: destinos por prefijo de Ubigeo (vacío = todo el país)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PROMOTION_LIMITS.ubigeoPrefixes)
  @IsString({ each: true })
  ubigeoPrefixes?: string[];
  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'Solo miembros de alguno de estos segmentos activos (implica cuenta; vacío = todos)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PROMOTION_LIMITS.segments)
  @IsUUID('all', { each: true })
  segmentIds?: string[];
}

export class PromotionDefinitionDto {
  @ApiProperty({ example: 'CYBER-POLOS-2026' }) @IsString() @MaxLength(PROMOTION_LIMITS.code) code!: string;
  @ApiProperty({ example: 'Cyber Wow: 3x2 en polos' })
  @IsString()
  @MaxLength(PROMOTION_LIMITS.name)
  name!: string;
  @ApiProperty({ example: '3x2 en polos' }) @IsString() @MaxLength(PROMOTION_LIMITS.name) publicName!: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf(nullable) @IsString() description?:
    string | null;
  @ApiProperty({ enum: ['product', 'order', 'shipping'] })
  @IsIn(['product', 'order', 'shipping'])
  promotionClass!: PromotionClass;
  @ApiProperty({ enum: ['automatic', 'coupon'], description: 'No se cambia después de crearla' })
  @IsIn(['automatic', 'coupon'])
  trigger!: 'automatic' | 'coupon';
  @ApiPropertyOptional({ default: 0, description: 'Mayor primero' }) @IsOptional() @IsInt() priority?: number;
  @ApiProperty({ type: String, format: 'date-time' }) @Type(() => Date) @IsDate() startsAt!: Date;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Obligatoria para activar',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Date)
  @IsDate()
  endsAt?: Date | null;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() exclusive?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() stopFurtherRules?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() combinesWithProduct?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() combinesWithOrder?: boolean;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf(nullable) @IsInt() usageLimitTotal?:
    number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsInt()
  usageLimitPerCustomer?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsInt()
  maxApplicationsPerOrder?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf(nullable) @IsInt() maxDiscountCents?:
    number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf(nullable) @IsInt() budgetCents?:
    number | null;
  @ApiPropertyOptional({ nullable: true, description: 'DL 1044: unidades mínimas que se anuncian' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsInt()
  minimumUnitsAvailable?: number | null;
  @ApiPropertyOptional({ nullable: true, format: 'uuid', description: 'Versión publicada de sus T&C' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsUUID()
  termsVersionId?: string | null;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() excludeDiscountedItems?: boolean;
  @ApiPropertyOptional({ enum: ['all', 'any'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'any'])
  conditionLogic?: 'all' | 'any';
  @ApiPropertyOptional({ type: [ConditionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PROMOTION_LIMITS.conditions)
  @ValidateNested({ each: true })
  @Type(() => ConditionDto)
  conditions?: ConditionDto[];
  @ApiProperty({ type: ActionDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => ActionDto)
  action!: ActionDto;
  @ApiPropertyOptional({ type: [TargetDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PROMOTION_LIMITS.targets)
  @ValidateNested({ each: true })
  @Type(() => TargetDto)
  targets?: TargetDto[];
  @ApiPropertyOptional({ type: EligibilityDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => EligibilityDto)
  eligibility?: EligibilityDto;
}

export class UpdatePromotionRequestDto extends PromotionDefinitionDto {
  @ApiProperty({ example: 0, description: 'Versión que el usuario vio (409 si cambió)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

export class CreateCouponCodeRequestDto {
  @ApiProperty({ example: 'VERANO20', description: 'Se guarda en mayúsculas, sin espacios ni guiones' })
  @IsString()
  @MaxLength(60)
  code!: string;
  @ApiPropertyOptional({ nullable: true, format: 'uuid', description: 'Código personal de ese cliente' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsUUID()
  customerId?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Usos de este código (1 = un solo uso)' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsInt()
  usageLimitPerCode?: number | null;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Date)
  @IsDate()
  expiresAt?: Date | null;
}

export class SetCouponCodeActiveRequestDto {
  @ApiProperty() @IsBoolean() isActive!: boolean;
}

const NAN = Number.NaN;

/** DTO → definición del dominio (que valida las combinaciones y los rangos). */
export function toDefinition(dto: PromotionDefinitionDto): PromotionDefinition {
  return {
    code: dto.code,
    name: dto.name,
    publicName: dto.publicName,
    description: dto.description ?? null,
    promotionClass: dto.promotionClass,
    trigger: dto.trigger,
    priority: dto.priority ?? 0,
    startsAt: dto.startsAt,
    endsAt: dto.endsAt ?? null,
    exclusive: dto.exclusive ?? false,
    stopFurtherRules: dto.stopFurtherRules ?? false,
    combinesWithProduct: dto.combinesWithProduct ?? false,
    combinesWithOrder: dto.combinesWithOrder ?? false,
    usageLimitTotal: dto.usageLimitTotal ?? null,
    usageLimitPerCustomer: dto.usageLimitPerCustomer ?? null,
    maxApplicationsPerOrder: dto.maxApplicationsPerOrder ?? null,
    maxDiscountCents: dto.maxDiscountCents ?? null,
    budgetCents: dto.budgetCents ?? null,
    minimumUnitsAvailable: dto.minimumUnitsAvailable ?? null,
    termsVersionId: dto.termsVersionId ?? null,
    excludeDiscountedItems: dto.excludeDiscountedItems ?? true,
    conditionLogic: dto.conditionLogic ?? 'all',
    conditions: (dto.conditions ?? []).map((c): PromotionCondition =>
      c.type === 'min_subtotal'
        ? { type: 'min_subtotal', amountCents: c.amountCents ?? NAN }
        : { type: 'min_quantity', quantity: c.quantity ?? NAN },
    ),
    action: toAction(dto.action),
    targets: (dto.targets ?? []).map((t) => ({
      role: t.role ?? 'apply',
      kind: t.kind,
      refId: t.refId,
      exclude: t.exclude ?? false,
    })),
    eligibility: {
      requiresAccount: dto.eligibility?.requiresAccount ?? false,
      firstOrderOnly: dto.eligibility?.firstOrderOnly ?? false,
      customerIds: dto.eligibility?.customerIds ?? [],
      ubigeoPrefixes: dto.eligibility?.ubigeoPrefixes ?? [],
      segmentIds: dto.eligibility?.segmentIds ?? [],
    },
  };
}

function toAction(a: ActionDto): PromotionAction {
  switch (a.type) {
    case 'percentage_off':
    case 'percentage_off_order':
      return { type: a.type, percent: a.percent ?? NAN };
    case 'amount_off_each':
    case 'amount_off_order':
      return { type: a.type, amountCents: a.amountCents ?? NAN };
    case 'fixed_price':
      return { type: 'fixed_price', priceCents: a.priceCents ?? NAN };
    case 'buy_x_get_y':
      return { type: 'buy_x_get_y', buy: a.buy ?? NAN, get: a.get ?? NAN, getPercent: a.getPercent ?? 100 };
    case 'tiered_order':
      return {
        type: 'tiered_order',
        tiers: (a.tiers ?? []).map((t): OrderTier => ({
          minSubtotalCents: t.minSubtotalCents,
          amountCents: t.amountCents ?? null,
          percent: t.percent ?? null,
        })),
      };
    case 'free_shipping':
      return { type: 'free_shipping', methodCodes: a.methodCodes ?? [] };
    case 'amount_off_shipping':
      return {
        type: 'amount_off_shipping',
        amountCents: a.amountCents ?? NAN,
        methodCodes: a.methodCodes ?? [],
      };
  }
}
