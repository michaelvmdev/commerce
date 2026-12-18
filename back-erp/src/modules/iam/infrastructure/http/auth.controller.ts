import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { type Request, type Response } from 'express';
import { type DomainError, type Result } from '@commerce/kernel';
import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  AllowPendingSteps,
  CurrentStaff,
  Public,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  ChangePasswordCommand,
  ConfirmTotpEnrollmentCommand,
  type CurrentUserView,
  GetCurrentUserQuery,
  StartTotpEnrollmentCommand,
  type TotpEnrollment,
} from '../../application/account';
import { LoginCommand, LogoutCommand, RefreshSessionCommand } from '../../application/authentication';
import { type SessionTokens } from '../../application/session.service';
import { JoseStaffTokens } from '../security/staff-tokens';
import {
  assertCsrf,
  clearSessionCookies,
  clientContext,
  readCookie,
  REFRESH_COOKIE,
  setSessionCookies,
} from './session-cookies';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';

const PENDING_STEPS = ['password_change', 'totp_enrollment'];

class LoginRequestDto {
  @ApiProperty({ example: 'admin@empresa.pe' })
  @IsString()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ example: 'una frase larga y fácil de recordar' })
  @IsString()
  @Length(1, 128)
  password!: string;

  @ApiPropertyOptional({
    description: 'Código de 6 dígitos de la app autenticadora (si tiene 2FA)',
    example: '123456',
  })
  @IsOptional()
  @Matches(/^\d{6}$/, { message: 'totpCode debe tener 6 dígitos' })
  totpCode?: string;
}

class ChangePasswordRequestDto {
  @ApiProperty() @IsString() @Length(1, 128) currentPassword!: string;
  @ApiProperty({ minLength: 12, maxLength: 128 }) @IsString() @Length(1, 128) newPassword!: string;
}

class TotpCodeRequestDto {
  @ApiProperty({ example: '123456' })
  @Matches(/^\d{6}$/, { message: 'code debe tener 6 dígitos' })
  code!: string;
}

class SessionResponseDto {
  @ApiProperty({ description: 'JWT ES256 para `Authorization: Bearer`' }) accessToken!: string;
  @ApiProperty({ example: 'Bearer' }) tokenType!: 'Bearer';
  @ApiProperty({ example: '2026-12-13T15:15:00.000Z' }) accessTokenExpiresAt!: string;
  @ApiProperty({ enum: PENDING_STEPS, isArray: true, description: 'Pasos obligatorios antes de operar' })
  pending!: string[];

  static from(session: SessionTokens): SessionResponseDto {
    return {
      accessToken: session.accessToken,
      tokenType: 'Bearer',
      accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(),
      pending: [...session.pending],
    };
  }
}

class CurrentUserResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty({ enum: ['invited', 'active', 'suspended', 'deactivated'] }) status!: string;
  @ApiProperty({ type: [String], example: ['admin'] }) roles!: string[];
  @ApiProperty({ type: [String], example: ['erp:users.manage'] }) permissions!: string[];
  @ApiProperty() totpEnabled!: boolean;
  @ApiProperty({ enum: PENDING_STEPS, isArray: true }) pending!: string[];

  static from(view: CurrentUserView): CurrentUserResponseDto {
    return {
      ...view,
      roles: [...view.roles],
      permissions: [...view.permissions],
      pending: [...view.pending],
    };
  }
}

class TotpEnrollmentResponseDto {
  @ApiProperty({ description: 'Secreto base32 para ingresarlo a mano' }) secret!: string;
  @ApiProperty({ description: 'URI otpauth:// para mostrar como código QR' }) otpauthUri!: string;
}

/**
 * Sesión del personal. El refresh token viaja SOLO en cookie `httpOnly`; el access token,
 * en el cuerpo (el BFF lo guarda del lado del servidor y lo reenvía como Bearer).
 */
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
    private readonly config: AppConfig,
  ) {}

  @Public()
  @Post('login')
  @RateLimit(RATE_LIMITS.staffLogin)
  @HttpCode(200)
  @ApiOkResponse({ type: SessionResponseDto, description: 'Además fija las cookies erp_refresh y erp_csrf' })
  async login(
    @Body() body: LoginRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionResponseDto> {
    const result = await this.commandBus.execute<LoginCommand, Result<SessionTokens, DomainError>>(
      new LoginCommand(body.email, body.password, body.totpCode, clientContext(request)),
    );
    return this.startSession(response, unwrapOrThrow(result));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiOkResponse({
    type: SessionResponseDto,
    description: 'Requiere la cookie erp_refresh y la cabecera X-CSRF-Token',
  })
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionResponseDto> {
    assertCsrf(request);
    const result = await this.commandBus.execute<RefreshSessionCommand, Result<SessionTokens, DomainError>>(
      new RefreshSessionCommand(readCookie(request, REFRESH_COOKIE) ?? '', clientContext(request)),
    );
    if (!result.ok) clearSessionCookies(response, this.config.iam.cookieSecure);
    return this.startSession(response, unwrapOrThrow(result));
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Revoca la sesión y borra las cookies' })
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    assertCsrf(request);
    await this.commandBus.execute(new LogoutCommand(readCookie(request, REFRESH_COOKIE)));
    clearSessionCookies(response, this.config.iam.cookieSecure);
  }

  @Get('me')
  @StaffAuth()
  @AllowPendingSteps()
  @ApiOkResponse({ type: CurrentUserResponseDto })
  async me(@CurrentStaff() staff: AuthenticatedStaff): Promise<CurrentUserResponseDto> {
    const result = await this.queryBus.execute<GetCurrentUserQuery, Result<CurrentUserView, DomainError>>(
      new GetCurrentUserQuery(staff.userId),
    );
    return CurrentUserResponseDto.from(unwrapOrThrow(result));
  }

  @Post('password')
  @HttpCode(200)
  @StaffAuth()
  @AllowPendingSteps()
  @ApiOkResponse({ type: SessionResponseDto, description: 'Cierra las demás sesiones y abre una nueva' })
  async changePassword(
    @Body() body: ChangePasswordRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionResponseDto> {
    const result = await this.commandBus.execute<ChangePasswordCommand, Result<SessionTokens, DomainError>>(
      new ChangePasswordCommand(staff.userId, body.currentPassword, body.newPassword, clientContext(request)),
    );
    return this.startSession(response, unwrapOrThrow(result));
  }

  @Post('totp/enrollment')
  @StaffAuth()
  @AllowPendingSteps()
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ type: TotpEnrollmentResponseDto })
  async startTotp(@CurrentStaff() staff: AuthenticatedStaff): Promise<TotpEnrollmentResponseDto> {
    const result = await this.commandBus.execute<
      StartTotpEnrollmentCommand,
      Result<TotpEnrollment, DomainError>
    >(new StartTotpEnrollmentCommand(staff.userId));
    return unwrapOrThrow(result);
  }

  @Post('totp/enrollment/confirm')
  @HttpCode(204)
  @StaffAuth()
  @AllowPendingSteps()
  @ApiNoContentResponse({
    description: '2FA activo. Refresca la sesión para obtener un token sin el paso pendiente',
  })
  async confirmTotp(
    @Body() body: TotpCodeRequestDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<void> {
    unwrapOrThrow(
      await this.commandBus.execute<ConfirmTotpEnrollmentCommand, Result<void, DomainError>>(
        new ConfirmTotpEnrollmentCommand(staff.userId, body.code),
      ),
    );
  }

  private startSession(response: Response, session: SessionTokens): SessionResponseDto {
    setSessionCookies(response, session, this.config.iam.cookieSecure);
    response.setHeader('Cache-Control', 'no-store');
    return SessionResponseDto.from(session);
  }
}

/** Claves públicas para verificar los JWT del personal (las consume back-ecommerce). */
@ApiTags('auth')
@Controller('.well-known')
export class JwksController {
  constructor(@Inject(JoseStaffTokens) private readonly tokens: JoseStaffTokens) {}

  @Public()
  @Get('jwks.json')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOkResponse({ description: 'JSON Web Key Set (RFC 7517) con las claves ES256 activas y en retiro' })
  jwks(): Promise<{ keys: object[] }> {
    return this.tokens.jwks();
  }
}
