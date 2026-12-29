import { describe, expect, it } from 'vitest';
import { clientInfoOf, upstreamClientHeaders } from './client-info';
import { type ServerEnv, culqiScripts, resetServerEnv, secureCookies, serverEnv } from './env';

const env = (overrides: Partial<ServerEnv> = {}): ServerEnv => ({
  API_URL: 'http://store',
  SITE_URL: 'https://tienda.test',
  BFF_PROXY_SECRET: 's'.repeat(32),
  NODE_ENV: 'production',
  ...overrides,
});

describe('clientInfoOf', () => {
  it('en Vercel usa x-vercel-forwarded-for', () => {
    const headers = new Headers({
      'x-vercel-forwarded-for': '190.1.1.1, 10.0.0.1',
      'x-forwarded-for': '1.1.1.1',
    });
    expect(clientInfoOf(headers, env()).ip).toBe('190.1.1.1');
  });

  it('en producción no confía en x-forwarded-for', () => {
    expect(clientInfoOf(new Headers({ 'x-forwarded-for': '1.1.1.1' }), env()).ip).toBeNull();
  });

  it('en desarrollo acepta x-forwarded-for o x-real-ip', () => {
    expect(
      clientInfoOf(new Headers({ 'x-forwarded-for': ' 1.1.1.1 ,2.2.2.2' }), env({ NODE_ENV: 'development' }))
        .ip,
    ).toBe('1.1.1.1');
    expect(clientInfoOf(new Headers({ 'x-real-ip': '3.3.3.3' }), env({ NODE_ENV: 'development' })).ip).toBe(
      '3.3.3.3',
    );
  });

  it('recorta el user agent', () => {
    expect(clientInfoOf(new Headers({ 'user-agent': 'x'.repeat(900) }), env()).userAgent).toHaveLength(500);
    expect(clientInfoOf(new Headers(), env()).userAgent).toBeNull();
  });
});

describe('upstreamClientHeaders', () => {
  it('sin secreto o sin IP no manda la IP', () => {
    expect(
      upstreamClientHeaders({ ip: '1.1.1.1', userAgent: null }, env({ BFF_PROXY_SECRET: undefined })),
    ).toEqual({});
    expect(upstreamClientHeaders({ ip: null, userAgent: 'UA' }, env())).toEqual({ 'user-agent': 'UA' });
  });
});

describe('serverEnv', () => {
  it('quita la barra final de las URLs y valida el secreto', () => {
    const previous = { ...process.env };
    try {
      process.env.API_URL = 'http://store.local/api/v1/';
      resetServerEnv();
      expect(serverEnv().API_URL).toBe('http://store.local/api/v1');
      expect(secureCookies()).toBe(false);
      expect(serverEnv()).toBe(serverEnv());
      process.env.BFF_PROXY_SECRET = 'corto';
      resetServerEnv();
      expect(() => serverEnv()).toThrow(/BFF_PROXY_SECRET/);
      process.env.BFF_PROXY_SECRET = '';
      resetServerEnv();
      expect(serverEnv().BFF_PROXY_SECRET).toBeUndefined();
    } finally {
      process.env = previous;
      resetServerEnv();
    }
  });

  it('usa los scripts de Culqi salvo que el entorno los cambie', () => {
    expect(culqiScripts(env())).toEqual({
      checkout: 'https://js.culqi.com/checkout-js',
      threeDs: 'https://3ds.culqi.com',
    });
    expect(
      culqiScripts(env({ CULQI_SCRIPT_URL: 'http://x/c.js', CULQI_3DS_SCRIPT_URL: 'http://x/3.js' })),
    ).toEqual({
      checkout: 'http://x/c.js',
      threeDs: 'http://x/3.js',
    });
    expect(secureCookies(env())).toBe(true);
  });
});
