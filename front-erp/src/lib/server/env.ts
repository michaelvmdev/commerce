import { z } from 'zod';

/**
 * Variables del BFF, solo del lado del servidor (sin prefijo `NEXT_PUBLIC_`: nunca llegan al
 * navegador). Se validan al primer uso y no al importar, así `next build` no exige el entorno.
 */
const apiUrl = z.url({ protocol: /^https?$/ }).transform((value) => value.replace(/\/+$/, ''));

const schema = z.object({
  ERP_API_URL: apiUrl,
  ECOMMERCE_API_URL: apiUrl,
  BFF_PROXY_SECRET: z
    .string()
    .optional()
    .transform((value) => (value === undefined || value === '' ? undefined : value))
    .pipe(z.string().min(32, 'BFF_PROXY_SECRET debe tener al menos 32 caracteres').optional()),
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
    throw new Error(`Configuración del BFF inválida (ver .env.example):\n${issues.join('\n')}`);
  }
  cached = parsed.data;
  return cached;
}

/** Solo para pruebas. */
export function resetServerEnv(): void {
  cached = undefined;
}

export type Api = 'erp' | 'store';

export function apiBaseUrl(api: Api, env: ServerEnv = serverEnv()): string {
  return api === 'erp' ? env.ERP_API_URL : env.ECOMMERCE_API_URL;
}

/** Cookies `Secure` salvo en desarrollo y pruebas (localhost por http). */
export function secureCookies(env: ServerEnv = serverEnv()): boolean {
  return env.NODE_ENV === 'production';
}
