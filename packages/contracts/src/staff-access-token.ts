import { z } from 'zod';

/**
 * Contrato del JWT de acceso del PERSONAL (doc 17 §3.2). Lo emite el `iam` del ERP
 * firmado con ES256; `back-erp` y `back-ecommerce` lo verifican con el JWKS publicado
 * en `GET /api/v1/.well-known/jwks.json` del ERP.
 */
export const STAFF_TOKEN_ALGORITHM = 'ES256';

/** Audiencias: un solo login del backoffice sirve para las dos APIs. */
export const STAFF_TOKEN_AUDIENCES = ['erp', 'ecommerce'] as const;
export type StaffTokenAudience = (typeof STAFF_TOKEN_AUDIENCES)[number];

/** Permiso con prefijo de sistema: `erp:inventory.adjust`, `ecommerce:promotions.write`. */
export const PERMISSION_CODE_PATTERN = /^(erp|ecommerce):[a-z][a-z_]*\.[a-z][a-z_]*$/;

export const STAFF_PENDING_STEPS = ['password_change', 'totp_enrollment'] as const;
export type StaffPendingStep = (typeof STAFF_PENDING_STEPS)[number];

export const staffAccessTokenClaimsSchema = z.object({
  iss: z.string().min(1),
  sub: z.uuid(),
  aud: z.union([z.enum(STAFF_TOKEN_AUDIENCES), z.array(z.enum(STAFF_TOKEN_AUDIENCES)).min(1)]),
  iat: z.int().nonnegative(),
  exp: z.int().positive(),
  jti: z.uuid(),
  email: z.email(),
  name: z.string().min(1),
  /** Métodos de autenticación usados (RFC 8176): `pwd` y, con 2FA, `otp`. */
  amr: z.array(z.enum(['pwd', 'otp'])).min(1),
  /**
   * Pasos que el usuario debe completar antes de operar: cambiar la contraseña temporal
   * y/o activar 2FA (obligatorio para `admin`). Con pasos pendientes, las APIs solo
   * aceptan los endpoints que los resuelven.
   */
  pending: z.array(z.enum(STAFF_PENDING_STEPS)),
  permissions: z.array(z.string().regex(PERMISSION_CODE_PATTERN)),
});

export type StaffAccessTokenClaims = z.infer<typeof staffAccessTokenClaimsSchema>;
