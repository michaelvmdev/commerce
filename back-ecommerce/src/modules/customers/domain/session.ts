import { DomainError, err, ok, type Result } from '@commerce/kernel';

export interface ClientContext {
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export type RefreshTokenRevocationReason =
  'rotated' | 'logout' | 'reuse_detected' | 'password_changed' | 'account_disabled';

export interface RefreshTokenProps {
  readonly id: string;
  readonly customerId: string;
  /** SHA-256 en hex del token opaco: el token en claro nunca se guarda. */
  readonly tokenHash: string;
  /** Todas las rotaciones de una misma sesión comparten familia. */
  readonly familyId: string;
  readonly parentId: string | null;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly revokedReason: RefreshTokenRevocationReason | null;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly createdAt: Date;
}

/**
 * Refresh token con rotación (misma regla que el `iam` del ERP): cada uso lo revoca
 * (`rotated`) y emite un hijo de la misma familia. Presentar uno ya rotado = robo probable
 * → se revoca toda la familia.
 */
export class RefreshToken {
  private constructor(private props: RefreshTokenProps) {}

  static issue(input: {
    id: string;
    customerId: string;
    tokenHash: string;
    familyId: string;
    parentId?: string | null;
    now: Date;
    ttlMs: number;
    client: ClientContext;
  }): RefreshToken {
    return new RefreshToken({
      id: input.id,
      customerId: input.customerId,
      tokenHash: input.tokenHash,
      familyId: input.familyId,
      parentId: input.parentId ?? null,
      expiresAt: new Date(input.now.getTime() + input.ttlMs),
      revokedAt: null,
      revokedReason: null,
      ip: input.client.ip,
      userAgent: input.client.userAgent,
      createdAt: input.now,
    });
  }

  static restore(props: RefreshTokenProps): RefreshToken {
    return new RefreshToken(props);
  }

  get id(): string {
    return this.props.id;
  }
  get customerId(): string {
    return this.props.customerId;
  }
  get familyId(): string {
    return this.props.familyId;
  }
  get revokedReason(): RefreshTokenRevocationReason | null {
    return this.props.revokedReason;
  }
  get isRevoked(): boolean {
    return this.props.revokedAt !== null;
  }

  isExpired(now: Date): boolean {
    return this.props.expiresAt <= now;
  }

  snapshot(): RefreshTokenProps {
    return this.props;
  }

  /** Revoca este token y devuelve su sucesor en la misma familia. */
  rotate(input: {
    id: string;
    tokenHash: string;
    now: Date;
    ttlMs: number;
    client: ClientContext;
  }): RefreshToken {
    this.props = { ...this.props, revokedAt: input.now, revokedReason: 'rotated' };
    return RefreshToken.issue({
      ...input,
      customerId: this.props.customerId,
      familyId: this.props.familyId,
      parentId: this.props.id,
    });
  }
}

/** Enlace de un solo uso enviado por correo (verificación de correo o restablecer contraseña). */
export interface OneTimeTokenProps {
  readonly id: string;
  readonly customerId: string;
  readonly tokenHash: string;
  /** Correo al que se envió (la verificación solo vale para ese correo). */
  readonly email: string;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
  readonly createdAt: Date;
}

export class OneTimeToken {
  private constructor(private props: OneTimeTokenProps) {}

  static issue(
    input: Omit<OneTimeTokenProps, 'expiresAt' | 'usedAt' | 'createdAt'> & { now: Date; ttlMs: number },
  ) {
    const { now, ttlMs, ...rest } = input;
    return new OneTimeToken({
      ...rest,
      expiresAt: new Date(now.getTime() + ttlMs),
      usedAt: null,
      createdAt: now,
    });
  }

  static restore(props: OneTimeTokenProps): OneTimeToken {
    return new OneTimeToken(props);
  }

  get customerId(): string {
    return this.props.customerId;
  }
  get email(): string {
    return this.props.email;
  }

  snapshot(): OneTimeTokenProps {
    return this.props;
  }

  /** Marca el enlace como usado; falla si ya se usó o venció. */
  consume(now: Date): Result<void, DomainError> {
    if (this.props.usedAt !== null || this.props.expiresAt <= now) {
      return err(
        DomainError.businessRule('customers.link_expired', 'El enlace ya se usó o venció; pide uno nuevo'),
      );
    }
    this.props = { ...this.props, usedAt: now };
    return ok(undefined);
  }
}
