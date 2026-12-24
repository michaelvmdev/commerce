import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Piezas puras de los envíos de marketing y de los avisos que el cliente pidió (doc 09 §3,
 * «Solicitudes»): el código del cupón personal de un paso y las reglas de «volvió a stock» y
 * «bajó de precio».
 */

/** Sin 0/O/1/I/L: se dictan y se copian sin confusión. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 9;

/**
 * Código del cupón personal de un paso: `MKT` + 9 caracteres derivados del resumen
 * (SHA-256 de la inscripción y el paso). Es **determinístico**: si el envío se reintenta, el
 * cupón no se duplica. Solo sirve a la cuenta del cliente, así que no necesita ser secreto.
 */
export function flowCouponCode(digest: Uint8Array): string {
  if (digest.length < CODE_LENGTH) throw new Error('Resumen demasiado corto');
  let code = 'MKT';
  for (let i = 0; i < CODE_LENGTH; i += 1) code += ALPHABET[digest[i]! % ALPHABET.length];
  return code;
}

/** Vence a los días del paso, pero nunca después del fin de la promoción. */
export function couponExpiry(now: Date, validDays: number, promotionEndsAt: Date | null): Date {
  const at = new Date(now.getTime() + validDays * 86_400_000);
  return promotionEndsAt !== null && promotionEndsAt < at ? promotionEndsAt : at;
}

// ─── Volvió a stock / bajó de precio ──────────────────────────────────────────

export const MAX_ALERTS_PER_EMAIL = 50;

export function normalizeAlertEmail(raw: string): Result<string, DomainError> {
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return err(
      DomainError.validation('marketing.invalid_email', 'El correo no es válido', { field: 'email' }),
    );
  }
  return ok(email);
}

/** El umbral (opcional) debe ser menor que el precio de hoy. */
export function validatePriceThreshold(
  thresholdCents: number | null,
  currentCents: number,
): Result<number | null, DomainError> {
  if (thresholdCents === null) return ok(null);
  if (!Number.isInteger(thresholdCents) || thresholdCents <= 0 || thresholdCents >= currentCents) {
    return err(
      DomainError.validation(
        'marketing.invalid_threshold',
        'El precio de aviso debe ser mayor que 0 y menor que el precio actual',
        { field: 'thresholdCents', currentCents },
      ),
    );
  }
  return ok(thresholdCents);
}

/** ¿Se cumple el aviso? Bajó del precio al suscribirse y, si hay umbral, llegó a él. */
export function priceDropReached(
  currentCents: number,
  priceAtSubscriptionCents: number,
  thresholdCents: number | null,
): boolean {
  if (currentCents >= priceAtSubscriptionCents) return false;
  return thresholdCents === null || currentCents <= thresholdCents;
}
