import { isIP } from 'node:net';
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
  /**
   * Secreto HMAC compartido con back-erp para los eventos de integración (ADR 0003). Sin él,
   * `POST /integration/erp-events` responde 503 y los eventos esperan en el outbox del ERP.
   */
  INTEGRATION_EVENTS_SECRET: z.string().min(32).optional(),
  /** Secreto anterior, aceptado durante una rotación. */
  INTEGRATION_EVENTS_PREVIOUS_SECRET: z.string().min(32).optional(),
  /**
   * Relay del outbox hacia el ERP (ADR 0003): URL de `…/api/v1/integration/ecommerce-events` de
   * back-erp, firmado con INTEGRATION_EVENTS_SECRET. Sin ella, los eventos esperan en el outbox.
   */
  ERP_EVENTS_URL: z.url({ protocol: /^https?$/ }).optional(),
  /**
   * Reserva síncrona de stock en back-erp antes de cobrar (doc 17 §3.4): URL de
   * `…/api/v1/stock-reservations`, firmada con INTEGRATION_EVENTS_SECRET. Sin ella no se reserva
   * (solo desarrollo y pruebas): con llaves live de Culqi es obligatoria.
   */
  ERP_STOCK_RESERVATIONS_URL: z.url({ protocol: /^https?$/ }).optional(),
  /** Publicar justo después de cada escritura (además del Cron). */
  OUTBOX_RELAY_AFTER_REQUEST: z.stringbool().default(true),
  /**
   * Secreto HS256 de los JWT de acceso de los CLIENTES (solo este back los firma y verifica).
   * Sin él, los endpoints de clientes responden 503.
   */
  CUSTOMER_TOKEN_SECRET: z.string().min(32).optional(),
  /** Cookies de sesión del cliente con `Secure` (false solo en local sin HTTPS). */
  CUSTOMER_COOKIE_SECURE: z.stringbool().default(true),
  /** Base de los enlaces de los correos (verificar correo, restablecer contraseña). */
  STOREFRONT_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3000'),
  /** Envío de correo: Mailpit en local, Resend en Vercel, `log` solo registra (sin enviar). */
  EMAIL_TRANSPORT: z.enum(['mailpit', 'resend', 'log']).default('mailpit'),
  EMAIL_FROM: z.string().min(3).default('Tienda <no-reply@localhost>'),
  MAILPIT_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:8025'),
  RESEND_API_KEY: z.string().min(1).optional(),
  /**
   * Secreto de firma del webhook de Resend (`whsec_…`, Svix): entregas, rebotes y quejas.
   * Sin él, el webhook responde 503.
   */
  RESEND_WEBHOOK_SECRET: z
    .string()
    .regex(/^whsec_[A-Za-z0-9+/=]+$/, 'debe empezar con whsec_')
    .optional(),
  /**
   * Buzón de soporte que recibe Resend (`soporte@inbound.tienda.pe`): las respuestas a los correos
   * de un ticket van a `soporte+<token>@…` y el webhook `email.received` las agrega al ticket.
   * Sin él (o sin `EMAIL_TRANSPORT=resend`) no hay correo entrante.
   */
  SUPPORT_INBOUND_ADDRESS: z.email().optional(),
  /**
   * Token de Vercel Cron (`Authorization: Bearer $CRON_SECRET`) para los barridos internos
   * (`/internal/*`). Sin él, esos endpoints responden 401.
   */
  CRON_SECRET: z.string().min(16).optional(),
  /**
   * Culqi (doc 04 §5): llave secreta (`sk_test_…` en local/preview, `sk_live_…` solo en
   * Production) y pública (`pk_…`, para Culqi Checkout en el navegador). Sin ellas no se cobra (503).
   */
  CULQI_SECRET_KEY: z
    .string()
    .regex(/^sk_(test|live)_[A-Za-z0-9]+$/, 'debe empezar con sk_test_ o sk_live_')
    .optional(),
  CULQI_PUBLIC_KEY: z
    .string()
    .regex(/^pk_(test|live)_[A-Za-z0-9]+$/, 'debe empezar con pk_test_ o pk_live_')
    .optional(),
  CULQI_API_URL: z.url({ protocol: /^https?$/ }).default('https://api.culqi.com'),
  CULQI_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(20_000),
  /** Autenticación básica que se configura en el webhook del CulqiPanel (recomendada). */
  CULQI_WEBHOOK_USERNAME: z.string().min(1).optional(),
  CULQI_WEBHOOK_PASSWORD: z.string().min(16).optional(),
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

function culqiConfig(env: Env): AppConfig['culqi'] {
  const fail = (message: string): never => {
    throw new Error(`Configuración de entorno inválida:\n  - ${message}`);
  };
  if ((env.CULQI_WEBHOOK_USERNAME === undefined) !== (env.CULQI_WEBHOOK_PASSWORD === undefined)) {
    fail('CULQI_WEBHOOK_USERNAME y CULQI_WEBHOOK_PASSWORD van juntos');
  }
  const webhookAuth =
    env.CULQI_WEBHOOK_USERNAME === undefined || env.CULQI_WEBHOOK_PASSWORD === undefined
      ? null
      : { username: env.CULQI_WEBHOOK_USERNAME, password: env.CULQI_WEBHOOK_PASSWORD };
  if (env.CULQI_SECRET_KEY === undefined && env.CULQI_PUBLIC_KEY === undefined) {
    return { keys: null, webhookAuth };
  }
  if (env.CULQI_SECRET_KEY === undefined || env.CULQI_PUBLIC_KEY === undefined) {
    return fail('CULQI_SECRET_KEY y CULQI_PUBLIC_KEY van juntas');
  }
  const live = env.CULQI_SECRET_KEY.startsWith('sk_live_');
  if (live !== env.CULQI_PUBLIC_KEY.startsWith('pk_live_')) {
    fail('las llaves de Culqi deben ser ambas de prueba o ambas live');
  }
  if (live && env.NODE_ENV !== 'production') {
    fail('las llaves live de Culqi solo se usan en producción (NODE_ENV=production)');
  }
  if (live && env.ERP_STOCK_RESERVATIONS_URL === undefined) {
    fail('con llaves live de Culqi, ERP_STOCK_RESERVATIONS_URL es obligatorio (no vender sin stock)');
  }
  return {
    keys: {
      secretKey: env.CULQI_SECRET_KEY,
      publicKey: env.CULQI_PUBLIC_KEY,
      apiUrl: env.CULQI_API_URL,
      timeoutMs: env.CULQI_TIMEOUT_MS,
    },
    webhookAuth,
  };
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
  readonly staffAuth: { readonly jwksUrl: URL; readonly issuer: string };
  /** Secretos aceptados para eventos del ERP (vacío = integración deshabilitada). */
  readonly integrationSecrets: readonly string[];
  readonly outboxRelay: {
    /** null = relay deshabilitado (los eventos esperan en el outbox). */
    readonly delivery: { readonly url: URL; readonly secret: string } | null;
    readonly afterRequest: boolean;
  };
  /** null = sin reserva de stock en el ERP antes de cobrar (solo desarrollo y pruebas). */
  readonly stockReservations: { readonly url: URL; readonly secret: string } | null;
  readonly customerAuth: {
    /** null = identidad de clientes deshabilitada (503). */
    readonly tokenSecret: string | null;
    readonly cookieSecure: boolean;
    readonly storefrontUrl: string;
  };
  readonly email:
    | { readonly transport: 'mailpit'; readonly from: string; readonly mailpitUrl: string }
    | { readonly transport: 'resend'; readonly from: string; readonly resendApiKey: string }
    | { readonly transport: 'log'; readonly from: string };
  /** null = webhook de Resend deshabilitado (503). */
  readonly resendWebhookSecret: string | null;
  /** null = sin correo entrante de soporte. */
  readonly supportInboundAddress: string | null;
  /** null = barridos de Vercel Cron deshabilitados (401). */
  readonly cronSecret: string | null;
  readonly culqi: {
    /** null = sin llaves: no se cobra (503). */
    readonly keys: {
      readonly secretKey: string;
      readonly publicKey: string;
      readonly apiUrl: string;
      readonly timeoutMs: number;
    } | null;
    /** null = el webhook no exige autenticación básica (igual se consulta el cargo a Culqi). */
    readonly webhookAuth: { readonly username: string; readonly password: string } | null;
  };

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
    this.staffAuth = { jwksUrl: new URL(env.ERP_JWKS_URL), issuer: env.STAFF_TOKEN_ISSUER };
    this.integrationSecrets =
      env.INTEGRATION_EVENTS_SECRET === undefined
        ? []
        : [env.INTEGRATION_EVENTS_SECRET, env.INTEGRATION_EVENTS_PREVIOUS_SECRET].filter(
            (secret): secret is string => secret !== undefined,
          );
    this.customerAuth = {
      tokenSecret: env.CUSTOMER_TOKEN_SECRET ?? null,
      cookieSecure: env.CUSTOMER_COOKIE_SECURE,
      storefrontUrl: env.STOREFRONT_URL,
    };
    this.email = emailConfig(env);
    this.resendWebhookSecret = env.RESEND_WEBHOOK_SECRET ?? null;
    this.supportInboundAddress = env.SUPPORT_INBOUND_ADDRESS?.toLowerCase() ?? null;
    this.cronSecret = env.CRON_SECRET ?? null;
    if (env.ERP_EVENTS_URL !== undefined && env.INTEGRATION_EVENTS_SECRET === undefined) {
      throw new Error(
        'Configuración de entorno inválida:\n  - INTEGRATION_EVENTS_SECRET: es obligatorio si se define ERP_EVENTS_URL',
      );
    }
    if (env.ERP_STOCK_RESERVATIONS_URL !== undefined && env.INTEGRATION_EVENTS_SECRET === undefined) {
      throw new Error(
        'Configuración de entorno inválida:\n  - INTEGRATION_EVENTS_SECRET: es obligatorio si se define ERP_STOCK_RESERVATIONS_URL',
      );
    }
    this.stockReservations =
      env.ERP_STOCK_RESERVATIONS_URL === undefined || env.INTEGRATION_EVENTS_SECRET === undefined
        ? null
        : { url: new URL(env.ERP_STOCK_RESERVATIONS_URL), secret: env.INTEGRATION_EVENTS_SECRET };
    this.outboxRelay = {
      delivery:
        env.ERP_EVENTS_URL === undefined || env.INTEGRATION_EVENTS_SECRET === undefined
          ? null
          : { url: new URL(env.ERP_EVENTS_URL), secret: env.INTEGRATION_EVENTS_SECRET },
      afterRequest: env.OUTBOX_RELAY_AFTER_REQUEST,
    };
    this.culqi = culqiConfig(env);
    const edge = edgeConfig(env);
    this.clientIp = edge.clientIp;
    this.rateLimit = edge.rateLimit;
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }
}
