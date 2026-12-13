import { DomainError, err, ok, type Result, ValueObject } from '@commerce/kernel';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_LENGTH = 254;

/** Correo del personal, normalizado (sin espacios, en minúsculas): es el login. */
export class EmailAddress extends ValueObject<{ value: string }> {
  static create(raw: string): Result<EmailAddress, DomainError> {
    const value = raw.trim().toLowerCase();
    if (value.length > MAX_LENGTH || !EMAIL_PATTERN.test(value)) {
      return err(DomainError.validation('iam.invalid_email', 'El correo no es válido', { email: raw }));
    }
    return ok(new EmailAddress({ value }));
  }

  get value(): string {
    return this.props.value;
  }

  /** Parte antes de la @ (para evitar contraseñas que la contengan). */
  get localPart(): string {
    return this.props.value.slice(0, this.props.value.indexOf('@'));
  }
}
