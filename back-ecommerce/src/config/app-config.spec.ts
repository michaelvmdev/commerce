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

  it('no arranca con configuración inválida y explica qué falta', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ DATABASE_URL, PORT: '0' })).toThrow(/PORT/);
    expect(() => validateEnv({ DATABASE_URL, LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
  });
});
