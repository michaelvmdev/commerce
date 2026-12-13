import { Inject, Injectable } from '@nestjs/common';
import { type Clock, type IdGenerator } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { mergePermissions } from '../domain/permissions';
import { type ClientContext, RefreshToken } from '../domain/refresh-token';
import {
  REFRESH_TOKEN_REPOSITORY,
  ROLE_REPOSITORY,
  type RefreshTokenRepository,
  type RoleRepository,
} from '../domain/repositories';
import { type PendingStep, type StaffUser } from '../domain/staff-user';
import {
  ACCESS_TOKEN_ISSUER,
  type AccessTokenIssuer,
  IAM_SETTINGS,
  type IamSettings,
  SECURE_RANDOM,
  type SecureRandom,
} from './ports';

/** Lo que recibe el cliente tras autenticarse o refrescar. */
export interface SessionTokens {
  readonly accessToken: string;
  readonly accessTokenExpiresAt: Date;
  readonly refreshToken: string;
  readonly refreshTokenExpiresAt: Date;
  readonly pending: readonly PendingStep[];
}

/** Emite tokens: abre sesiones (familia nueva) y rota refresh tokens. */
@Injectable()
export class SessionService {
  constructor(
    @Inject(ROLE_REPOSITORY) private readonly roles: RoleRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(ACCESS_TOKEN_ISSUER) private readonly issuer: AccessTokenIssuer,
    @Inject(SECURE_RANDOM) private readonly random: SecureRandom,
    @Inject(IAM_SETTINGS) private readonly settings: IamSettings,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Sesión nueva tras el login: el refresh token abre su propia familia. */
  async open(user: StaffUser, client: ClientContext): Promise<SessionTokens> {
    const { token, hash } = this.random.refreshToken();
    const refresh = RefreshToken.issue({
      id: this.ids.next(),
      userId: user.id,
      tokenHash: hash,
      familyId: this.ids.next(),
      now: this.clock.now(),
      ttlMs: this.settings.refreshTokenTtlMs,
      client,
    });
    await this.refreshTokens.save(refresh);
    return this.withAccessToken(user, token, refresh.snapshot().expiresAt);
  }

  /**
   * Rota `current` dentro de su familia. Devuelve `null` si otro request lo rotó primero
   * (el llamador lo trata como reutilización).
   */
  async rotate(user: StaffUser, current: RefreshToken, client: ClientContext): Promise<SessionTokens | null> {
    const { token, hash } = this.random.refreshToken();
    const next = current.rotate({
      id: this.ids.next(),
      tokenHash: hash,
      now: this.clock.now(),
      ttlMs: this.settings.refreshTokenTtlMs,
      client,
    });
    if (!(await this.refreshTokens.saveRotation(current, next))) return null;
    return this.withAccessToken(user, token, next.snapshot().expiresAt);
  }

  private async withAccessToken(
    user: StaffUser,
    refreshToken: string,
    refreshTokenExpiresAt: Date,
  ): Promise<SessionTokens> {
    const permissions = mergePermissions(await this.roles.findByCodes(user.roleCodes));
    const pending = user.pendingSteps;
    const { token, expiresAt } = await this.issuer.issue({
      userId: user.id,
      email: user.email.value,
      name: user.fullName,
      // Con 2FA activo el login lo exige siempre, así que toda sesión de ese usuario usó `otp`.
      amr: user.isTotpEnabled ? ['pwd', 'otp'] : ['pwd'],
      pending,
      permissions,
    });
    return {
      accessToken: token,
      accessTokenExpiresAt: expiresAt,
      refreshToken,
      refreshTokenExpiresAt,
      pending,
    };
  }
}
