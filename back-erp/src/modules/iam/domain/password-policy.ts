import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Política de contraseñas según NIST SP 800-63B: largo mínimo, sin reglas de
 * composición forzadas, contra una lista de contraseñas obvias y sin datos personales.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

const COMMON_PASSWORDS = new Set([
  '123456789012',
  '1234567890123',
  'password1234',
  'contraseña123',
  'contrasena123',
  'qwertyuiop12',
  'administrador',
  'peru12345678',
]);

export interface PasswordContext {
  /** Parte local del correo y palabras del nombre que no deben aparecer en la contraseña. */
  readonly personalWords: readonly string[];
}

export function checkPasswordStrength(password: string, context: PasswordContext): Result<void, DomainError> {
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH) {
    return weak(
      'iam.password_too_short',
      `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`,
    );
  }
  if (length > PASSWORD_MAX_LENGTH) {
    return weak('iam.password_too_long', `La contraseña no puede superar ${PASSWORD_MAX_LENGTH} caracteres`);
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || new Set(lower).size < 4) {
    return weak('iam.password_too_common', 'La contraseña es demasiado común o repetitiva');
  }
  const personal = context.personalWords.map((w) => w.toLowerCase()).filter((w) => w.length >= 4);
  if (personal.some((word) => lower.includes(word))) {
    return weak(
      'iam.password_contains_personal_data',
      'La contraseña no puede contener tu nombre ni tu correo',
    );
  }
  return ok(undefined);
}

function weak(code: string, message: string): Result<void, DomainError> {
  return err(DomainError.validation(code, message));
}
