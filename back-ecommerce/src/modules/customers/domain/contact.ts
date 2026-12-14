import { DomainError, err, ok, type Result, ValueObject } from '@commerce/kernel';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_MAX_LENGTH = 254;
/** Proveedores que ignoran los puntos de la parte local (`ana.torres` = `anatorres`). */
const DOTLESS_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

/** Correo del cliente, en minúsculas y sin espacios: es su login. */
export class EmailAddress extends ValueObject<{ value: string }> {
  static create(raw: string): Result<EmailAddress, DomainError> {
    const value = raw.trim().toLowerCase();
    if (value.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(value)) {
      return err(DomainError.validation('customers.invalid_email', 'El correo no es válido'));
    }
    return ok(new EmailAddress({ value }));
  }

  get value(): string {
    return this.props.value;
  }

  get localPart(): string {
    return this.props.value.slice(0, this.props.value.lastIndexOf('@'));
  }

  /**
   * Forma canónica para detectar cuentas duplicadas (doc 08 §1.1): sin `+alias` y, en Gmail,
   * sin puntos. No es el login: dos cuentas pueden compartirla, pero conviene saberlo.
   */
  get normalized(): string {
    const at = this.props.value.lastIndexOf('@');
    let domain = this.props.value.slice(at + 1);
    let local = this.localPart.split('+')[0]!;
    if (DOTLESS_DOMAINS.has(domain)) {
      local = local.replaceAll('.', '');
      domain = 'gmail.com';
    }
    return `${local}@${domain}`;
  }
}

/**
 * Teléfono en E.164 (doc 08 §1.1). Acepta celulares peruanos sin prefijo
 * (`987 654 321` → `+51987654321`), clave para WhatsApp y el courier.
 */
export class PhoneNumber extends ValueObject<{ value: string }> {
  static create(raw: string): Result<PhoneNumber, DomainError> {
    const compact = raw.replace(/[\s()-]/g, '');
    const value = /^9\d{8}$/.test(compact) ? `+51${compact}` : compact;
    if (!/^\+[1-9]\d{7,14}$/.test(value) || (value.startsWith('+51') && !/^\+51\d{9}$/.test(value))) {
      return err(
        DomainError.validation(
          'customers.invalid_phone',
          'El teléfono no es válido (ej. 987 654 321 o +51 987 654 321)',
        ),
      );
    }
    return ok(new PhoneNumber({ value }));
  }

  get value(): string {
    return this.props.value;
  }
}

/**
 * Contraseñas de clientes según NIST SP 800-63B: largo mínimo, sin reglas de composición,
 * contra una lista de contraseñas obvias y sin datos personales.
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

const COMMON_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  '87654321',
  'password',
  'password1',
  'contraseña',
  'contrasena',
  'qwertyui',
  'qwerty123',
  'iloveyou',
  'peru1234',
  'lima1234',
  'abc12345',
]);

export function checkPasswordStrength(
  password: string,
  personalWords: readonly string[],
): Result<void, DomainError> {
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH) {
    return weak(
      'customers.password_too_short',
      `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`,
    );
  }
  if (length > PASSWORD_MAX_LENGTH) {
    return weak(
      'customers.password_too_long',
      `La contraseña no puede superar ${PASSWORD_MAX_LENGTH} caracteres`,
    );
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || new Set(lower).size < 4) {
    return weak('customers.password_too_common', 'La contraseña es demasiado común o repetitiva');
  }
  const personal = personalWords.map((word) => word.toLowerCase()).filter((word) => word.length >= 4);
  if (personal.some((word) => lower.includes(word))) {
    return weak(
      'customers.password_contains_personal_data',
      'La contraseña no puede contener tu nombre ni tu correo',
    );
  }
  return ok(undefined);
}

function weak(code: string, message: string): Result<void, DomainError> {
  return err(DomainError.validation(code, message));
}
