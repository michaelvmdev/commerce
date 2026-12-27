import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { type CustomerProfileView } from '../../application/account';
import { type SessionTokens } from '../../application/session.service';
import { type ConsentState, OPTIONAL_PURPOSES } from '../../domain/consent';

const DOCUMENT_TYPES = ['dni', 'ce', 'ruc', 'passport'] as const;

export class RegisterRequestDto {
  @ApiProperty({ example: 'ana.torres@correo.pe' }) @IsString() @MaxLength(254) email!: string;
  @ApiProperty({ minLength: 8, maxLength: 128, example: 'lluvia en miraflores' })
  @IsString()
  @Length(1, 128)
  password!: string;
  @ApiProperty({ example: 'Ana' }) @IsString() @MaxLength(100) firstName!: string;
  @ApiProperty({ example: 'Torres' }) @IsString() @MaxLength(100) lastName!: string;
  @ApiPropertyOptional({ example: '987654321', description: 'Celular peruano o E.164' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;
  @ApiProperty({ description: 'Términos y condiciones (obligatorio)' })
  @Equals(true, { message: 'Debes aceptar los términos y condiciones' })
  acceptTerms!: boolean;
  @ApiProperty({ description: 'Política de privacidad (obligatorio, Ley 29733)' })
  @Equals(true, { message: 'Debes aceptar la política de privacidad' })
  acceptPrivacy!: boolean;
  @ApiPropertyOptional({ default: false, description: 'Correos de marketing: separado y no premarcado' })
  @IsOptional()
  @IsBoolean()
  marketingEmail?: boolean;
}

export class LoginRequestDto {
  @ApiProperty({ example: 'ana.torres@correo.pe' }) @IsString() @MaxLength(254) email!: string;
  @ApiProperty() @IsString() @Length(1, 128) password!: string;
}

export class TokenRequestDto {
  @ApiProperty({ description: 'Token del enlace recibido por correo' })
  @IsString()
  @Length(1, 200)
  token!: string;
}

export class ForgotPasswordRequestDto {
  @ApiProperty({ example: 'ana.torres@correo.pe' }) @IsString() @MaxLength(254) email!: string;
}

export class ResetPasswordRequestDto extends TokenRequestDto {
  @ApiProperty({ minLength: 8, maxLength: 128 }) @IsString() @Length(1, 128) newPassword!: string;
}

export class ChangePasswordRequestDto {
  @ApiProperty() @IsString() @Length(1, 128) currentPassword!: string;
  @ApiProperty({ minLength: 8, maxLength: 128 }) @IsString() @Length(1, 128) newPassword!: string;
}

export class DocumentDto {
  @ApiProperty({ enum: DOCUMENT_TYPES }) @IsIn(DOCUMENT_TYPES) type!: (typeof DOCUMENT_TYPES)[number];
  @ApiProperty({ example: '12345678' }) @IsString() @MaxLength(20) number!: string;
}

export class UpdateProfileRequestDto {
  @ApiProperty({ description: 'Versión del perfil que el cliente vio (concurrencia optimista)' })
  @IsInt()
  @Min(0)
  version!: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) firstName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) lastName?: string;
  @ApiPropertyOptional({ nullable: true, description: 'null lo quita' })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(30)
  phone?: string | null;
  @ApiPropertyOptional({
    type: DocumentDto,
    nullable: true,
    description: 'Para boleta (DNI) o factura (RUC); null lo quita',
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @ValidateNested()
  @Type(() => DocumentDto)
  document?: DocumentDto | null;
}

export class SetConsentRequestDto {
  @ApiProperty() @IsBoolean() granted!: boolean;
}

export class ConsentPurposeParamsDto {
  @ApiProperty({ enum: OPTIONAL_PURPOSES })
  @IsIn(OPTIONAL_PURPOSES)
  purpose!: (typeof OPTIONAL_PURPOSES)[number];
}

export class SessionResponseDto {
  @ApiProperty({ description: 'JWT HS256 para `Authorization: Bearer` (15 min)' }) accessToken!: string;
  @ApiProperty({ example: 'Bearer' }) tokenType!: 'Bearer';
  @ApiProperty({ example: '2026-12-13T15:15:00.000Z' }) accessTokenExpiresAt!: string;
  @ApiProperty({ format: 'uuid' }) customerId!: string;

  static from(session: SessionTokens): SessionResponseDto {
    return {
      accessToken: session.accessToken,
      tokenType: 'Bearer',
      accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(),
      customerId: session.customerId,
    };
  }
}

export class ConsentResponseDto {
  @ApiProperty() purpose!: string;
  @ApiProperty() granted!: boolean;
  @ApiProperty({ nullable: true, type: String }) updatedAt!: string | null;

  static from(state: ConsentState): ConsentResponseDto {
    return {
      purpose: state.purpose,
      granted: state.granted,
      updatedAt: state.updatedAt?.toISOString() ?? null,
    };
  }
}

export class ProfileResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty() emailVerified!: boolean;
  @ApiProperty() firstName!: string;
  @ApiProperty() lastName!: string;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
  @ApiProperty({ nullable: true, type: DocumentDto }) document!: DocumentDto | null;
  @ApiProperty({ type: [ConsentResponseDto] }) consents!: ConsentResponseDto[];
  @ApiProperty() createdAt!: string;
  @ApiProperty() version!: number;

  static from(view: CustomerProfileView): ProfileResponseDto {
    return {
      id: view.id,
      email: view.email,
      emailVerified: view.emailVerified,
      firstName: view.firstName,
      lastName: view.lastName,
      phone: view.phone,
      document: view.document === null ? null : { type: view.document.type, number: view.document.number },
      consents: view.consents.map(ConsentResponseDto.from),
      createdAt: view.createdAt.toISOString(),
      version: view.version,
    };
  }
}
