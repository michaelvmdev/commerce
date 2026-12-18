import { Module, ServiceUnavailableException } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { type Clock } from '@commerce/kernel';
import { AppConfig } from '../../config/app-config';
import { CLOCK } from '../../shared/application/tokens';
import {
  ChangePasswordHandler,
  GetProfileHandler,
  RequestPasswordResetHandler,
  ResendVerificationHandler,
  ResetPasswordHandler,
  SetConsentHandler,
  UpdateProfileHandler,
  VerifyEmailHandler,
} from './application/account';
import { ChangeAddressBookHandler, ListAddressesHandler } from './application/addresses';
import {
  LoginCustomerHandler,
  LogoutCustomerHandler,
  RefreshCustomerSessionHandler,
  RegisterCustomerHandler,
} from './application/authentication';
import {
  CUSTOMER_AUTH_SETTINGS,
  CUSTOMER_TOKEN_ISSUER,
  type CustomerAuthSettings,
  type CustomerTokenIssuer,
  GUEST_ORDER_LINKER,
  PASSWORD_HASHER,
  SECURE_RANDOM,
} from './application/ports';
import { GuestOrderLinking } from './application/guest-orders';
import {
  CancelMyAccountHandler,
  CompleteDataSubjectRequestHandler,
  ExportDataSubjectRequestHandler,
  ExportMyDataHandler,
  GetDataSubjectRequestHandler,
  ListDataSubjectRequestsHandler,
  RegisterDataSubjectRequestHandler,
  RejectDataSubjectRequestHandler,
  StartDataSubjectRequestHandler,
} from './application/privacy';
import {
  DATA_SUBJECT_REQUEST_QUERIES,
  DATA_SUBJECT_REQUEST_REPOSITORY,
  PERSONAL_DATA_VAULT,
} from './application/privacy-ports';
import { AccountLinks, CustomerSessions } from './application/session.service';
import { DEFAULT_LOCKOUT_POLICY } from './domain/customer';
import {
  ADDRESS_BOOK_REPOSITORY,
  CONSENT_REPOSITORY,
  CUSTOMER_REPOSITORY,
  LOGIN_ATTEMPT_LOG,
  ONE_TIME_TOKEN_REPOSITORY,
  REFRESH_TOKEN_REPOSITORY,
} from './domain/repositories';
import {
  CUSTOMER_TOKENS,
  CustomerAuthGuard,
  CustomerIdentityEnabledGuard,
  OptionalCustomerAuthGuard,
} from './infrastructure/http/customer-auth';
import { CustomerAddressesController } from './infrastructure/http/addresses.controller';
import {
  CustomerAccountController,
  CustomerAuthController,
} from './infrastructure/http/customers.controllers';
import {
  PrismaConsentRepository,
  PrismaCustomerRefreshTokenRepository,
  PrismaCustomerRepository,
  PrismaLoginAttemptLog,
  PrismaOneTimeTokenRepository,
} from './infrastructure/persistence/prisma-customers.repositories';
import { PrismaAddressBookRepository } from './infrastructure/persistence/prisma-address-book';
import {
  PrismaDataSubjectRequestQueries,
  PrismaDataSubjectRequestRepository,
  PrismaPersonalDataVault,
} from './infrastructure/persistence/prisma-privacy';
import { PrismaGuestOrderLinker } from './infrastructure/persistence/prisma-guest-orders';
import {
  CustomerPrivacyController,
  DataRequestsBackofficeController,
} from './infrastructure/http/privacy.controllers';
import {
  Argon2PasswordHasher,
  HmacCustomerTokens,
  NodeSecureRandom,
} from './infrastructure/security/customer-security';

/**
 * Clientes de la tienda (doc 08): identidad propia (registro, login, refresh rotado,
 * verificación de correo, recuperación de contraseña), perfil, libreta de direcciones con Ubigeo
 * consentimientos y derechos ARCO con anonimización (Ley 29733).
 */
@Module({
  imports: [CqrsModule],
  controllers: [
    CustomerAuthController,
    CustomerAccountController,
    CustomerAddressesController,
    CustomerPrivacyController,
    DataRequestsBackofficeController,
  ],
  providers: [
    { provide: CUSTOMER_REPOSITORY, useClass: PrismaCustomerRepository },
    { provide: REFRESH_TOKEN_REPOSITORY, useClass: PrismaCustomerRefreshTokenRepository },
    { provide: ONE_TIME_TOKEN_REPOSITORY, useClass: PrismaOneTimeTokenRepository },
    { provide: CONSENT_REPOSITORY, useClass: PrismaConsentRepository },
    { provide: LOGIN_ATTEMPT_LOG, useClass: PrismaLoginAttemptLog },
    { provide: ADDRESS_BOOK_REPOSITORY, useClass: PrismaAddressBookRepository },
    { provide: DATA_SUBJECT_REQUEST_REPOSITORY, useClass: PrismaDataSubjectRequestRepository },
    { provide: DATA_SUBJECT_REQUEST_QUERIES, useClass: PrismaDataSubjectRequestQueries },
    { provide: PERSONAL_DATA_VAULT, useClass: PrismaPersonalDataVault },
    { provide: PASSWORD_HASHER, useClass: Argon2PasswordHasher },
    { provide: GUEST_ORDER_LINKER, useClass: PrismaGuestOrderLinker },
    GuestOrderLinking,
    { provide: SECURE_RANDOM, useClass: NodeSecureRandom },
    {
      provide: CUSTOMER_TOKENS,
      inject: [AppConfig, CLOCK],
      useFactory: (config: AppConfig, clock: Clock) =>
        config.customerAuth.tokenSecret === null
          ? null
          : new HmacCustomerTokens(config.customerAuth.tokenSecret, clock),
    },
    {
      provide: CUSTOMER_TOKEN_ISSUER,
      inject: [CUSTOMER_TOKENS],
      // Los guards cortan antes con 503; esto solo protege de un uso sin configurar.
      useFactory: (tokens: HmacCustomerTokens | null): CustomerTokenIssuer =>
        tokens ?? {
          issue: () => Promise.reject(new ServiceUnavailableException('Cuentas de clientes no configuradas')),
        },
    },
    {
      provide: CUSTOMER_AUTH_SETTINGS,
      inject: [AppConfig],
      useFactory: (config: AppConfig): CustomerAuthSettings => ({
        refreshTokenTtlMs: 30 * 86_400_000,
        emailVerificationTtlMs: 24 * 3_600_000,
        passwordResetTtlMs: 60 * 60_000,
        emailCooldownMs: 60_000,
        lockout: DEFAULT_LOCKOUT_POLICY,
        storefrontUrl: config.customerAuth.storefrontUrl,
      }),
    },
    CustomerIdentityEnabledGuard,
    CustomerAuthGuard,
    OptionalCustomerAuthGuard,
    CustomerSessions,
    AccountLinks,
    RegisterCustomerHandler,
    LoginCustomerHandler,
    RefreshCustomerSessionHandler,
    LogoutCustomerHandler,
    VerifyEmailHandler,
    ResendVerificationHandler,
    RequestPasswordResetHandler,
    ResetPasswordHandler,
    ChangePasswordHandler,
    UpdateProfileHandler,
    SetConsentHandler,
    GetProfileHandler,
    ListAddressesHandler,
    ChangeAddressBookHandler,
    ExportMyDataHandler,
    CancelMyAccountHandler,
    RegisterDataSubjectRequestHandler,
    StartDataSubjectRequestHandler,
    CompleteDataSubjectRequestHandler,
    RejectDataSubjectRequestHandler,
    ListDataSubjectRequestsHandler,
    GetDataSubjectRequestHandler,
    ExportDataSubjectRequestHandler,
  ],
  // El carrito (y luego el checkout) identifica al cliente con el mismo JWT.
  exports: [CUSTOMER_TOKENS, CustomerAuthGuard, OptionalCustomerAuthGuard],
})
export class CustomersModule {}
