import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';
import { STAFF_TOKEN_ALGORITHM } from '@commerce/contracts';

export const TEST_ISSUER = 'commerce-erp-test';

export interface StaffTokenClaims {
  sub: string;
  email: string;
  name: string;
  amr: string[];
  pending: string[];
  permissions: string[];
  aud: string | string[];
  iss: string;
  /** Segundos de vida (negativo = ya vencido). */
  ttlSeconds: number;
}

/**
 * Emisor de prueba que imita el `iam` de back-erp: par ES256 y servidor HTTP con su JWKS.
 * Así el e-commerce se prueba contra el contrato sin levantar el ERP.
 */
export class TestStaffTokenIssuer {
  private constructor(
    private readonly privateKey: CryptoKey,
    private readonly kid: string,
    readonly jwk: JWK,
  ) {}

  static async create(kid = 'test-key-1'): Promise<TestStaffTokenIssuer> {
    const { privateKey, publicKey } = await generateKeyPair(STAFF_TOKEN_ALGORITHM, { extractable: true });
    const jwk = { ...(await exportJWK(publicKey)), kid, alg: STAFF_TOKEN_ALGORITHM, use: 'sig' };
    return new TestStaffTokenIssuer(privateKey, kid, jwk);
  }

  sign(overrides: Partial<StaffTokenClaims> = {}, kid = this.kid): Promise<string> {
    const claims: StaffTokenClaims = {
      sub: '0193a1b2-c3d4-7e5f-8a6b-0000000000aa',
      email: 'ana@empresa.pe',
      name: 'Ana Torres',
      amr: ['pwd', 'otp'],
      pending: [],
      permissions: ['erp:users.manage', 'ecommerce:catalog.publish'],
      aud: ['erp', 'ecommerce'],
      iss: TEST_ISSUER,
      ttlSeconds: 900,
      ...overrides,
    };
    const { sub, aud, iss, ttlSeconds, ...custom } = claims;
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT(custom)
      .setProtectedHeader({ alg: STAFF_TOKEN_ALGORITHM, kid, typ: 'JWT' })
      .setSubject(sub)
      .setAudience(aud)
      .setIssuer(iss)
      .setIssuedAt(now)
      .setExpirationTime(now + ttlSeconds)
      .setJti(crypto.randomUUID())
      .sign(this.privateKey);
  }
}

/** Servidor HTTP que publica un JWKS (o responde con el estado indicado). */
export async function startJwksServer(
  jwks: () => { status: number; body: unknown },
): Promise<{ url: URL; requests: () => number; close: () => Promise<void> }> {
  let count = 0;
  const server: Server = createServer((_req, res) => {
    count += 1;
    const { status, body } = jwks();
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: new URL(`http://127.0.0.1:${port}/api/v1/.well-known/jwks.json`),
    requests: () => count,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
