import { Body, Controller, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { ApiCreatedResponse, ApiNoContentResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  AssignRolesCommand,
  CreateStaffUserCommand,
  type CreatedStaffUser,
} from '../../application/user-administration';

const ROLE_CODE = /^[a-z][a-z_]{1,39}$/;

class CreateUserRequestDto {
  @ApiProperty({ example: 'luis@empresa.pe' }) @IsString() @MaxLength(254) email!: string;
  @ApiProperty({ example: 'Luis Quispe' }) @IsString() @Length(2, 160) fullName!: string;

  @ApiProperty({ type: [String], example: ['sales'] })
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(ROLE_CODE, { each: true, message: 'código de rol inválido' })
  roles!: string[];
}

class AssignRolesRequestDto {
  @ApiProperty({ type: [String], example: ['sales', 'billing'] })
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(ROLE_CODE, { each: true, message: 'código de rol inválido' })
  roles!: string[];
}

class UserIdParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
}

class CreatedUserResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ description: 'Se muestra UNA sola vez; el usuario debe cambiarla al entrar' })
  temporaryPassword!: string;
}

/** Gestión del personal (alta y roles). */
@ApiTags('users')
@Controller('users')
@StaffAuth()
@RequirePermissions('erp:users.manage')
export class UsersController {
  constructor(private readonly commandBus: CommandBus) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ type: CreatedUserResponseDto })
  async create(
    @Body() body: CreateUserRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<CreatedUserResponseDto> {
    const result = await this.commandBus.execute<
      CreateStaffUserCommand,
      Result<CreatedStaffUser, DomainError>
    >(new CreateStaffUserCommand(staff.userId, body.email, body.fullName, body.roles));
    return unwrapOrThrow(result);
  }

  @Put(':id/roles')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Roles reemplazados; las sesiones del usuario se cierran' })
  async assignRoles(
    @Param() params: UserIdParamsDto,
    @Body() body: AssignRolesRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<void> {
    unwrapOrThrow(
      await this.commandBus.execute<AssignRolesCommand, Result<void, DomainError>>(
        new AssignRolesCommand(staff.userId, params.id, body.roles),
      ),
    );
  }
}
