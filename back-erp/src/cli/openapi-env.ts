/** La configuración se valida al importar `AppModule`; en modo `preview` estos valores no se usan. */
const PLACEHOLDER_ENV: Record<string, string> = {
  DATABASE_URL: 'postgresql://openapi:openapi@localhost:5432/openapi',
  IAM_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
};

for (const [key, value] of Object.entries(PLACEHOLDER_ENV)) process.env[key] ??= value;
