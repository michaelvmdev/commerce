import { decodeJwt, SignJWT } from 'jose';
import { FixedClock } from '@commerce/kernel';
import { Argon2PasswordHasher, HmacCustomerTokens, NodeSecureRandom } from './customer-security';

const NOW = new Date('2026-12-13T15:00:00Z');
const SECRET = 'customer-token-secret-0123456789abcdef';

describe('Argon2PasswordHasher', () => {
  const hasher = new Argon2PasswordHasher();

  it('genera hashes argon2id verificables', async () => {
    const hash = await hasher.hash('lluvia en miraflores');
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(await hasher.verify(hash, 'lluvia en miraflores')).toBe(true);
    expect(await hasher.verify(hash, 'otra')).toBe(false);
  });

  it('nunca autentica sin hash o con un hash corrupto', async () => {
    expect(await hasher.verify(null, 'lo que sea')).toBe(false);
    expect(await hasher.verify(null, 'otra vez')).toBe(false);
    expect(await hasher.verify('no-es-un-hash', 'x')).toBe(false);
  });
});

describe('NodeSecureRandom', () => {
  it('emite tokens opacos de 256 bits y guarda solo su SHA-256', () => {
    const random = new NodeSecureRandom();
    const { token, hash } = random.opaqueToken();
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(random.hash(token)).toBe(hash);
    expect(random.opaqueToken().token).not.toBe(token);
  });
});

describe('HmacCustomerTokens', () => {
  const clock = new FixedClock(NOW);
  const tokens = new HmacCustomerTokens(SECRET, clock);
  const payload = { customerId: 'c1', email: 'ana@correo.pe', emailVerified: false };

  it('firma un JWT HS256 de 15 minutos con rol customer y lo verifica', async () => {
    const { token, expiresAt } = await tokens.issue(payload);
    expect(expiresAt).toEqual(new Date(NOW.getTime() + 15 * 60_000));
    expect(decodeJwt(token)).toMatchObject({
      sub: 'c1',
      role: 'customer',
      iss: 'commerce-ecommerce',
      aud: 'customer',
    });
    expect(await tokens.verify(token)).toEqual(payload);
  });

  it('rechaza tokens vencidos, de otro secreto, alterados o que no son de cliente', async () => {
    const { token } = await tokens.issue(payload);
    const later = new HmacCustomerTokens(SECRET, new FixedClock(new Date(NOW.getTime() + 16 * 60_000)));
    expect(await later.verify(token)).toBeNull();
    expect(await new HmacCustomerTokens('x'.repeat(32), clock).verify(token)).toBeNull();
    expect(await tokens.verify(`${token}x`)).toBeNull();
    expect(await tokens.verify('basura')).toBeNull();

    const key = new TextEncoder().encode(SECRET);
    const staffLike = await new SignJWT({ role: 'staff', email: 'a@b.pe' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('u1')
      .setIssuer('commerce-ecommerce')
      .setAudience('customer')
      .setIssuedAt(Math.floor(NOW.getTime() / 1000))
      .setExpirationTime(Math.floor(NOW.getTime() / 1000) + 60)
      .sign(key);
    expect(await tokens.verify(staffLike)).toBeNull();
  });
});
