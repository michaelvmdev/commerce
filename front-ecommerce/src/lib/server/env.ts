import { z } from 'zod';

/**
 * Variables del BFF, solo del lado del servidor (sin prefijo `NEXT_PUBLIC_`: nunca llegan al
 * navegador). Se validan al primer uso y no al importar, así `next build` no exige el entorno.
 */
const url = z.url({ protocol: /^https?$/ }).transform((value) => value.replace(/\/+$/, ''));
const optional = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value === '' ? undefined : value));

const schema = z.object({
  API_URL: url,
  SITE_URL: url.default('http://localhost:3000'),
  BFF_PROXY_SECRET: optional.pipe(
    z.string().min(32, 'BFF_PROXY_SECRET debe tener al menos 32 caracteres').optional(),
  ),
  /** Scripts de Culqi (los e2e los cambian por uno falso). */
  CULQI_SCRIPT_URL: optional.pipe(z.url().optional()),
  CULQI_3DS_SCRIPT_URL: optional.pipe(z.url().optional()),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  VERCEL: z.string().optional(),
});

export type ServerEnv = z.infer<typeof schema>;

let cached: ServerEnv | undefined;

export function serverEnv(): ServerEnv {
  if (cached !== undefined) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Configuración de la tienda inválida (ver .env.example):\n${issues.join('\n')}`);
  }
  cached = parsed.data;
  return cached;
}

/** Solo para pruebas. */
export function resetServerEnv(): void {
  cached = undefined;
}

/** Cookies `Secure` salvo en desarrollo y pruebas (localhost por http). */
export function secureCookies(env: ServerEnv = serverEnv()): boolean {
  return env.NODE_ENV === 'production';
}

export const CULQI_CHECKOUT_SCRIPT = 'https://js.culqi.com/checkout-js';
export const CULQI_3DS_SCRIPT = 'https://3ds.culqi.com';

export function culqiScripts(env: ServerEnv = serverEnv()): { checkout: string; threeDs: string } {
  return {
    checkout: env.CULQI_SCRIPT_URL ?? CULQI_CHECKOUT_SCRIPT,
    threeDs: env.CULQI_3DS_SCRIPT_URL ?? CULQI_3DS_SCRIPT,
  };
}
