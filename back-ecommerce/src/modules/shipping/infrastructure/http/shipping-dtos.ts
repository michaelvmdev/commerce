import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  SHIPPING_METHOD_KINDS,
  type ShippingMethodDefinition,
  type ShippingMethodKind,
} from '../../domain/shipping-method';
import {
  type ShippingRate,
  type ShippingRateType,
  type ShippingZoneDefinition,
  ZONE_LIMITS,
} from '../../domain/shipping-zone';

const nullable = (_o: object, value: unknown) => value !== null;
const RATE_TYPES: readonly ShippingRateType[] = ['flat', 'weight_based', 'order_value'];

export class ShippingIdParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

export class ShippingMethodRequestDto {
  @ApiProperty({ example: 'standard', description: 'Minúsculas; no se cambia después' })
  @IsString()
  @MaxLength(40)
  code!: string;
  @ApiProperty({ example: 'Envío a domicilio' }) @IsString() @MaxLength(120) name!: string;
  @ApiProperty({ enum: SHIPPING_METHOD_KINDS, description: 'No se cambia después' })
  @IsIn(SHIPPING_METHOD_KINDS)
  kind!: ShippingMethodKind;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(500)
  description?: string | null;
  @ApiPropertyOptional({ nullable: true, example: '12:00', description: 'Hora de corte (Lima)' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @Matches(/^\d{2}:\d{2}$/)
  cutoffTime?: string | null;
  @ApiPropertyOptional({ default: 1, description: 'Días hábiles de preparación' })
  @IsOptional()
  @IsInt()
  preparationDays?: number;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(40)
  carrierCode?: string | null;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsInt() sortOrder?: number;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;

  static toDefinition(dto: ShippingMethodRequestDto): ShippingMethodDefinition {
    return {
      code: dto.code,
      name: dto.name,
      kind: dto.kind,
      description: dto.description ?? null,
      cutoffTime: dto.cutoffTime ?? null,
      preparationDays: dto.preparationDays ?? 1,
      carrierCode: dto.carrierCode ?? null,
      sortOrder: dto.sortOrder ?? 0,
      isActive: dto.isActive ?? true,
    };
  }
}

export class UpdateShippingMethodRequestDto extends ShippingMethodRequestDto {
  @ApiProperty({ example: 0, description: 'Versión que el usuario vio (409 si cambió)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

export class ShippingRateDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() methodId!: string;
  @ApiPropertyOptional({ enum: RATE_TYPES, default: 'flat' })
  @IsOptional()
  @IsIn(RATE_TYPES)
  type?: ShippingRateType;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf(nullable) @IsInt() minWeightGrams?:
    number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf(nullable) @IsInt() maxWeightGrams?:
    number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf(nullable) @IsInt() minOrderCents?:
    number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf(nullable) @IsInt() maxOrderCents?:
    number | null;
  @ApiProperty({ example: 1200, description: 'Con IGV' }) @IsInt() priceCents!: number;
  @ApiPropertyOptional({ nullable: true, description: 'Por peso: por kg (o fracción) sobre el mínimo' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsInt()
  extraPerKgCents?: number | null;
  @ApiProperty({ example: 1, description: 'Días hábiles de tránsito' }) @IsInt() transitDaysMin!: number;
  @ApiProperty({ example: 2 }) @IsInt() transitDaysMax!: number;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Date)
  @IsDate()
  validFrom?: Date | null;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Date)
  @IsDate()
  validTo?: Date | null;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
}

export class ShippingZoneRequestDto {
  @ApiProperty({ example: 'LIMA-A' }) @IsString() @MaxLength(40) code!: string;
  @ApiProperty({ example: 'Lima Metropolitana A' }) @IsString() @MaxLength(120) name!: string;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(500)
  description?: string | null;
  @ApiPropertyOptional({ default: 0, description: 'Desempate entre prefijos del mismo largo' })
  @IsOptional()
  @IsInt()
  priority?: number;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiProperty({
    type: [String],
    example: ['150122', '150131'],
    description: 'Departamento, provincia o distrito',
  })
  @IsArray()
  @ArrayMaxSize(ZONE_LIMITS.prefixes)
  @IsString({ each: true })
  ubigeoPrefixes!: string[];
  @ApiPropertyOptional({ type: [ShippingRateDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ZONE_LIMITS.rates)
  @ValidateNested({ each: true })
  @Type(() => ShippingRateDto)
  rates?: ShippingRateDto[];

  static toDefinition(dto: ShippingZoneRequestDto): ShippingZoneDefinition {
    return {
      code: dto.code,
      name: dto.name,
      description: dto.description ?? null,
      priority: dto.priority ?? 0,
      isActive: dto.isActive ?? true,
      ubigeoPrefixes: dto.ubigeoPrefixes,
      rates: (dto.rates ?? []).map((rate): ShippingRate => ({
        methodId: rate.methodId,
        type: rate.type ?? 'flat',
        minWeightGrams: rate.minWeightGrams ?? null,
        maxWeightGrams: rate.maxWeightGrams ?? null,
        minOrderCents: rate.minOrderCents ?? null,
        maxOrderCents: rate.maxOrderCents ?? null,
        priceCents: rate.priceCents,
        extraPerKgCents: rate.extraPerKgCents ?? null,
        transitDaysMin: rate.transitDaysMin,
        transitDaysMax: rate.transitDaysMax,
        validFrom: rate.validFrom ?? null,
        validTo: rate.validTo ?? null,
        isActive: rate.isActive ?? true,
      })),
    };
  }
}

export class UpdateShippingZoneRequestDto extends ShippingZoneRequestDto {
  @ApiProperty({ example: 0, description: 'Versión que el usuario vio (409 si cambió)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  version!: number;
}

export class DepartmentParamsDto {
  @ApiProperty({ example: '15' }) @Matches(/^\d{2}$/) code!: string;
}

export class ProvinceParamsDto {
  @ApiProperty({ example: '1501' }) @Matches(/^\d{4}$/) code!: string;
}
