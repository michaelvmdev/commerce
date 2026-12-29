import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CqrsModule } from '@nestjs/cqrs';
import { type Clock, type IdGenerator } from '@commerce/kernel';
import { AppConfig } from '../../config/app-config';
import { ACCESS_TOKEN_VERIFIER } from '../../shared/application/auth';
import { CLOCK, ID_GENERATOR } from '../../shared/application/tokens';
import { StaffAuthGuard } from '../../shared/infrastructure/auth/staff-auth';
import {
  ChangePasswordHandler,
  ConfirmTotpEnrollmentHandler,
  GetCurrentUserHandler,
  StartTotpEnrollmentHandler,
} from './application/account';
import { LoginHandler, LogoutHandler, RefreshSessionHandler } from './application/authentication';
import {
  ACCESS_TOKEN_ISSUER,
  IAM_SETTINGS,
  type IamSettings,
  PASSWORD_HASHER,
  SECURE_RANDOM,
  TOTP_SERVICE,
} from './application/ports';
import { SessionService } from './application/session.service';
import {
  AssignRolesHandler,
  BootstrapAdminHandler,
  CreateStaffUserHandler,
  ReactivateStaffUserHandler,
  ResetStaffPasswordHandler,
  SuspendStaffUserHandler,
} from './application/user-administration';
import {
  GetStaffUserHandler,
  IAM_READ_MODEL,
  ListRolesHandler,
  ListStaffUsersHandler,
} from './application/user-queries';
import {
  LOGIN_ATTEMPT_LOG,
  REFRESH_TOKEN_REPOSITORY,
  ROLE_REPOSITORY,
  STAFF_USER_REPOSITORY,
} from './domain/repositories';
import { DEFAULT_LOCKOUT_POLICY } from './domain/staff-user';
import { AuthController, JwksController } from './infrastructure/http/auth.controller';
import { RolesController, UsersController } from './infrastructure/http/users.controller';
import { PrismaIamReadModel } from './infrastructure/persistence/prisma-iam-read-model';
import {
  PrismaLoginAttemptLog,
  PrismaRefreshTokenRepository,
  PrismaRoleRepository,
  PrismaSigningKeyStore,
  PrismaStaffUserRepository,
} from './infrastructure/persistence/prisma-iam.repositories';
import { Argon2PasswordHasher, NodeSecureRandom } from './infrastructure/security/crypto-adapters';
import { SecretCipher } from './infrastructure/security/secret-cipher';
import { JoseStaffTokens } from './infrastructure/security/staff-tokens';
import { RfcTotpService } from './infrastructure/security/totp';

/**
 * Identidad del personal (proveedor único para ERP y backoffice del e-commerce, doc 17 §3.2).
 * Registra además el guard global: todo endpoint exige JWT salvo `@Public()`.
 */
@Module({
  imports: [CqrsModule],
  controllers: [AuthController, JwksController, UsersController, RolesController],
  providers: [
    // Casos de uso
    SessionService,
    LoginHandler,
    RefreshSessionHandler,
    LogoutHandler,
    GetCurrentUserHandler,
    ChangePasswordHandler,
    StartTotpEnrollmentHandler,
    ConfirmTotpEnrollmentHandler,
    CreateStaffUserHandler,
    BootstrapAdminHandler,
    AssignRolesHandler,
    SuspendStaffUserHandler,
    ReactivateStaffUserHandler,
    ResetStaffPasswordHandler,
    ListStaffUsersHandler,
    GetStaffUserHandler,
    ListRolesHandler,
    // Persistencia
    { provide: IAM_READ_MODEL, useClass: PrismaIamReadModel },
    { provide: STAFF_USER_REPOSITORY, useClass: PrismaStaffUserRepository },
    { provide: ROLE_REPOSITORY, useClass: PrismaRoleRepository },
    { provide: REFRESH_TOKEN_REPOSITORY, useClass: PrismaRefreshTokenRepository },
    { provide: LOGIN_ATTEMPT_LOG, useClass: PrismaLoginAttemptLog },
    PrismaSigningKeyStore,
    // Seguridad
    {
      provide: SecretCipher,
      inject: [AppConfig],
      useFactory: (config: AppConfig) => new SecretCipher(config.iam.encryptionKey),
    },
    { provide: PASSWORD_HASHER, useValue: new Argon2PasswordHasher() },
    { provide: SECURE_RANDOM, useValue: new NodeSecureRandom() },
    {
      provide: TOTP_SERVICE,
      inject: [SecretCipher],
      useFactory: (cipher: SecretCipher) => new RfcTotpService(cipher, 'Commerce ERP'),
    },
    {
      provide: JoseStaffTokens,
      inject: [PrismaSigningKeyStore, SecretCipher, ID_GENERATOR, CLOCK, AppConfig],
      useFactory: (
        store: PrismaSigningKeyStore,
        cipher: SecretCipher,
        ids: IdGenerator,
        clock: Clock,
        config: AppConfig,
      ) =>
        new JoseStaffTokens(store, cipher, ids, clock, {
          issuer: config.iam.issuer,
          accessTokenTtlSeconds: config.iam.accessTokenTtlSeconds,
          audience: 'erp',
        }),
    },
    { provide: ACCESS_TOKEN_ISSUER, useExisting: JoseStaffTokens },
    { provide: ACCESS_TOKEN_VERIFIER, useExisting: JoseStaffTokens },
    {
      provide: IAM_SETTINGS,
      inject: [AppConfig],
      useFactory: (config: AppConfig): IamSettings => ({
        refreshTokenTtlMs: config.iam.refreshTokenTtlMs,
        lockout: DEFAULT_LOCKOUT_POLICY,
      }),
    },
    { provide: APP_GUARD, useClass: StaffAuthGuard },
  ],
})
export class IamModule {}
