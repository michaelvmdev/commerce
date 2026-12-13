import { createHash, randomBytes, randomInt } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { type PasswordHasher, type SecureRandom } from '../../application/ports';

/**
 * argon2id con los parámetros mínimos de OWASP (m = 19 MiB, t = 2, p = 1): unos
 * 30–50 ms por hash, aceptable en una función serverless.
 */
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export class Argon2PasswordHasher implements PasswordHasher {
  private dummyHash: Promise<string> | null = null;

  hash(plain: string): Promise<string> {
    return hash(plain, ARGON2_OPTIONS);
  }

  async verify(stored: string | null, plain: string): Promise<boolean> {
    if (stored === null) {
      // Usuario inexistente: verificar contra un hash descartable para igualar el tiempo.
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

/** Sin caracteres ambiguos (0/O, 1/l/I) para dictar o copiar la contraseña temporal. */
const TEMP_ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class NodeSecureRandom implements SecureRandom {
  refreshToken(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: this.hashRefreshToken(token) };
  }

  /** SHA-256 basta: el token ya tiene 256 bits de entropía (no necesita un hash lento). */
  hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /** 4 grupos de 4 (≈ 93 bits): `xxxx-xxxx-xxxx-xxxx`. */
  temporaryPassword(): string {
    const groups = Array.from({ length: 4 }, () =>
      Array.from({ length: 4 }, () => TEMP_ALPHABET[randomInt(TEMP_ALPHABET.length)]).join(''),
    );
    return groups.join('-');
  }
}
