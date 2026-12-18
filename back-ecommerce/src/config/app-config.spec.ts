import { AppConfig, validateEnv } from './app-config';

const DATABASE_URL = 'postgresql://user:pass@localhost:5433/ecommerce_db';

describe('validateEnv / AppConfig', () => {
  it('aplica valores por defecto seguros', () => {
    const config = new AppConfig(validateEnv({ DATABASE_URL }));
    expect(config.port).toBe(3001);
    expect(config.nodeEnv).toBe('development');
    expect(config.isProduction).toBe(false);
    expect(config.corsOrigins).toEqual([]);
    expect(config.swaggerEnabled).toBe(true);
    expect(config.fileStorage).toEqual({ driver: 'local', localDir: '.storage' });
    expect(config.staffAuth.jwksUrl.href).toBe('http://localhost:3002/api/v1/.well-known/jwks.json');
    expect(config.staffAuth.issuer).toBe('commerce-erp');
    expect(config.integrationSecrets).toEqual([]);
    expect(config.customerAuth).toEqual({
      tokenSecret: null,
      cookieSecure: true,
      storefrontUrl: 'http://localhost:3000',
    });
    expect(config.email).toEqual({
      transport: 'mailpit',
      from: 'Tienda <no-reply@localhost>',
      mailpitUrl: 'http://localhost:8025',
    });
    expect(config.cronSecret).toBeNull();
  });

  it('IP del cliente y límite por IP: por defecto activo, en memoria y sin BFF', () => {
    const config = new AppConfig(validateEnv({ DATABASE_URL }));
    expect(config.clientIp).toEqual({ trustVercel: false, proxySecret: null });
    expect(config.rateLimit).toEqual({ enabled: true, allowlist: [], redisUrl: null });

    const tuned = new AppConfig(
      validateEnv({
        DATABASE_URL,
        VERCEL: '1',
        BFF_PROXY_SECRET: 'b'.repeat(32),
        RATE_LIMIT_ENABLED: 'false',
        RATE_LIMIT_ALLOWLIST: ' 203.0.113.7, 2001:db8::1 ,',
        REDIS_URL: 'rediss://default:token@example.upstash.io:6379',
      }),
    );
    expect(tuned.clientIp).toEqual({ trustVercel: true, proxySecret: 'b'.repeat(32) });
    expect(tuned.rateLimit).toEqual({
      enabled: false,
      allowlist: ['203.0.113.7', '2001:db8::1'],
      redisUrl: 'rediss://default:token@example.upstash.io:6379',
    });
    expect(() => new AppConfig(validateEnv({ DATABASE_URL, RATE_LIMIT_ALLOWLIST: 'oficina' }))).toThrow(
      /RATE_LIMIT_ALLOWLIST: no son IPs: oficina/,
    );
    expect(() => validateEnv({ DATABASE_URL, BFF_PROXY_SECRET: 'corto' })).toThrow(/BFF_PROXY_SECRET/);
    expect(() => validateEnv({ DATABASE_URL, REDIS_URL: 'http://localhost:6379' })).toThrow(/REDIS_URL/);
  });

  it('acepta el token de Vercel Cron solo si es largo', () => {
    expect(new AppConfig(validateEnv({ DATABASE_URL, CRON_SECRET: 'c'.repeat(16) })).cronSecret).toBe(
      'c'.repeat(16),
    );
    expect(() => validateEnv({ DATABASE_URL, CRON_SECRET: 'corto' })).toThrow(/CRON_SECRET/);
  });

  it('configura las cuentas de clientes y el transporte de correo', () => {
    const secret = 's'.repeat(32);
    const config = new AppConfig(
      validateEnv({
        DATABASE_URL,
        CUSTOMER_TOKEN_SECRET: secret,
        CUSTOMER_COOKIE_SECURE: 'false',
        STOREFRONT_URL: 'https://tienda.pe',
        EMAIL_TRANSPORT: 'resend',
        EMAIL_FROM: 'Tienda <hola@tienda.pe>',
        RESEND_API_KEY: 're_test',
      }),
    );
    expect(config.customerAuth).toEqual({
      tokenSecret: secret,
      cookieSecure: false,
      storefrontUrl: 'https://tienda.pe',
    });
    expect(config.email).toEqual({
      transport: 'resend',
      from: 'Tienda <hola@tienda.pe>',
      resendApiKey: 're_test',
    });
    expect(new AppConfig(validateEnv({ DATABASE_URL, EMAIL_TRANSPORT: 'log' })).email).toEqual({
      transport: 'log',
      from: 'Tienda <no-reply@localhost>',
    });
    expect(() => new AppConfig(validateEnv({ DATABASE_URL, EMAIL_TRANSPORT: 'resend' }))).toThrow(
      /RESEND_API_KEY/,
    );
    expect(() => validateEnv({ DATABASE_URL, CUSTOMER_TOKEN_SECRET: 'corto' })).toThrow(
      /CUSTOMER_TOKEN_SECRET/,
    );
    expect(() => validateEnv({ DATABASE_URL, EMAIL_TRANSPORT: 'smtp' })).toThrow(/EMAIL_TRANSPORT/);
  });

  it('webhook de Resend opcional y con formato whsec_', () => {
    expect(new AppConfig(validateEnv({ DATABASE_URL })).resendWebhookSecret).toBeNull();
    expect(
      new AppConfig(
        validateEnv({ DATABASE_URL, RESEND_WEBHOOK_SECRET: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw' }),
      ).resendWebhookSecret,
    ).toBe('whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw');
    expect(() => validateEnv({ DATABASE_URL, RESEND_WEBHOOK_SECRET: 'otro' })).toThrow(
      /RESEND_WEBHOOK_SECRET/,
    );
  });

  it('acepta el secreto de eventos del ERP y el anterior durante una rotación', () => {
    const current = 'n'.repeat(32);
    const previous = 'p'.repeat(32);
    expect(
      new AppConfig(validateEnv({ DATABASE_URL, INTEGRATION_EVENTS_SECRET: current })).integrationSecrets,
    ).toEqual([current]);
    expect(
      new AppConfig(
        validateEnv({
          DATABASE_URL,
          INTEGRATION_EVENTS_SECRET: current,
          INTEGRATION_EVENTS_PREVIOUS_SECRET: previous,
        }),
      ).integrationSecrets,
    ).toEqual([current, previous]);
    // Sin secreto vigente, el anterior solo no habilita nada.
    expect(
      new AppConfig(validateEnv({ DATABASE_URL, INTEGRATION_EVENTS_PREVIOUS_SECRET: previous }))
        .integrationSecrets,
    ).toEqual([]);
    expect(() => validateEnv({ DATABASE_URL, INTEGRATION_EVENTS_SECRET: 'corto' })).toThrow(
      /INTEGRATION_EVENTS_SECRET/,
    );
  });

  it('lee el JWKS del ERP y rechaza URLs que no sean http(s)', () => {
    const config = new AppConfig(
      validateEnv({
        DATABASE_URL,
        ERP_JWKS_URL: 'https://erp.example.pe/api/v1/.well-known/jwks.json',
        STAFF_TOKEN_ISSUER: 'erp-prod',
      }),
    );
    expect(config.staffAuth).toEqual({
      jwksUrl: new URL('https://erp.example.pe/api/v1/.well-known/jwks.json'),
      issuer: 'erp-prod',
    });
    expect(() => validateEnv({ DATABASE_URL, ERP_JWKS_URL: 'ftp://erp.example.pe/jwks.json' })).toThrow(
      /ERP_JWKS_URL/,
    );
  });

  it('interpreta tipos desde texto', () => {
    const config = new AppConfig(
      validateEnv({
        DATABASE_URL,
        NODE_ENV: 'production',
        PORT: '8080',
        CORS_ORIGINS: 'https://tienda.pe, https://admin.tienda.pe,',
        SWAGGER_ENABLED: 'false',
      }),
    );
    expect(config.port).toBe(8080);
    expect(config.isProduction).toBe(true);
    expect(config.corsOrigins).toEqual(['https://tienda.pe', 'https://admin.tienda.pe']);
    expect(config.swaggerEnabled).toBe(false);
  });

  it('la reserva de stock en el ERP se firma con el secreto de integración', () => {
    const config = (env: Record<string, unknown>) => new AppConfig(validateEnv({ DATABASE_URL, ...env }));
    expect(config({}).stockReservations).toBeNull();
    expect(
      config({
        ERP_STOCK_RESERVATIONS_URL: 'http://localhost:3002/api/v1/stock-reservations',
        INTEGRATION_EVENTS_SECRET: 's'.repeat(32),
      }).stockReservations,
    ).toEqual({ url: new URL('http://localhost:3002/api/v1/stock-reservations'), secret: 's'.repeat(32) });
    expect(() =>
      config({ ERP_STOCK_RESERVATIONS_URL: 'http://localhost:3002/api/v1/stock-reservations' }),
    ).toThrow(/INTEGRATION_EVENTS_SECRET/);
  });

  it('configura Culqi: llaves juntas, live solo en producción y autenticación del webhook', () => {
    const culqi = (env: Record<string, unknown>) =>
      new AppConfig(validateEnv({ DATABASE_URL, ...env })).culqi;
    expect(culqi({})).toEqual({ keys: null, webhookAuth: null });
    expect(
      culqi({
        CULQI_SECRET_KEY: 'sk_test_abc',
        CULQI_PUBLIC_KEY: 'pk_test_abc',
        CULQI_WEBHOOK_USERNAME: 'culqi',
        CULQI_WEBHOOK_PASSWORD: 'p'.repeat(16),
      }),
    ).toEqual({
      keys: {
        secretKey: 'sk_test_abc',
        publicKey: 'pk_test_abc',
        apiUrl: 'https://api.culqi.com',
        timeoutMs: 20_000,
      },
      webhookAuth: { username: 'culqi', password: 'p'.repeat(16) },
    });
    const live = { CULQI_SECRET_KEY: 'sk_live_abc', CULQI_PUBLIC_KEY: 'pk_live_abc' };
    const reservations = {
      ERP_STOCK_RESERVATIONS_URL: 'https://erp.example.pe/api/v1/stock-reservations',
      INTEGRATION_EVENTS_SECRET: 's'.repeat(32),
    };
    expect(
      culqi({ ...live, ...reservations, NODE_ENV: 'production', CULQI_TIMEOUT_MS: '5000' }).keys,
    ).toMatchObject({
      secretKey: 'sk_live_abc',
      timeoutMs: 5_000,
    });
    expect(() => culqi({ ...live, NODE_ENV: 'production' })).toThrow(/ERP_STOCK_RESERVATIONS_URL/);
    expect(() => culqi(live)).toThrow(/solo se usan en producción/);
    expect(() => culqi({ CULQI_SECRET_KEY: 'sk_live_abc', CULQI_PUBLIC_KEY: 'pk_test_abc' })).toThrow(
      /ambas de prueba/,
    );
    expect(() => culqi({ CULQI_SECRET_KEY: 'sk_test_abc' })).toThrow(/van juntas/);
    expect(() => culqi({ CULQI_WEBHOOK_USERNAME: 'culqi' })).toThrow(/van juntos/);
    expect(() => validateEnv({ DATABASE_URL, CULQI_SECRET_KEY: 'secret' })).toThrow(/CULQI_SECRET_KEY/);
    expect(() => validateEnv({ DATABASE_URL, CULQI_WEBHOOK_PASSWORD: 'corta' })).toThrow(
      /CULQI_WEBHOOK_PASSWORD/,
    );
  });

  it('no arranca con configuración inválida y explica qué falta', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ DATABASE_URL, PORT: '0' })).toThrow(/PORT/);
    expect(() => validateEnv({ DATABASE_URL, LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
  });
});
