import {
  createLocalJWKSet,
  decodeProtectedHeader,
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  importPKCS8,
  type JWK,
  type JWTPayload,
  jwtVerify,
  SignJWT,
} from 'jose';
import {
  STAFF_TOKEN_ALGORITHM,
  STAFF_TOKEN_AUDIENCES,
  staffAccessTokenClaimsSchema,
} from '@commerce/contracts';
import { type Clock, type IdGenerator } from '@commerce/kernel';
import { type AccessTokenVerifier, type AuthenticatedStaff } from '../../../../shared/application/auth';
import { type AccessTokenIssuer, type AccessTokenPayload } from '../../application/ports';
import { type SecretCipher } from './secret-cipher';

/** Clave de firma tal como se guarda en `signing_keys`. */
export interface StoredSigningKey {
  readonly kid: string;
  readonly algorithm: string;
  readonly publicKeyJwk: JWK;
  readonly privateKeyEncrypted: string;
  readonly status: 'active' | 'retiring';
  readonly activatedAt: Date;
}

/** Persistencia de claves (adaptador Prisma en `persistence/`). */
export interface SigningKeyStore {
  /** Claves `active` y `retiring` (las `retired` ya no verifican). */
  findUsable(): Promise<StoredSigningKey[]>;
  insert(key: StoredSigningKey): Promise<void>;
}

/** Caché por instancia: en serverless cada función recarga como máximo cada 5 minutos. */
const CACHE_TTL_MS = 5 * 60_000;
/** Un `kid` desconocido fuerza recarga, pero no más de una vez cada 30 s (evita abuso). */
const MIN_RELOAD_INTERVAL_MS = 30_000;

type PrivateKey = Awaited<ReturnType<typeof importPKCS8>>;

export interface StaffTokenOptions {
  readonly issuer: string;
  readonly accessTokenTtlSeconds: number;
  /** Audiencia que acepta esta API al verificar. */
  readonly audience: (typeof STAFF_TOKEN_AUDIENCES)[number];
}

/**
 * Emite y verifica los JWT del personal con ES256. La clave privada vive cifrada en la BD;
 * la pública se publica como JWKS para que `back-ecommerce` verifique sin secretos compartidos.
 * Si no hay clave activa, genera una al primer uso.
 */
export class JoseStaffTokens implements AccessTokenIssuer, AccessTokenVerifier {
  private cache: { keys: StoredSigningKey[]; loadedAt: number } | null = null;
  private readonly privateKeys = new Map<string, Promise<PrivateKey>>();

  constructor(
    private readonly store: SigningKeyStore,
    private readonly cipher: SecretCipher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly options: StaffTokenOptions,
  ) {}

  async issue(payload: AccessTokenPayload): Promise<{ token: string; expiresAt: Date }> {
    const key = await this.activeKey();
    const issuedAt = Math.floor(this.clock.now().getTime() / 1000);
    const expiresAt = issuedAt + this.options.accessTokenTtlSeconds;
    const token = await new SignJWT({
      email: payload.email,
      name: payload.name,
      amr: [...payload.amr],
      pending: [...payload.pending],
      permissions: [...payload.permissions],
    })
      .setProtectedHeader({ alg: STAFF_TOKEN_ALGORITHM, kid: key.kid, typ: 'JWT' })
      .setIssuer(this.options.issuer)
      .setSubject(payload.userId)
      .setAudience([...STAFF_TOKEN_AUDIENCES])
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAt)
      .setJti(this.ids.next())
      .sign(await this.privateKey(key));
    return { token, expiresAt: new Date(expiresAt * 1000) };
  }

  async verify(token: string): Promise<AuthenticatedStaff | null> {
    let kid: string | undefined;
    try {
      kid = decodeProtectedHeader(token).kid;
    } catch {
      return null;
    }
    let keys = await this.usableKeys(false);
    if (!keys.some((key) => key.kid === kid) && this.canReload()) keys = await this.usableKeys(true);

    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, createLocalJWKSet(toJwks(keys)), {
        issuer: this.options.issuer,
        audience: this.options.audience,
        algorithms: [STAFF_TOKEN_ALGORITHM],
        currentDate: this.clock.now(),
      }));
    } catch {
      return null;
    }
    const claims = staffAccessTokenClaimsSchema.safeParse(payload);
    if (!claims.success) return null;
    const { sub, email, name, amr, pending, permissions } = claims.data;
    return { userId: sub, email, name, amr, pending, permissions };
  }

  /** JWKS público (claves activas y en retiro). */
  async jwks(): Promise<{ keys: JWK[] }> {
    return toJwks(await this.usableKeys(false));
  }

  private canReload(): boolean {
    return this.cache === null || this.clock.now().getTime() - this.cache.loadedAt >= MIN_RELOAD_INTERVAL_MS;
  }

  private async usableKeys(forceReload: boolean): Promise<StoredSigningKey[]> {
    const now = this.clock.now().getTime();
    if (forceReload || this.cache === null || now - this.cache.loadedAt > CACHE_TTL_MS) {
      this.cache = { keys: await this.store.findUsable(), loadedAt: now };
    }
    return this.cache.keys;
  }

  private async activeKey(): Promise<StoredSigningKey> {
    const newestActive = (keys: StoredSigningKey[]) =>
      keys
        .filter((key) => key.status === 'active')
        .sort((a, b) => b.activatedAt.getTime() - a.activatedAt.getTime())[0];

    const cached = newestActive(await this.usableKeys(false));
    if (cached) return cached;
    const created = await this.generateKey();
    this.cache = null;
    return created;
  }

  private async generateKey(): Promise<StoredSigningKey> {
    const { publicKey, privateKey } = await generateKeyPair(STAFF_TOKEN_ALGORITHM, { extractable: true });
    const key: StoredSigningKey = {
      kid: this.ids.next(),
      algorithm: STAFF_TOKEN_ALGORITHM,
      publicKeyJwk: await exportJWK(publicKey),
      privateKeyEncrypted: this.cipher.encrypt(await exportPKCS8(privateKey)),
      status: 'active',
      activatedAt: this.clock.now(),
    };
    await this.store.insert(key);
    return key;
  }

  private privateKey(key: StoredSigningKey): Promise<PrivateKey> {
    let imported = this.privateKeys.get(key.kid);
    if (!imported) {
      imported = importPKCS8(this.cipher.decrypt(key.privateKeyEncrypted).toString('utf8'), key.algorithm);
      this.privateKeys.set(key.kid, imported);
    }
    return imported;
  }
}

function toJwks(keys: readonly StoredSigningKey[]): { keys: JWK[] } {
  return { keys: keys.map((key) => ({ ...key.publicKeyJwk, kid: key.kid, alg: key.algorithm, use: 'sig' })) };
}
