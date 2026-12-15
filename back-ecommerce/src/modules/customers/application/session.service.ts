import { Inject, Injectable } from '@nestjs/common';
import { type Clock, type IdGenerator } from '@commerce/kernel';
import { NOTIFIER, type Notifier } from '../../../shared/application/notifications';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { type Customer } from '../domain/customer';
import {
  ONE_TIME_TOKEN_REPOSITORY,
  type OneTimeTokenKind,
  type OneTimeTokenRepository,
  REFRESH_TOKEN_REPOSITORY,
  type RefreshTokenRepository,
} from '../domain/repositories';
import { type ClientContext, OneTimeToken, RefreshToken } from '../domain/session';
import { storefrontLink } from './account-emails';
import {
  CUSTOMER_AUTH_SETTINGS,
  CUSTOMER_TOKEN_ISSUER,
  type CustomerAuthSettings,
  type CustomerTokenIssuer,
  SECURE_RANDOM,
  type SecureRandom,
} from './ports';

/** Lo que recibe el cliente tras autenticarse o refrescar. */
export interface SessionTokens {
  readonly customerId: string;
  readonly accessToken: string;
  readonly accessTokenExpiresAt: Date;
  readonly refreshToken: string;
  readonly refreshTokenExpiresAt: Date;
}

/** Emite tokens: abre sesiones (familia nueva) y rota refresh tokens. */
@Injectable()
export class CustomerSessions {
  constructor(
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(CUSTOMER_TOKEN_ISSUER) private readonly issuer: CustomerTokenIssuer,
    @Inject(SECURE_RANDOM) private readonly random: SecureRandom,
    @Inject(CUSTOMER_AUTH_SETTINGS) private readonly settings: CustomerAuthSettings,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Sesión nueva (registro, login, cambio de contraseña): el refresh token abre su familia. */
  async open(customer: Customer, client: ClientContext): Promise<SessionTokens> {
    const { token, hash } = this.random.opaqueToken();
    const refresh = RefreshToken.issue({
      id: this.ids.next(),
      customerId: customer.id,
      tokenHash: hash,
      familyId: this.ids.next(),
      now: this.clock.now(),
      ttlMs: this.settings.refreshTokenTtlMs,
      client,
    });
    await this.refreshTokens.save(refresh);
    return this.withAccessToken(customer, token, refresh.snapshot().expiresAt);
  }

  /** Rota `current`; `null` si otro request lo rotó primero (se trata como reutilización). */
  async rotate(
    customer: Customer,
    current: RefreshToken,
    client: ClientContext,
  ): Promise<SessionTokens | null> {
    const { token, hash } = this.random.opaqueToken();
    const next = current.rotate({
      id: this.ids.next(),
      tokenHash: hash,
      now: this.clock.now(),
      ttlMs: this.settings.refreshTokenTtlMs,
      client,
    });
    if (!(await this.refreshTokens.saveRotation(current, next))) return null;
    return this.withAccessToken(customer, token, next.snapshot().expiresAt);
  }

  private async withAccessToken(
    customer: Customer,
    refreshToken: string,
    refreshTokenExpiresAt: Date,
  ): Promise<SessionTokens> {
    const { token, expiresAt } = await this.issuer.issue({
      customerId: customer.id,
      email: customer.email,
      emailVerified: customer.isEmailVerified,
    });
    return {
      customerId: customer.id,
      accessToken: token,
      accessTokenExpiresAt: expiresAt,
      refreshToken,
      refreshTokenExpiresAt,
    };
  }
}

/**
 * Enlaces por correo (verificar correo, restablecer contraseña) por el módulo `notifications`.
 * El envío es de mejor esfuerzo: el enlace es secreto y no se guarda en el registro de envíos,
 * así que si el proveedor falla no se reintenta: el cliente pide otro enlace.
 */
@Injectable()
export class AccountLinks {
  constructor(
    @Inject(ONE_TIME_TOKEN_REPOSITORY) private readonly links: OneTimeTokenRepository,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(SECURE_RANDOM) private readonly random: SecureRandom,
    @Inject(CUSTOMER_AUTH_SETTINGS) private readonly settings: CustomerAuthSettings,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** `false` si se envió uno del mismo tipo hace muy poco (no se envía otro). */
  async send(
    kind: OneTimeTokenKind,
    customer: Customer,
    requestedIp: string | null = null,
  ): Promise<boolean> {
    const now = this.clock.now();
    const last = await this.links.lastIssuedAt(kind, customer.id);
    if (last !== null && now.getTime() - last.getTime() < this.settings.emailCooldownMs) return false;

    const ttlMs =
      kind === 'email_verification' ? this.settings.emailVerificationTtlMs : this.settings.passwordResetTtlMs;
    const { token, hash } = this.random.opaqueToken();
    const link = OneTimeToken.issue({
      id: this.ids.next(),
      customerId: customer.id,
      tokenHash: hash,
      email: customer.email,
      now,
      ttlMs,
    });
    await this.links.save(kind, link, requestedIp);

    const { firstName } = customer.snapshot();
    const verification = kind === 'email_verification';
    const url = storefrontLink(
      this.settings.storefrontUrl,
      verification ? 'cuenta/verificar-correo' : 'cuenta/restablecer-contrasena',
      token,
    );
    await this.notifier.notify({
      template: verification ? 'email_verification' : 'password_reset',
      to: customer.email,
      customerId: customer.id,
      idempotencyKey: `${kind}:${link.snapshot().id}`,
      source: { type: `customer.${kind}`, id: customer.id },
      variables: verification
        ? { firstName, link: url, hours: Math.round(ttlMs / 3_600_000) }
        : { firstName, link: url, minutes: Math.round(ttlMs / 60_000) },
      sensitive: ['link'],
    });
    return true;
  }

  /** Busca y consume un enlace; `null` si no existe. */
  async find(kind: OneTimeTokenKind, token: string): Promise<OneTimeToken | null> {
    return this.links.findByHash(kind, this.random.hash(token));
  }

  async markUsed(kind: OneTimeTokenKind, link: OneTimeToken): Promise<void> {
    await this.links.save(kind, link);
  }
}
