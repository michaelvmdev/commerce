import { isIP } from 'node:net';
import { z } from 'zod';

/**
 * Variables de entorno validadas al arrancar: si falta o es inválida alguna,
 * la aplicación NO inicia (mejor fallar rápido que a mitad de una venta).
 */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3002),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    /** Orígenes permitidos para CORS, separados por coma. Vacío = ninguno. */
    CORS_ORIGINS: z.string().default(''),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    SWAGGER_ENABLED: z.stringbool().default(true),
    FILE_STORAGE_DRIVER: z.enum(['local']).default('local'),
    FILE_STORAGE_LOCAL_DIR: z.string().min(1).default('.storage'),
    /** `iss` de los JWT del personal (lo verifican back-erp y back-ecommerce). */
    IAM_ISSUER: z.string().min(1).default('commerce-erp'),
    /**
     * Clave maestra AES-256 en base64 (32 bytes) que cifra las claves de firma y los
     * secretos TOTP en la BD. Generar con:
     * node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
     */
    IAM_ENCRYPTION_KEY: z
      .base64()
      .refine((value) => Buffer.from(value, 'base64').length === 32, 'debe ser de 32 bytes en base64'),
    IAM_ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    IAM_REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    /** Cookies `Secure` (solo HTTPS). Desactivar solo en desarrollo local sin HTTPS. */
    IAM_COOKIE_SECURE: z.stringbool().default(true),
    /**
     * Relay del outbox (ADR 0003): URL del endpoint de eventos de back-ecommerce
     * (`…/api/v1/integration/erp-events`). Sin ella, los eventos quedan en el outbox.
     */
    ECOMMERCE_EVENTS_URL: z.url({ protocol: /^https?$/ }).optional(),
    /**
     * Secreto HMAC compartido con back-ecommerce (≥ 32 caracteres aleatorios). Firma lo que el
     * ERP envía y verifica lo que recibe en `POST /api/v1/integration/ecommerce-events`.
     */
    INTEGRATION_EVENTS_SECRET: z.string().min(32).optional(),
    /** Secreto anterior, aceptado al recibir solo mientras dura una rotación. */
    INTEGRATION_EVENTS_PREVIOUS_SECRET: z.string().min(32).optional(),
    /** Publicar justo después de cada escritura (además del Cron). */
    OUTBOX_RELAY_AFTER_REQUEST: z.stringbool().default(true),
    /** Lo envía Vercel Cron en `Authorization: Bearer …` (≥ 16 caracteres). */
    CRON_SECRET: z.string().min(16).optional(),
    /** Enviar al PSE justo después de emitir un comprobante (además del Cron). */
    BILLING_SUBMIT_AFTER_ISSUE: z.stringbool().default(true),
    /** Vercel define `VERCEL=1` en sus funciones: entonces la IP del cliente sale de `x-vercel-forwarded-for`. */
    VERCEL: z.string().optional(),
    /**
     * Secreto que el BFF de Next envía en `X-BFF-Secret` junto con `X-Client-IP` (la IP del navegador),
     * porque detrás del BFF la API solo ve la IP de la función del front. ≥ 32 caracteres aleatorios.
     */
    BFF_PROXY_SECRET: z.string().min(32).optional(),
    /** Límite de peticiones por IP en login, registro, formularios públicos, cupones y pagos. */
    RATE_LIMIT_ENABLED: z.stringbool().default(true),
    /** IPs exentas del límite, separadas por coma (monitoreo, oficina). */
    RATE_LIMIT_ALLOWLIST: z.string().default(''),
    /**
     * Redis de los contadores (Upstash en Vercel: `rediss://default:<token>@<host>:6379`; local:
     * `redis://localhost:6379`). Sin él, cada instancia cuenta en memoria (solo desarrollo).
     */
    REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
    /** Correo al personal (resumen diario de avisos): Mailpit en local, Resend en Vercel, o solo log. */
    EMAIL_TRANSPORT: z.enum(['mailpit', 'resend', 'log']).default('mailpit'),
    EMAIL_FROM: z.string().min(3).default('ERP <no-reply@localhost>'),
    MAILPIT_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:8025'),
    RESEND_API_KEY: z.string().min(1).optional(),
    /** URL del backoffice (`front-erp`): los correos enlazan a su bandeja de avisos. */
    BACKOFFICE_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3003'),
  })
  .superRefine((env, ctx) => {
    if (env.ECOMMERCE_EVENTS_URL !== undefined && env.INTEGRATION_EVENTS_SECRET === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['INTEGRATION_EVENTS_SECRET'],
        message: 'es obligatorio si se define ECOMMERCE_EVENTS_URL',
      });
    }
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

function emailConfig(env: Env): AppConfig['email'] {
  switch (env.EMAIL_TRANSPORT) {
    case 'resend':
      if (env.RESEND_API_KEY === undefined) {
        throw new Error(
          'Configuración de entorno inválida:\n  - RESEND_API_KEY: requerido con EMAIL_TRANSPORT=resend',
        );
      }
      return { transport: 'resend', from: env.EMAIL_FROM, resendApiKey: env.RESEND_API_KEY };
    case 'mailpit':
      return { transport: 'mailpit', from: env.EMAIL_FROM, mailpitUrl: env.MAILPIT_URL };
    case 'log':
      return { transport: 'log', from: env.EMAIL_FROM };
  }
}

/** IP del cliente y límite por IP (comunes a todos los endpoints públicos). */
function edgeConfig(env: Env): Pick<AppConfig, 'clientIp' | 'rateLimit'> {
  const allowlist = env.RATE_LIMIT_ALLOWLIST.split(',')
    .map((ip) => ip.trim())
    .filter(Boolean);
  const invalid = allowlist.filter((ip) => isIP(ip) === 0);
  if (invalid.length > 0) {
    throw new Error(
      `Configuración de entorno inválida:\n  - RATE_LIMIT_ALLOWLIST: no son IPs: ${invalid.join(', ')}`,
    );
  }
  return {
    clientIp: { trustVercel: env.VERCEL === '1', proxySecret: env.BFF_PROXY_SECRET ?? null },
    rateLimit: { enabled: env.RATE_LIMIT_ENABLED, allowlist, redisUrl: env.REDIS_URL ?? null },
  };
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
  readonly iam: {
    readonly issuer: string;
    readonly encryptionKey: Buffer;
    readonly accessTokenTtlSeconds: number;
    readonly refreshTokenTtlMs: number;
    readonly cookieSecure: boolean;
  };
  readonly integration: {
    /** null = relay deshabilitado (los eventos esperan en el outbox). */
    readonly delivery: { readonly url: URL; readonly secret: string } | null;
    /** Secretos para verificar los eventos del e-commerce (vacío = recepción deshabilitada, 503). */
    readonly receiveSecrets: readonly string[];
    readonly relayAfterRequest: boolean;
    readonly cronSecret: string | null;
  };
  readonly billing: {
    readonly submitAfterIssue: boolean;
  };
  readonly email:
    | { readonly transport: 'mailpit'; readonly from: string; readonly mailpitUrl: string }
    | { readonly transport: 'resend'; readonly from: string; readonly resendApiKey: string }
    | { readonly transport: 'log'; readonly from: string };
  /** URL base del backoffice para los enlaces de los correos. */
  readonly backofficeUrl: string;

  readonly clientIp: {
    /** En Vercel: la IP sale de `x-vercel-forwarded-for` (Vercel descarta la que mande el cliente). */
    readonly trustVercel: boolean;
    /** null = no se acepta `X-Client-IP` de un BFF. */
    readonly proxySecret: string | null;
  };
  readonly rateLimit: {
    readonly enabled: boolean;
    readonly allowlist: readonly string[];
    /** null = contadores en memoria por instancia (solo desarrollo). */
    readonly redisUrl: string | null;
  };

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
    this.iam = {
      issuer: env.IAM_ISSUER,
      encryptionKey: Buffer.from(env.IAM_ENCRYPTION_KEY, 'base64'),
      accessTokenTtlSeconds: env.IAM_ACCESS_TOKEN_TTL_SECONDS,
      refreshTokenTtlMs: env.IAM_REFRESH_TOKEN_TTL_DAYS * 24 * 3_600_000,
      cookieSecure: env.IAM_COOKIE_SECURE,
    };
    this.integration = {
      delivery:
        env.ECOMMERCE_EVENTS_URL !== undefined && env.INTEGRATION_EVENTS_SECRET !== undefined
          ? { url: new URL(env.ECOMMERCE_EVENTS_URL), secret: env.INTEGRATION_EVENTS_SECRET }
          : null,
      receiveSecrets:
        env.INTEGRATION_EVENTS_SECRET === undefined
          ? []
          : [env.INTEGRATION_EVENTS_SECRET, env.INTEGRATION_EVENTS_PREVIOUS_SECRET].filter(
              (secret): secret is string => secret !== undefined,
            ),
      relayAfterRequest: env.OUTBOX_RELAY_AFTER_REQUEST,
      cronSecret: env.CRON_SECRET ?? null,
    };
    this.billing = { submitAfterIssue: env.BILLING_SUBMIT_AFTER_ISSUE };
    this.email = emailConfig(env);
    this.backofficeUrl = env.BACKOFFICE_URL;
    const edge = edgeConfig(env);
    this.clientIp = edge.clientIp;
    this.rateLimit = edge.rateLimit;
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }
}
