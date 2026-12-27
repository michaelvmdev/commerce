import { describe, expect, it, vi } from 'vitest';
import { fakeJwt, tokenExpiringIn } from '@/test/fixtures';
import {
  REFRESH_MARGIN_MS,
  accessTokenExpiry,
  clearSession,
  isPendingStep,
  needsRefresh,
  pendingStepPath,
  readSession,
  safeNextPath,
  writeSession,
} from './session';

const session = {
  accessToken: 'access',
  accessTokenExpiresAt: new Date('2026-12-26T15:15:00Z'),
  refreshToken: 'refresh',
  refreshTokenExpiresAt: new Date('2027-01-05T10:00:00Z'),
  csrfToken: 'csrf',
  pending: [],
};

describe('cookies de la sesión', () => {
  it('guarda las tres cookies httpOnly, Lax y con su vencimiento', () => {
    const jar = { set: vi.fn(), delete: vi.fn() };
    writeSession(jar, session, true);
    expect(jar.set).toHaveBeenCalledWith('bo_access', 'access', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      expires: session.accessTokenExpiresAt,
    });
    expect(jar.set).toHaveBeenCalledWith(
      'bo_refresh',
      'refresh',
      expect.objectContaining({ expires: session.refreshTokenExpiresAt }),
    );
    expect(jar.set).toHaveBeenCalledWith('bo_csrf', 'csrf', expect.objectContaining({ httpOnly: true }));
  });

  it('sin vencimiento del refresh deja cookies de sesión del navegador', () => {
    const jar = { set: vi.fn(), delete: vi.fn() };
    writeSession(jar, { ...session, refreshTokenExpiresAt: null }, false);
    expect(jar.set).toHaveBeenCalledWith('bo_refresh', 'refresh', {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
    });
  });

  it('borra las tres al cerrar sesión', () => {
    const jar = { set: vi.fn(), delete: vi.fn() };
    clearSession(jar);
    expect(jar.delete.mock.calls.map(([name]) => name)).toEqual(['bo_access', 'bo_refresh', 'bo_csrf']);
  });

  it('lee las cookies y trata las vacías como ausentes', () => {
    const values: Record<string, string> = { bo_access: 'a', bo_refresh: '' };
    const read = readSession({ get: (name) => (name in values ? { value: values[name] ?? '' } : undefined) });
    expect(read).toEqual({ accessToken: 'a', refreshToken: null, csrfToken: null });
  });
});

describe('vencimiento del token', () => {
  it('lee `exp` del JWT', () => {
    expect(accessTokenExpiry(fakeJwt({ exp: 1_800_000_000 }))).toBe(1_800_000_000_000);
  });

  it.each([
    'sin-puntos',
    'a.no-es-base64-json.c',
    fakeJwt({ exp: 'mañana' }),
    `a.${Buffer.from('3').toString('base64url')}.c`,
  ])('no inventa un vencimiento para %s', (token) => {
    expect(accessTokenExpiry(token)).toBeNull();
  });

  it('renueva sin token, con token ilegible o cuando faltan menos de 2 minutos', () => {
    const now = Date.now();
    expect(needsRefresh(null, now)).toBe(true);
    expect(needsRefresh('basura', now)).toBe(true);
    expect(needsRefresh(tokenExpiringIn(REFRESH_MARGIN_MS - 1000, now), now)).toBe(true);
    expect(needsRefresh(tokenExpiringIn(REFRESH_MARGIN_MS + 5000, now), now)).toBe(false);
  });
});

describe('pasos pendientes', () => {
  it('reconoce solo los pasos del ERP', () => {
    expect(isPendingStep('password_change')).toBe(true);
    expect(isPendingStep('otro')).toBe(false);
    expect(isPendingStep(3)).toBe(false);
  });

  it('primero la contraseña, después el 2FA', () => {
    expect(pendingStepPath(['totp_enrollment', 'password_change'])).toBe('/cuenta/contrasena');
    expect(pendingStepPath(['totp_enrollment'])).toBe('/cuenta/2fa');
    expect(pendingStepPath([])).toBeNull();
  });
});

describe('safeNextPath', () => {
  it.each([
    ['/aprobaciones?scope=all', '/aprobaciones?scope=all'],
    ['/productos/1', '/productos/1'],
    [undefined, '/'],
    ['https://otro.sitio', '/'],
    ['//otro.sitio', '/'],
    ['/\\otro.sitio', '/'],
    ['/login', '/'],
    ['/login?next=/x', '/'],
    ['/api/erp/products', '/'],
  ])('%s → %s', (next, expected) => {
    expect(safeNextPath(next)).toBe(expected);
  });
});
