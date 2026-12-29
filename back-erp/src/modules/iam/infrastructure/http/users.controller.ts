import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PageMetaDto, PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  AssignRolesCommand,
  CreateStaffUserCommand,
  type CreatedStaffUser,
  ReactivateStaffUserCommand,
  type ResetStaffPassword,
  ResetStaffPasswordCommand,
  SuspendStaffUserCommand,
} from '../../application/user-administration';
import {
  GetStaffUserQuery,
  ListRolesQuery,
  ListStaffUsersQuery,
  type Page,
  type RoleView,
  type StaffUserDetailView,
  type StaffUserSummaryView,
} from '../../application/user-queries';

const USER_STATUSES = ['invited', 'active', 'suspended', 'deactivated'] as const;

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

class ListUsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Correo o nombre' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
  @ApiPropertyOptional({ enum: USER_STATUSES })
  @IsOptional()
  @IsIn(USER_STATUSES)
  status?: (typeof USER_STATUSES)[number];
  @ApiPropertyOptional({ example: 'sales' }) @IsOptional() @Matches(ROLE_CODE) role?: string;
}

class StaffUserSummaryResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty({ enum: USER_STATUSES }) status!: string;
  @ApiProperty({ type: [String] }) roles!: string[];
  @ApiProperty() totpEnabled!: boolean;
  @ApiProperty({ description: 'Debe cambiar la contraseña temporal al entrar' }) mustChangePassword!: boolean;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Bloqueada por intentos fallidos',
  })
  lockedUntil!: Date | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lastLoginAt!: Date | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

class StaffUserPageResponseDto extends PageMetaDto {
  @ApiProperty({ type: [StaffUserSummaryResponseDto] }) items!: StaffUserSummaryResponseDto[];
}

class StaffLoginAttemptResponseDto {
  @ApiProperty({ type: String, format: 'date-time' }) at!: Date;
  @ApiProperty() succeeded!: boolean;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ type: String, nullable: true }) ip!: string | null;
}

class StaffUserDetailResponseDto extends StaffUserSummaryResponseDto {
  @ApiProperty({ type: [String] }) permissions!: string[];
  @ApiProperty({ description: 'Sesiones vigentes (refresh tokens sin revocar)' }) activeSessions!: number;
  @ApiProperty({ type: [StaffLoginAttemptResponseDto] }) recentLogins!: StaffLoginAttemptResponseDto[];
}

class StaffPasswordResetResponseDto {
  @ApiProperty({ description: 'Se muestra UNA sola vez; el usuario debe cambiarla al entrar' })
  temporaryPassword!: string;
}

class IamPermissionResponseDto {
  @ApiProperty({ example: 'erp:inventory.read' }) code!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
}

class IamRoleResponseDto {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty() isSystem!: boolean;
  @ApiProperty({ type: [IamPermissionResponseDto] }) permissions!: IamPermissionResponseDto[];
  @ApiProperty() userCount!: number;
}

/** Catálogo de roles con sus permisos (para asignarlos). */
@ApiTags('users')
@Controller('roles')
@StaffAuth()
@RequirePermissions('erp:users.manage')
export class RolesController {
  constructor(private readonly queryBus: QueryBus) {}

  @Get()
  @ApiOkResponse({ type: [IamRoleResponseDto] })
  list(): Promise<RoleView[]> {
    return this.queryBus.execute<ListRolesQuery, RoleView[]>(new ListRolesQuery());
  }
}

/** Gestión del personal (alta, roles, suspensión y contraseña). */
@ApiTags('users')
@Controller('users')
@StaffAuth()
@RequirePermissions('erp:users.manage')
export class UsersController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @Get()
  @ApiOkResponse({ type: StaffUserPageResponseDto })
  list(@Query() query: ListUsersQueryDto): Promise<Page<StaffUserSummaryView>> {
    return this.queryBus.execute<ListStaffUsersQuery, Page<StaffUserSummaryView>>(
      new ListStaffUsersQuery({
        q: query.q,
        status: query.status,
        role: query.role,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
  }

  @Get(':id')
  @ApiOkResponse({ type: StaffUserDetailResponseDto })
  async get(@Param() params: UserIdParamsDto): Promise<StaffUserDetailView> {
    return unwrapOrThrow(
      await this.queryBus.execute<GetStaffUserQuery, Result<StaffUserDetailView, DomainError>>(
        new GetStaffUserQuery(params.id),
      ),
    );
  }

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

  @Post(':id/suspend')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Cuenta suspendida; sus sesiones se cierran' })
  async suspend(@Param() params: UserIdParamsDto, @CurrentStaff() staff: AuthenticatedStaff): Promise<void> {
    unwrapOrThrow(
      await this.commandBus.execute<SuspendStaffUserCommand, Result<void, DomainError>>(
        new SuspendStaffUserCommand(staff.userId, params.id),
      ),
    );
  }

  @Post(':id/reactivate')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Cuenta reactivada' })
  async reactivate(
    @Param() params: UserIdParamsDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<void> {
    unwrapOrThrow(
      await this.commandBus.execute<ReactivateStaffUserCommand, Result<void, DomainError>>(
        new ReactivateStaffUserCommand(staff.userId, params.id),
      ),
    );
  }

  @Post(':id/password-reset')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: StaffPasswordResetResponseDto })
  async resetPassword(
    @Param() params: UserIdParamsDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ResetStaffPassword> {
    return unwrapOrThrow(
      await this.commandBus.execute<ResetStaffPasswordCommand, Result<ResetStaffPassword, DomainError>>(
        new ResetStaffPasswordCommand(staff.userId, params.id),
      ),
    );
  }
}
