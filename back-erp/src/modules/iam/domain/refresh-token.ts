import { Entity } from '@commerce/kernel';

export type RefreshTokenRevocationReason =
  'rotated' | 'logout' | 'reuse_detected' | 'password_changed' | 'roles_changed' | 'account_disabled';

export interface RefreshTokenProps {
  userId: string;
  /** SHA-256 en hex del token opaco: el token en claro nunca se guarda. */
  tokenHash: string;
  /** Todas las rotaciones de una misma sesión comparten familia. */
  familyId: string;
  parentId: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  revokedReason: RefreshTokenRevocationReason | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: Date;
}

export interface ClientContext {
  readonly ip: string | null;
  readonly userAgent: string | null;
}

/**
 * Refresh token con rotación: cada uso lo revoca (`rotated`) y emite un hijo de la misma
 * familia. Presentar uno ya rotado = robo probable → se revoca toda la familia.
 */
export class RefreshToken extends Entity {
  private constructor(
    id: string,
    private props: RefreshTokenProps,
  ) {
    super(id);
  }

  /** Primer token de una sesión nueva (login): abre una familia. */
  static issue(input: {
    id: string;
    userId: string;
    tokenHash: string;
    familyId: string;
    parentId?: string | null;
    now: Date;
    ttlMs: number;
    client: ClientContext;
  }): RefreshToken {
    return new RefreshToken(input.id, {
      userId: input.userId,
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

  static restore(id: string, props: RefreshTokenProps): RefreshToken {
    return new RefreshToken(id, { ...props });
  }

  get userId(): string {
    return this.props.userId;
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

  snapshot(): Readonly<RefreshTokenProps> {
    return { ...this.props };
  }

  /** Revoca este token y devuelve su sucesor en la misma familia. */
  rotate(input: {
    id: string;
    tokenHash: string;
    now: Date;
    ttlMs: number;
    client: ClientContext;
  }): RefreshToken {
    this.props.revokedAt = input.now;
    this.props.revokedReason = 'rotated';
    return RefreshToken.issue({
      ...input,
      userId: this.props.userId,
      familyId: this.props.familyId,
      parentId: this.id,
    });
  }
}
