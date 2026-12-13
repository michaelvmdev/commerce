import { Controller, Get, Header, Module } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { type AuthenticatedStaff } from '../../shared/application/auth';
import { CurrentStaff, StaffAuth } from '../../shared/infrastructure/auth/staff-auth';

const ECOMMERCE_PERMISSION_PREFIX = 'ecommerce:';

class BackofficeIdentityResponseDto {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ example: 'ana@empresa.pe' }) email!: string;
  @ApiProperty({ example: 'Ana Torres' }) name!: string;
  @ApiProperty({ enum: ['pwd', 'otp'], isArray: true, description: 'Métodos usados al iniciar sesión' })
  amr!: string[];
  @ApiProperty({
    isArray: true,
    example: ['ecommerce:catalog.publish'],
    description: 'Solo los permisos del e-commerce (`ecommerce:`)',
  })
  permissions!: string[];

  static from(staff: AuthenticatedStaff): BackofficeIdentityResponseDto {
    return {
      userId: staff.userId,
      email: staff.email,
      name: staff.name,
      amr: [...staff.amr],
      permissions: staff.permissions.filter((code) => code.startsWith(ECOMMERCE_PERMISSION_PREFIX)),
    };
  }
}

/**
 * Secciones del backoffice (`front-erp`) servidas por el e-commerce. `GET /backoffice/me`
 * permite al BFF comprobar que este back acepta el token del personal y con qué permisos.
 */
@ApiTags('backoffice')
@StaffAuth()
@Controller('backoffice')
export class BackofficeController {
  @Get('me')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: BackofficeIdentityResponseDto })
  me(@CurrentStaff() staff: AuthenticatedStaff): BackofficeIdentityResponseDto {
    return BackofficeIdentityResponseDto.from(staff);
  }
}

@Module({ controllers: [BackofficeController] })
export class BackofficeModule {}
