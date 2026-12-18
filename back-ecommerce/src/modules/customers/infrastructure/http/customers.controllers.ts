import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { type Request, type Response } from 'express';
import { type DomainError, type Result } from '@commerce/kernel';
import { AppConfig } from '../../../../config/app-config';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  ChangePasswordCommand,
  type CustomerProfileView,
  GetProfileQuery,
  RequestPasswordResetCommand,
  ResendVerificationCommand,
  ResetPasswordCommand,
  SetConsentCommand,
  UpdateProfileCommand,
  VerifyEmailCommand,
} from '../../application/account';
import {
  LoginCustomerCommand,
  LogoutCustomerCommand,
  RefreshCustomerSessionCommand,
  RegisterCustomerCommand,
} from '../../application/authentication';
import { type SessionTokens } from '../../application/session.service';
import { type ConsentState } from '../../domain/consent';
import { type ProfilePatch } from '../../domain/customer';
import { type VerifiedCustomer } from '../security/customer-security';
import {
  assertCsrf,
  clearSessionCookies,
  clientContext,
  CurrentCustomer,
  CustomerAuth,
  CustomerIdentityEnabledGuard,
  readCookie,
  REFRESH_COOKIE,
  setSessionCookies,
} from './customer-auth';
import {
  ChangePasswordRequestDto,
  ConsentPurposeParamsDto,
  ConsentResponseDto,
  ForgotPasswordRequestDto,
  LoginRequestDto,
  ProfileResponseDto,
  RegisterRequestDto,
  ResetPasswordRequestDto,
  SessionResponseDto,
  SetConsentRequestDto,
  TokenRequestDto,
  UpdateProfileRequestDto,
} from './customer-dtos';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';

type SessionResult = Result<SessionTokens, DomainError>;

/**
 * Cuenta del cliente: registro, sesión y recuperación. El refresh token viaja SOLO en la
 * cookie `httpOnly` `shop_refresh`; el access token, en el cuerpo (el BFF lo guarda del lado
 * del servidor). Sin `CUSTOMER_TOKEN_SECRET` todo responde 503.
 */
@ApiTags('clientes · cuenta')
@Public()
@UseGuards(CustomerIdentityEnabledGuard)
@Controller('customers/auth')
export class CustomerAuthController {
  constructor(
    private readonly commands: CommandBus,
    private readonly config: AppConfig,
  ) {}

  @Post('register')
  @RateLimit(RATE_LIMITS.customerRegister)
  @ApiCreatedResponse({
    type: SessionResponseDto,
    description: 'Crea la cuenta, envía la verificación y abre sesión',
  })
  @ApiConflictResponse({ description: 'customers.email_taken' })
  async register(
    @Body() body: RegisterRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionResponseDto> {
    const result = await this.commands.execute<RegisterCustomerCommand, SessionResult>(
      new RegisterCustomerCommand(
        {
          email: body.email,
          password: body.password,
          firstName: body.firstName,
          lastName: body.lastName,
          phone: body.phone ?? null,
          acceptTerms: body.acceptTerms,
          acceptPrivacy: body.acceptPrivacy,
          marketingEmail: body.marketingEmail === true,
        },
        clientContext(request),
      ),
    );
    return this.startSession(response, unwrapOrThrow(result));
  }

  @Post('login')
  @RateLimit(RATE_LIMITS.customerLogin)
  @HttpCode(200)
  @ApiOkResponse({
    type: SessionResponseDto,
    description: 'Además fija las cookies shop_refresh y shop_csrf',
  })
  async login(
    @Body() body: LoginRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionResponseDto> {
    const result = await this.commands.execute<LoginCustomerCommand, SessionResult>(
      new LoginCustomerCommand(body.email, body.password, clientContext(request)),
    );
    return this.startSession(response, unwrapOrThrow(result));
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiOkResponse({
    type: SessionResponseDto,
    description: 'Requiere la cookie shop_refresh y la cabecera X-CSRF-Token',
  })
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionResponseDto> {
    assertCsrf(request);
    const result = await this.commands.execute<RefreshCustomerSessionCommand, SessionResult>(
      new RefreshCustomerSessionCommand(readCookie(request, REFRESH_COOKIE) ?? '', clientContext(request)),
    );
    if (!result.ok) clearSessionCookies(response, this.config.customerAuth.cookieSecure);
    return this.startSession(response, unwrapOrThrow(result));
  }

  @Post('logout')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Revoca la sesión y borra las cookies' })
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    assertCsrf(request);
    await this.commands.execute(new LogoutCustomerCommand(readCookie(request, REFRESH_COOKIE)));
    clearSessionCookies(response, this.config.customerAuth.cookieSecure);
  }

  @Post('verify-email')
  @RateLimit(RATE_LIMITS.oneTimeToken)
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Correo verificado (el enlace sirve una vez)' })
  async verifyEmail(@Body() body: TokenRequestDto): Promise<void> {
    unwrapOrThrow(
      await this.commands.execute<VerifyEmailCommand, Result<void, DomainError>>(
        new VerifyEmailCommand(body.token),
      ),
    );
  }

  @Post('password/forgot')
  @RateLimit(RATE_LIMITS.passwordForgot)
  @HttpCode(202)
  @ApiAcceptedResponse({ description: 'Siempre 202: no revela si el correo tiene cuenta' })
  async forgotPassword(@Body() body: ForgotPasswordRequestDto, @Req() request: Request): Promise<void> {
    await this.commands.execute(new RequestPasswordResetCommand(body.email, clientContext(request)));
  }

  @Post('password/reset')
  @RateLimit(RATE_LIMITS.oneTimeToken)
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Contraseña cambiada; se cierran todas las sesiones' })
  async resetPassword(@Body() body: ResetPasswordRequestDto): Promise<void> {
    unwrapOrThrow(
      await this.commands.execute<ResetPasswordCommand, Result<void, DomainError>>(
        new ResetPasswordCommand(body.token, body.newPassword),
      ),
    );
  }

  private startSession(response: Response, session: SessionTokens): SessionResponseDto {
    setSessionCookies(response, session, this.config.customerAuth.cookieSecure);
    return SessionResponseDto.from(session);
  }
}

/** Datos del cliente autenticado: perfil, contraseña y consentimientos (Ley 29733). */
@ApiTags('clientes · mi cuenta')
@CustomerAuth()
@Controller('customers/me')
export class CustomerAccountController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    private readonly config: AppConfig,
  ) {}

  @Get()
  @ApiOkResponse({ type: ProfileResponseDto })
  async profile(@CurrentCustomer() customer: VerifiedCustomer): Promise<ProfileResponseDto> {
    return ProfileResponseDto.from(await this.loadProfile(customer.customerId));
  }

  @Patch()
  @ApiOkResponse({ type: ProfileResponseDto })
  @ApiConflictResponse({ description: 'customers.version_mismatch' })
  async updateProfile(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Body() body: UpdateProfileRequestDto,
  ): Promise<ProfileResponseDto> {
    const patch: ProfilePatch = {
      ...(body.firstName === undefined ? {} : { firstName: body.firstName }),
      ...(body.lastName === undefined ? {} : { lastName: body.lastName }),
      ...(body.phone === undefined ? {} : { phone: body.phone }),
      ...(body.document === undefined ? {} : { document: body.document }),
    };
    unwrapOrThrow(
      await this.commands.execute<UpdateProfileCommand, Result<{ version: number }, DomainError>>(
        new UpdateProfileCommand(customer.customerId, body.version, patch),
      ),
    );
    return ProfileResponseDto.from(await this.loadProfile(customer.customerId));
  }

  @Post('password')
  @HttpCode(200)
  @ApiOkResponse({ type: SessionResponseDto, description: 'Cierra las demás sesiones y abre una nueva' })
  async changePassword(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Body() body: ChangePasswordRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionResponseDto> {
    const session = unwrapOrThrow(
      await this.commands.execute<ChangePasswordCommand, SessionResult>(
        new ChangePasswordCommand(
          customer.customerId,
          body.currentPassword,
          body.newPassword,
          clientContext(request),
        ),
      ),
    );
    setSessionCookies(response, session, this.config.customerAuth.cookieSecure);
    return SessionResponseDto.from(session);
  }

  @Post('email-verification')
  @HttpCode(202)
  @ApiAcceptedResponse({ description: '`sent: false` si el correo ya estaba verificado' })
  async resendVerification(@CurrentCustomer() customer: VerifiedCustomer): Promise<{ sent: boolean }> {
    return unwrapOrThrow(
      await this.commands.execute<ResendVerificationCommand, Result<{ sent: boolean }, DomainError>>(
        new ResendVerificationCommand(customer.customerId),
      ),
    );
  }

  @Get('consents')
  @ApiOkResponse({ type: [ConsentResponseDto] })
  async consents(@CurrentCustomer() customer: VerifiedCustomer): Promise<ConsentResponseDto[]> {
    return (await this.loadProfile(customer.customerId)).consents.map(ConsentResponseDto.from);
  }

  @Put('consents/:purpose')
  @ApiOkResponse({
    type: [ConsentResponseDto],
    description: 'Solo finalidades opcionales (marketing, perfilado…)',
  })
  async setConsent(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() { purpose }: ConsentPurposeParamsDto,
    @Body() body: SetConsentRequestDto,
    @Req() request: Request,
  ): Promise<ConsentResponseDto[]> {
    const states = unwrapOrThrow(
      await this.commands.execute<SetConsentCommand, Result<ConsentState[], DomainError>>(
        new SetConsentCommand(customer.customerId, purpose, body.granted, clientContext(request)),
      ),
    );
    return states.map(ConsentResponseDto.from);
  }

  private async loadProfile(customerId: string): Promise<CustomerProfileView> {
    return unwrapOrThrow(
      await this.queries.execute<GetProfileQuery, Result<CustomerProfileView, DomainError>>(
        new GetProfileQuery(customerId),
      ),
    );
  }
}
