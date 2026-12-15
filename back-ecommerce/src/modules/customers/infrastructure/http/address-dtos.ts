import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsNumber, IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';

import { type AddressView } from '../../application/addresses';
import { type AddressInput, type DefaultChoice } from '../../domain/address-book';

const nullable = (_o: object, value: unknown) => value !== null;

export class AddressParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() addressId!: string;
}

export class AddressRequestDto {
  @ApiPropertyOptional({ nullable: true, example: 'Casa' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(60)
  label?: string | null;
  @ApiProperty({ example: 'Rosa Quispe' }) @IsString() @MaxLength(160) recipientName!: string;
  @ApiProperty({ example: '987654321', description: 'Celular peruano o E.164' })
  @IsString()
  @MaxLength(20)
  phone!: string;
  @ApiProperty({ example: '150122', description: 'Ubigeo INEI del distrito (6 dígitos)' })
  @IsString()
  @MaxLength(6)
  ubigeoCode!: string;
  @ApiProperty({ example: 'Av. José Larco 123' }) @IsString() @MaxLength(200) addressLine1!: string;
  @ApiPropertyOptional({ nullable: true, example: 'Dpto. 501' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(200)
  addressLine2?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'Frente al parque Kennedy' })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(250)
  reference?: string | null;
  @ApiPropertyOptional({ nullable: true, example: -12.1211 })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Number)
  @IsNumber()
  latitude?: number | null;
  @ApiPropertyOptional({ nullable: true, example: -77.0297 })
  @IsOptional()
  @ValidateIf(nullable)
  @Type(() => Number)
  @IsNumber()
  longitude?: number | null;
  @ApiPropertyOptional({ default: false, description: 'Usar como dirección de envío predeterminada' })
  @IsOptional()
  @IsBoolean()
  makeDefaultShipping?: boolean;
  @ApiPropertyOptional({ default: false, description: 'Usar como dirección de facturación predeterminada' })
  @IsOptional()
  @IsBoolean()
  makeDefaultBilling?: boolean;

  static toInput(dto: AddressRequestDto): AddressInput {
    return {
      label: dto.label ?? null,
      recipientName: dto.recipientName,
      phone: dto.phone,
      ubigeoCode: dto.ubigeoCode,
      addressLine1: dto.addressLine1,
      addressLine2: dto.addressLine2 ?? null,
      reference: dto.reference ?? null,
      latitude: dto.latitude ?? null,
      longitude: dto.longitude ?? null,
    };
  }

  static defaults(dto: { makeDefaultShipping?: boolean; makeDefaultBilling?: boolean }): DefaultChoice {
    return { shipping: dto.makeDefaultShipping ?? false, billing: dto.makeDefaultBilling ?? false };
  }
}

export class SetDefaultAddressRequestDto {
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() shipping?: boolean;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() billing?: boolean;
}

class UbigeoPlaceDto {
  @ApiProperty({ example: '150122' }) code!: string;
  @ApiProperty({ example: 'Lima' }) department!: string;
  @ApiProperty({ example: 'Lima' }) province!: string;
  @ApiProperty({ example: 'Miraflores' }) district!: string;
}

export class AddressResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, type: String }) label!: string | null;
  @ApiProperty() recipientName!: string;
  @ApiProperty({ example: '+51987654321' }) phone!: string;
  @ApiProperty({ type: UbigeoPlaceDto }) ubigeo!: UbigeoPlaceDto;
  @ApiProperty() addressLine1!: string;
  @ApiProperty({ nullable: true, type: String }) addressLine2!: string | null;
  @ApiProperty({ nullable: true, type: String }) reference!: string | null;
  @ApiProperty({ nullable: true, type: Number }) latitude!: number | null;
  @ApiProperty({ nullable: true, type: Number }) longitude!: number | null;
  @ApiProperty() isDefaultShipping!: boolean;
  @ApiProperty() isDefaultBilling!: boolean;
  @ApiProperty() createdAt!: string;

  static from(view: AddressView): AddressResponseDto {
    return { ...view, ubigeo: { ...view.ubigeo }, createdAt: view.createdAt.toISOString() };
  }
}
