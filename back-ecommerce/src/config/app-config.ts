import { z } from 'zod';

/**
 * Variables de entorno validadas al arrancar: si falta o es inválida alguna,
 * la aplicación NO inicia (mejor fallar rápido que a mitad de una venta).
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** Orígenes permitidos para CORS, separados por coma. Vacío = ninguno. */
  CORS_ORIGINS: z.string().default(''),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SWAGGER_ENABLED: z.stringbool().default(true),
  FILE_STORAGE_DRIVER: z.enum(['local']).default('local'),
  FILE_STORAGE_LOCAL_DIR: z.string().min(1).default('.storage'),
  /**
   * JWKS del iam del ERP: claves públicas para verificar los JWT del personal (backoffice).
   * En Vercel: la URL de producción/preview de back-erp.
   */
  ERP_JWKS_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3002/api/v1/.well-known/jwks.json'),
  /** `iss` esperado en los JWT del personal (igual a IAM_ISSUER de back-erp). */
  STAFF_TOKEN_ISSUER: z.string().min(1).default('commerce-erp'),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuración de entorno inválida:\n${problems}`);
  }
  return parsed.data;
}

/** Configuración tipada para inyectar en lugar de leer process.env. */
export class AppConfig {
  readonly nodeEnv: Env['NODE_ENV'];
  readonly port: number;
  readonly databaseUrl: string;
  readonly corsOrigins: string[];
  readonly logLevel: Env['LOG_LEVEL'];
  readonly swaggerEnabled: boolean;
  readonly fileStorage: { driver: Env['FILE_STORAGE_DRIVER']; localDir: string };
  readonly staffAuth: { readonly jwksUrl: URL; readonly issuer: string };

  constructor(env: Env) {
    this.nodeEnv = env.NODE_ENV;
    this.port = env.PORT;
    this.databaseUrl = env.DATABASE_URL;
    this.corsOrigins = env.CORS_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    this.logLevel = env.LOG_LEVEL;
    this.swaggerEnabled = env.SWAGGER_ENABLED;
    this.fileStorage = { driver: env.FILE_STORAGE_DRIVER, localDir: env.FILE_STORAGE_LOCAL_DIR };
    this.staffAuth = { jwksUrl: new URL(env.ERP_JWKS_URL), issuer: env.STAFF_TOKEN_ISSUER };
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }
}
