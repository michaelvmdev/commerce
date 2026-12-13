import { PERMISSION_CODE_PATTERN, staffAccessTokenClaimsSchema } from './index';

const claims = {
  iss: 'commerce-erp',
  sub: '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b',
  aud: ['erp', 'ecommerce'],
  iat: 1_765_000_000,
  exp: 1_765_000_900,
  jti: '0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6c',
  email: 'ana@empresa.pe',
  name: 'Ana Torres',
  amr: ['pwd', 'otp'],
  pending: [],
  permissions: ['erp:settings.manage', 'ecommerce:promotions.write'],
};

describe('claims del JWT del personal', () => {
  it('acepta un token válido con una o varias audiencias', () => {
    expect(staffAccessTokenClaimsSchema.parse(claims)).toEqual(claims);
    expect(staffAccessTokenClaimsSchema.parse({ ...claims, aud: 'ecommerce' }).aud).toBe('ecommerce');
  });

  it('rechaza audiencias, métodos y permisos desconocidos', () => {
    expect(staffAccessTokenClaimsSchema.safeParse({ ...claims, aud: 'otro' }).success).toBe(false);
    expect(staffAccessTokenClaimsSchema.safeParse({ ...claims, amr: [] }).success).toBe(false);
    expect(staffAccessTokenClaimsSchema.safeParse({ ...claims, pending: ['otra'] }).success).toBe(false);
    expect(staffAccessTokenClaimsSchema.safeParse({ ...claims, permissions: ['admin'] }).success).toBe(false);
  });

  it.each([
    ['erp:inventory.adjust', true],
    ['ecommerce:customers.data_requests', true],
    ['pos:sales.write', false],
    ['erp:inventory', false],
    ['ERP:inventory.adjust', false],
  ])('patrón de permiso %s → %s', (code, valid) => {
    expect(PERMISSION_CODE_PATTERN.test(code)).toBe(valid);
  });
});
