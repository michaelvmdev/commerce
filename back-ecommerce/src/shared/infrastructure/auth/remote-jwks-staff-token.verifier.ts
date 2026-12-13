import { ServiceUnavailableException } from '@nestjs/common';
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import {
  STAFF_TOKEN_ALGORITHM,
  staffAccessTokenClaimsSchema,
  type StaffTokenAudience,
} from '@commerce/contracts';
import { type Clock } from '@commerce/kernel';
import { type AccessTokenVerifier, type AuthenticatedStaff } from '../../application/auth';

/** Igual al `Cache-Control: max-age` del JWKS del ERP. */
const JWKS_CACHE_MAX_AGE_MS = 5 * 60_000;
/** Un `kid` desconocido recarga el JWKS como máximo cada 30 s (evita abusar del ERP). */
const JWKS_COOLDOWN_MS = 30_000;
const JWKS_TIMEOUT_MS = 5_000;

/** Errores que significan «no pude obtener las claves», no «el token es inválido». */
const KEY_SET_UNAVAILABLE_CODES = new Set(['ERR_JOSE_GENERIC', 'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID']);

export interface StaffTokenVerifierOptions {
  readonly issuer: string;
  readonly audience: StaffTokenAudience;
}

/**
 * Verifica los JWT del personal emitidos por el `iam` de back-erp con su JWKS público:
 * sin secretos compartidos. Las claves se cachean por instancia (`createRemoteJWKSet`).
 *
 * Si el JWKS no responde, lanza 503 en lugar de 401: un token válido no debe cerrar la
 * sesión del backoffice solo porque el ERP está caído un momento.
 */
export class RemoteJwksStaffTokenVerifier implements AccessTokenVerifier {
  constructor(
    private readonly keySet: JWTVerifyGetKey,
    private readonly options: StaffTokenVerifierOptions,
    private readonly clock: Clock,
  ) {}

  static fromUrl(
    jwksUrl: URL,
    options: StaffTokenVerifierOptions,
    clock: Clock,
  ): RemoteJwksStaffTokenVerifier {
    const keySet = createRemoteJWKSet(jwksUrl, {
      cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
      cooldownDuration: JWKS_COOLDOWN_MS,
      timeoutDuration: JWKS_TIMEOUT_MS,
    });
    return new RemoteJwksStaffTokenVerifier(keySet, options, clock);
  }

  async verify(token: string): Promise<AuthenticatedStaff | null> {
    let payload: unknown;
    try {
      ({ payload } = await jwtVerify(token, this.keySet, {
        issuer: this.options.issuer,
        audience: this.options.audience,
        algorithms: [STAFF_TOKEN_ALGORITHM],
        currentDate: this.clock.now(),
      }));
    } catch (error) {
      if (isKeySetUnavailable(error)) {
        throw new ServiceUnavailableException(
          'No se pudieron obtener las claves de verificación del personal. Vuelve a intentarlo.',
          { cause: error },
        );
      }
      return null;
    }
    const claims = staffAccessTokenClaimsSchema.safeParse(payload);
    if (!claims.success) return null;
    const { sub, email, name, amr, pending, permissions } = claims.data;
    return { userId: sub, email, name, amr, pending, permissions };
  }
}

function isKeySetUnavailable(error: unknown): boolean {
  return !(error instanceof errors.JOSEError) || KEY_SET_UNAVAILABLE_CODES.has(error.code);
}
