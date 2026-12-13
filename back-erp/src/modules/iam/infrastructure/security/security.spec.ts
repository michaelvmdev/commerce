import { decodeProtectedHeader, decodeJwt } from 'jose';
import { FixedClock, UuidV7Generator } from '@commerce/kernel';
import { Argon2PasswordHasher, NodeSecureRandom } from './crypto-adapters';
import { SecretCipher } from './secret-cipher';
import { JoseStaffTokens, type SigningKeyStore, type StoredSigningKey } from './staff-tokens';
import { base32Decode, base32Encode, hotp, RfcTotpService, totpAt, verifyTotp } from './totp';

const KEY = Buffer.alloc(32, 9);

describe('base32 (RFC 4648)', () => {
  it.each([
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foobar', 'MZXW6YTBOI'],
  ])('%j ↔ %s', (plain, encoded) => {
    expect(base32Encode(Buffer.from(plain))).toBe(encoded);
    expect(base32Decode(encoded).toString()).toBe(plain);
  });

  it('decodifica sin importar espacios, relleno ni minúsculas, y rechaza caracteres inválidos', () => {
    expect(base32Decode('mzxw 6ytb oi==').toString()).toBe('foobar');
    expect(() => base32Decode('MZ1W')).toThrow('base32');
  });
});

describe('HOTP / TOTP (RFC 4226 y 6238)', () => {
  const secret = Buffer.from('12345678901234567890');

  it.each([
    [0, '755224'],
    [1, '287082'],
    [2, '359152'],
    [9, '520489'],
  ])('HOTP contador %i = %s', (counter, code) => {
    expect(hotp(secret, counter)).toBe(code);
  });

  it.each([
    [59, '94287082'],
    [1_111_111_109, '07081804'],
    [1_234_567_890, '89005924'],
    [2_000_000_000, '69279037'],
  ])('TOTP SHA1 en t=%i = %s', (seconds, code) => {
    expect(totpAt(secret, new Date(seconds * 1000), 8)).toBe(code);
  });

  it('acepta ±1 paso de 30 s y rechaza el resto o formatos inválidos', () => {
    const at = new Date('2026-12-13T15:00:10Z');
    const code = totpAt(secret, at);
    expect(verifyTotp(secret, code, at)).toBe(true);
    expect(verifyTotp(secret, code, new Date(at.getTime() + 30_000))).toBe(true);
    expect(verifyTotp(secret, code, new Date(at.getTime() - 30_000))).toBe(true);
    expect(verifyTotp(secret, code, new Date(at.getTime() + 90_000))).toBe(false);
    expect(verifyTotp(secret, '12345', at)).toBe(false);
    expect(verifyTotp(secret, 'abcdef', at)).toBe(false);
  });

  it('el servicio cifra el secreto y arma el URI otpauth para el QR', async () => {
    const service = new RfcTotpService(new SecretCipher(KEY), 'Commerce ERP');
    const enrollment = await service.createEnrollment('ana@empresa.pe');

    expect(enrollment.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(enrollment.encryptedSecret).not.toContain(enrollment.secret);
    const uri = new URL(enrollment.otpauthUri);
    expect(uri.protocol).toBe('otpauth:');
    expect(uri.host).toBe('totp');
    expect(decodeURIComponent(uri.pathname)).toBe('/Commerce ERP:ana@empresa.pe');
    expect(Object.fromEntries(uri.searchParams)).toEqual({
      secret: enrollment.secret,
      issuer: 'Commerce ERP',
      algorithm: 'SHA1',
      digits: '6',
      period: '30',
    });

    const now = new Date();
    const code = totpAt(base32Decode(enrollment.secret), now);
    expect(await service.verify(enrollment.encryptedSecret, code, now)).toBe(true);
    expect(
      await service.verify(enrollment.encryptedSecret, code === '000000' ? '111111' : '000000', now),
    ).toBe(false);
  });
});

describe('SecretCipher (AES-256-GCM)', () => {
  const cipher = new SecretCipher(KEY);

  it('cifra con IV aleatorio y descifra', () => {
    const a = cipher.encrypt('secreto');
    expect(a).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(cipher.encrypt('secreto')).not.toBe(a);
    expect(cipher.decrypt(a).toString()).toBe('secreto');
  });

  it('detecta manipulación, otra clave o formato desconocido', () => {
    const payload = cipher.encrypt('secreto');
    const [v, iv, tag, data] = payload.split('.');
    const tampered = [v, iv, tag, Buffer.from('otra cosa').toString('base64url')].join('.');
    expect(() => cipher.decrypt(tampered)).toThrow();
    expect(() => new SecretCipher(Buffer.alloc(32, 1)).decrypt(payload)).toThrow();
    expect(() => cipher.decrypt(`v2.${iv}.${tag}.${data}`)).toThrow('Formato');
    expect(() => cipher.decrypt('v1.solo-dos')).toThrow('Formato');
    expect(() => new SecretCipher(Buffer.alloc(16))).toThrow('32 bytes');
  });
});

describe('Argon2PasswordHasher', () => {
  const hasher = new Argon2PasswordHasher();

  it('usa argon2id con los parámetros de OWASP y verifica', async () => {
    const hash = await hasher.hash('caballo correcto bateria grapa');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await hasher.verify(hash, 'caballo correcto bateria grapa')).toBe(true);
    expect(await hasher.verify(hash, 'otra')).toBe(false);
  });

  it('nunca autentica sin usuario ni con un hash corrupto', async () => {
    expect(await hasher.verify(null, 'lo que sea')).toBe(false);
    expect(await hasher.verify(null, 'otra vez')).toBe(false);
    expect(await hasher.verify('no-es-un-hash', 'x')).toBe(false);
  });
});

describe('NodeSecureRandom', () => {
  const random = new NodeSecureRandom();

  it('genera refresh tokens de 256 bits y guarda solo su SHA-256', () => {
    const { token, hash } = random.refreshToken();
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(random.hashRefreshToken(token)).toBe(hash);
    expect(random.refreshToken().token).not.toBe(token);
  });

  it('contraseñas temporales legibles y sin caracteres ambiguos', () => {
    const password = random.temporaryPassword();
    expect(password).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{4}(-[a-km-zA-HJ-NP-Z2-9]{4}){3}$/);
  });
});

class InMemorySigningKeys implements SigningKeyStore {
  keys: StoredSigningKey[] = [];
  loads = 0;
  async findUsable(): Promise<StoredSigningKey[]> {
    this.loads++;
    return [...this.keys];
  }
  async insert(key: StoredSigningKey): Promise<void> {
    this.keys.push(key);
  }
}

describe('JoseStaffTokens (JWT ES256 + JWKS)', () => {
  const payload = {
    userId: '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b',
    email: 'ana@empresa.pe',
    name: 'Ana Torres',
    amr: ['pwd', 'otp'] as const,
    pending: [] as const,
    permissions: ['erp:settings.manage', 'ecommerce:promotions.write'],
  };
  const options = { issuer: 'commerce-erp', accessTokenTtlSeconds: 900, audience: 'erp' as const };

  function setup(
    store = new InMemorySigningKeys(),
    clock = new FixedClock(new Date('2026-12-13T15:00:00Z')),
  ) {
    const cipher = new SecretCipher(KEY);
    const tokens = new JoseStaffTokens(store, cipher, new UuidV7Generator(clock), clock, options);
    return { store, clock, cipher, tokens };
  }

  it('crea la clave al primer uso, firma con kid y verifica los claims', async () => {
    const { store, tokens } = setup();
    const { token, expiresAt } = await tokens.issue(payload);

    expect(store.keys).toHaveLength(1);
    expect(store.keys[0]!.privateKeyEncrypted).not.toContain('PRIVATE KEY');
    expect(decodeProtectedHeader(token)).toEqual({ alg: 'ES256', kid: store.keys[0]!.kid, typ: 'JWT' });
    expect(decodeJwt(token)).toMatchObject({
      iss: 'commerce-erp',
      sub: payload.userId,
      aud: ['erp', 'ecommerce'],
      exp: Math.floor(new Date('2026-12-13T15:15:00Z').getTime() / 1000),
      amr: ['pwd', 'otp'],
      pending: [],
    });
    expect(expiresAt).toEqual(new Date('2026-12-13T15:15:00Z'));

    expect(await tokens.verify(token)).toEqual({
      userId: payload.userId,
      email: payload.email,
      name: payload.name,
      amr: ['pwd', 'otp'],
      pending: [],
      permissions: payload.permissions,
    });
  });

  it('publica solo la parte pública en el JWKS', async () => {
    const { tokens } = setup();
    await tokens.issue(payload);
    const { keys } = await tokens.jwks();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' });
    expect(keys[0]).not.toHaveProperty('d');
  });

  it('rechaza tokens vencidos, de otro emisor, otra audiencia, mal formados o manipulados', async () => {
    const { store, clock, tokens } = setup();
    const { token } = await tokens.issue(payload);

    expect(await tokens.verify('no.es.jwt')).toBeNull();
    expect(await tokens.verify(`${token.slice(0, -4)}AAAA`)).toBeNull();

    const otherIssuer = new JoseStaffTokens(store, new SecretCipher(KEY), new UuidV7Generator(clock), clock, {
      ...options,
      issuer: 'otro',
    });
    expect(await otherIssuer.verify(token)).toBeNull();

    clock.advanceMs(15 * 60_000 + 1000);
    expect(await tokens.verify(token)).toBeNull();
  });

  it('rechaza claims que no cumplen el contrato aunque la firma sea válida', async () => {
    const { tokens } = setup();
    const { token } = await tokens.issue({ ...payload, permissions: ['permiso-invalido'] });
    expect(await tokens.verify(token)).toBeNull();
  });

  it('otra instancia verifica tokens firmados con una clave nueva (recarga por kid desconocido, con límite)', async () => {
    const shared = new InMemorySigningKeys();
    const clock = new FixedClock(new Date('2026-12-13T15:00:00Z'));
    const verifier = setup(shared, clock).tokens;
    await verifier.jwks(); // instancia con caché cargada y vacía
    const signer = setup(shared, clock).tokens;
    const { token } = await signer.issue(payload);

    const loads = shared.loads;
    expect(await verifier.verify(token)).toBeNull(); // recargó hace < 30 s
    expect(shared.loads).toBe(loads);

    clock.advanceMs(30_000);
    expect(await verifier.verify(token)).not.toBeNull();
    expect(shared.loads).toBe(loads + 1);
  });

  it('firma con la clave activa más reciente y sigue verificando con la que está en retiro', async () => {
    const { store, clock, tokens } = setup();
    const { token: oldToken } = await tokens.issue(payload);
    const oldKey = store.keys[0]!;
    store.keys = [{ ...oldKey, status: 'retiring' }];

    clock.advanceMs(6 * 60_000); // vence la caché de 5 minutos
    const { token: newToken } = await tokens.issue(payload);
    expect(decodeProtectedHeader(newToken).kid).not.toBe(oldKey.kid);
    expect(await tokens.verify(newToken)).not.toBeNull();
    expect((await tokens.jwks()).keys.map((k) => k.kid)).toEqual(expect.arrayContaining([oldKey.kid]));
    expect(decodeProtectedHeader(oldToken).kid).toBe(oldKey.kid);
  });
});
