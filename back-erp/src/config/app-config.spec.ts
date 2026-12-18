import { AppConfig, validateEnv } from './app-config';

const DATABASE_URL = 'postgresql://user:pass@localhost:5433/erp_db';
const IAM_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const required = { DATABASE_URL, IAM_ENCRYPTION_KEY };

describe('validateEnv / AppConfig', () => {
  it('IP del cliente y límite por IP: por defecto activo, en memoria y sin BFF', () => {
    const config = new AppConfig(validateEnv(required));
    expect(config.clientIp).toEqual({ trustVercel: false, proxySecret: null });
    expect(config.rateLimit).toEqual({ enabled: true, allowlist: [], redisUrl: null });
    const tuned = new AppConfig(
      validateEnv({
        ...required,
        VERCEL: '1',
        BFF_PROXY_SECRET: 'b'.repeat(32),
        RATE_LIMIT_ENABLED: 'false',
        RATE_LIMIT_ALLOWLIST: '203.0.113.7',
        REDIS_URL: 'redis://localhost:6379',
      }),
    );
    expect(tuned.clientIp).toEqual({ trustVercel: true, proxySecret: 'b'.repeat(32) });
    expect(tuned.rateLimit).toEqual({
      enabled: false,
      allowlist: ['203.0.113.7'],
      redisUrl: 'redis://localhost:6379',
    });
    expect(() => new AppConfig(validateEnv({ ...required, RATE_LIMIT_ALLOWLIST: '1.2.3' }))).toThrow(
      /RATE_LIMIT_ALLOWLIST/,
    );
  });

  it('correo al personal: Mailpit por defecto, Resend con su llave o solo log', () => {
    const config = new AppConfig(validateEnv(required));
    expect(config.email).toEqual({
      transport: 'mailpit',
      from: 'ERP <no-reply@localhost>',
      mailpitUrl: 'http://localhost:8025',
    });
    expect(config.backofficeUrl).toBe('http://localhost:3003');
    expect(
      new AppConfig(
        validateEnv({ ...required, EMAIL_TRANSPORT: 'resend', RESEND_API_KEY: 're_1', EMAIL_FROM: 'a@b.pe' }),
      ).email,
    ).toEqual({ transport: 'resend', from: 'a@b.pe', resendApiKey: 're_1' });
    expect(new AppConfig(validateEnv({ ...required, EMAIL_TRANSPORT: 'log' })).email).toEqual({
      transport: 'log',
      from: 'ERP <no-reply@localhost>',
    });
    expect(() => new AppConfig(validateEnv({ ...required, EMAIL_TRANSPORT: 'resend' }))).toThrow(
      /RESEND_API_KEY/,
    );
  });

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
    expect(config.integration).toEqual({
      delivery: null,
      receiveSecrets: [],
      relayAfterRequest: true,
      cronSecret: null,
    });
  });

  it('configura el relay del outbox hacia back-ecommerce', () => {
    const secret = 's'.repeat(32);
    const config = new AppConfig(
      validateEnv({
        ...required,
        ECOMMERCE_EVENTS_URL: 'https://api.tienda.pe/api/v1/integration/erp-events',
        INTEGRATION_EVENTS_SECRET: secret,
        INTEGRATION_EVENTS_PREVIOUS_SECRET: 'p'.repeat(32),
        OUTBOX_RELAY_AFTER_REQUEST: 'false',
        CRON_SECRET: 'c'.repeat(16),
      }),
    );
    expect(config.integration).toEqual({
      delivery: { url: new URL('https://api.tienda.pe/api/v1/integration/erp-events'), secret },
      receiveSecrets: [secret, 'p'.repeat(32)],
      relayAfterRequest: false,
      cronSecret: 'c'.repeat(16),
    });
    expect(() =>
      validateEnv({
        ...required,
        ECOMMERCE_EVENTS_URL: 'https://api.tienda.pe/api/v1/integration/erp-events',
      }),
    ).toThrow(/INTEGRATION_EVENTS_SECRET: es obligatorio/);
    expect(() => validateEnv({ ...required, INTEGRATION_EVENTS_SECRET: 'corto' })).toThrow(
      /INTEGRATION_EVENTS_SECRET/,
    );
    expect(() => validateEnv({ ...required, CRON_SECRET: 'corto' })).toThrow(/CRON_SECRET/);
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
