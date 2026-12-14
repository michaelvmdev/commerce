import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { errors, jwtVerify, SignJWT } from 'jose';
import { type Clock } from '@commerce/kernel';
import {
  type CustomerAccessTokenPayload,
  type CustomerTokenIssuer,
  type PasswordHasher,
  type SecureRandom,
} from '../../application/ports';

/** argon2id con los parámetros mínimos de OWASP (igual que el `iam` del ERP). */
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export class Argon2PasswordHasher implements PasswordHasher {
  private dummyHash: Promise<string> | null = null;

  hash(plain: string): Promise<string> {
    return hash(plain, ARGON2_OPTIONS);
  }

  async verify(stored: string | null, plain: string): Promise<boolean> {
    if (stored === null) {
      // Cliente inexistente: verificar contra un hash descartable para igualar el tiempo.
      this.dummyHash ??= this.hash(randomBytes(16).toString('hex'));
      await verify(await this.dummyHash, plain);
      return false;
    }
    try {
      return await verify(stored, plain);
    } catch {
      return false; // hash corrupto o de otro formato: nunca autentica
    }
  }
}

export class NodeSecureRandom implements SecureRandom {
  opaqueToken(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: this.hash(token) };
  }

  /** SHA-256 basta: el token ya tiene 256 bits de entropía. */
  hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}

export const CUSTOMER_TOKEN_ISSUER_CLAIM = 'commerce-ecommerce';
export const CUSTOMER_TOKEN_AUDIENCE = 'customer';
export const CUSTOMER_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

export interface VerifiedCustomer {
  readonly customerId: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

/**
 * JWT de acceso del cliente, HS256 con un secreto que solo conoce este back (a diferencia
 * del personal, nadie más necesita verificarlos). `sub` = id del cliente, `role` = customer.
 */
export class HmacCustomerTokens implements CustomerTokenIssuer {
  private readonly key: Uint8Array;

  constructor(
    secret: string,
    private readonly clock: Clock,
  ) {
    this.key = new TextEncoder().encode(secret);
  }

  async issue(payload: CustomerAccessTokenPayload): Promise<{ token: string; expiresAt: Date }> {
    const issuedAt = Math.floor(this.clock.now().getTime() / 1000);
    const expiresAt = issuedAt + CUSTOMER_ACCESS_TOKEN_TTL_SECONDS;
    const token = await new SignJWT({
      role: 'customer',
      email: payload.email,
      email_verified: payload.emailVerified,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(payload.customerId)
      .setIssuer(CUSTOMER_TOKEN_ISSUER_CLAIM)
      .setAudience(CUSTOMER_TOKEN_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAt)
      .sign(this.key);
    return { token, expiresAt: new Date(expiresAt * 1000) };
  }

  /** `null` si el token no es válido (firma, emisor, audiencia, vencido o mal formado). */
  async verify(token: string): Promise<VerifiedCustomer | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        issuer: CUSTOMER_TOKEN_ISSUER_CLAIM,
        audience: CUSTOMER_TOKEN_AUDIENCE,
        currentDate: this.clock.now(),
      });
      if (
        payload.role !== 'customer' ||
        typeof payload.sub !== 'string' ||
        typeof payload.email !== 'string'
      ) {
        return null;
      }
      return {
        customerId: payload.sub,
        email: payload.email,
        emailVerified: payload.email_verified === true,
      };
    } catch (error) {
      if (error instanceof errors.JOSEError) return null;
      throw error;
    }
  }
}
