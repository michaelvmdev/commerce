import { AppConfig, validateEnv } from './app-config';

const DATABASE_URL = 'postgresql://user:pass@localhost:5433/erp_db';
const IAM_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const required = { DATABASE_URL, IAM_ENCRYPTION_KEY };

describe('validateEnv / AppConfig', () => {
  it('aplica valores por defecto seguros', () => {
    const config = new AppConfig(validateEnv(required));
    expect(config.port).toBe(3002);
    expect(config.nodeEnv).toBe('development');
    expect(config.isProduction).toBe(false);
    expect(config.corsOrigins).toEqual([]);
    expect(config.swaggerEnabled).toBe(true);
    expect(config.fileStorage).toEqual({ driver: 'local', localDir: '.storage' });
    expect(config.iam).toEqual({
      issuer: 'commerce-erp',
      encryptionKey: Buffer.alloc(32, 7),
      accessTokenTtlSeconds: 900,
      refreshTokenTtlMs: 7 * 86_400_000,
      cookieSecure: true,
    });
  });

  it('interpreta tipos desde texto', () => {
    const config = new AppConfig(
      validateEnv({
        ...required,
        NODE_ENV: 'production',
        PORT: '8080',
        CORS_ORIGINS: 'https://tienda.pe, https://admin.tienda.pe,',
        SWAGGER_ENABLED: 'false',
        IAM_ACCESS_TOKEN_TTL_SECONDS: '300',
        IAM_REFRESH_TOKEN_TTL_DAYS: '1',
        IAM_COOKIE_SECURE: 'false',
      }),
    );
    expect(config.port).toBe(8080);
    expect(config.isProduction).toBe(true);
    expect(config.corsOrigins).toEqual(['https://tienda.pe', 'https://admin.tienda.pe']);
    expect(config.swaggerEnabled).toBe(false);
    expect(config.iam).toMatchObject({
      accessTokenTtlSeconds: 300,
      refreshTokenTtlMs: 86_400_000,
      cookieSecure: false,
    });
  });

  it('no arranca con configuración inválida y explica qué falta', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ ...required, DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ ...required, PORT: '0' })).toThrow(/PORT/);
    expect(() => validateEnv({ ...required, LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
    expect(() => validateEnv({ DATABASE_URL })).toThrow(/IAM_ENCRYPTION_KEY/);
    expect(() => validateEnv({ DATABASE_URL, IAM_ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow(/32 bytes/);
  });
});
