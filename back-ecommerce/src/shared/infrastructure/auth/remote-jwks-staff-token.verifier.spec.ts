import { ServiceUnavailableException } from '@nestjs/common';
import { createLocalJWKSet, errors } from 'jose';
import { SystemClock } from '@commerce/kernel';
import { startJwksServer, TEST_ISSUER, TestStaffTokenIssuer } from '../../../../test/support/staff-tokens';
import { RemoteJwksStaffTokenVerifier } from './remote-jwks-staff-token.verifier';

const OPTIONS = { issuer: TEST_ISSUER, audience: 'ecommerce' } as const;
const clock = new SystemClock();

describe('RemoteJwksStaffTokenVerifier', () => {
  let issuer: TestStaffTokenIssuer;
  let verifier: RemoteJwksStaffTokenVerifier;

  beforeAll(async () => {
    issuer = await TestStaffTokenIssuer.create();
    verifier = new RemoteJwksStaffTokenVerifier(createLocalJWKSet({ keys: [issuer.jwk] }), OPTIONS, clock);
  });

  it('acepta un token del iam con audiencia ecommerce y devuelve el personal', async () => {
    await expect(verifier.verify(await issuer.sign())).resolves.toEqual({
      userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000aa',
      email: 'ana@empresa.pe',
      name: 'Ana Torres',
      amr: ['pwd', 'otp'],
      pending: [],
      permissions: ['erp:users.manage', 'ecommerce:catalog.publish'],
    });
  });

  it.each([
    ['solo para el ERP', { aud: 'erp' }],
    ['de otro emisor', { iss: 'otro-emisor' }],
    ['vencido', { ttlSeconds: -60 }],
    ['con claims fuera del contrato', { permissions: ['PERMISO RARO'] }],
  ])('rechaza un token %s', async (_label, overrides) => {
    await expect(verifier.verify(await issuer.sign(overrides))).resolves.toBeNull();
  });

  it('rechaza tokens malformados y firmados con otra clave', async () => {
    const stranger = await TestStaffTokenIssuer.create('test-key-1');
    await expect(verifier.verify('no-es-un-jwt')).resolves.toBeNull();
    await expect(verifier.verify(await stranger.sign())).resolves.toBeNull();
    await expect(verifier.verify(await issuer.sign({}, 'kid-desconocido'))).resolves.toBeNull();
  });

  it.each([
    ['la red falla', new TypeError('fetch failed')],
    ['el JWKS tarda demasiado', new errors.JWKSTimeout()],
    ['el JWKS no es válido', new errors.JWKSInvalid()],
  ])('responde 503 (no 401) si %s', async (_label, failure) => {
    const failing = new RemoteJwksStaffTokenVerifier(() => Promise.reject(failure), OPTIONS, clock);
    await expect(failing.verify(await issuer.sign())).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  describe('con el JWKS servido por HTTP', () => {
    it('descarga las claves una vez y las cachea', async () => {
      const server = await startJwksServer(() => ({ status: 200, body: { keys: [issuer.jwk] } }));
      try {
        const remote = RemoteJwksStaffTokenVerifier.fromUrl(server.url, OPTIONS, clock);
        await expect(remote.verify(await issuer.sign())).resolves.not.toBeNull();
        await expect(remote.verify(await issuer.sign())).resolves.not.toBeNull();
        expect(server.requests()).toBe(1);
      } finally {
        await server.close();
      }
    });

    it('responde 503 si el ERP devuelve un error', async () => {
      const server = await startJwksServer(() => ({ status: 500, body: { title: 'Internal Server Error' } }));
      try {
        const remote = RemoteJwksStaffTokenVerifier.fromUrl(server.url, OPTIONS, clock);
        await expect(remote.verify(await issuer.sign())).rejects.toBeInstanceOf(ServiceUnavailableException);
      } finally {
        await server.close();
      }
    });
  });
});
