import { DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Ubigeo INEI de 6 dígitos: DD (departamento 01–25) + PP (provincia) + DD (distrito).
 * Solo valida el formato: que el código EXISTA se verifica contra la tabla `ubigeos`.
 */
export class Ubigeo {
  private constructor(readonly code: string) {}

  static create(raw: string): Result<Ubigeo, DomainError> {
    const code = raw.trim();
    if (!/^\d{6}$/.test(code)) {
      return err(
        DomainError.validation('ubigeo.invalid_format', 'El ubigeo debe tener 6 dígitos', { value: raw }),
      );
    }
    const department = Number(code.slice(0, 2));
    if (department < 1 || department > 25 || code.slice(2, 4) === '00' || code.slice(4, 6) === '00') {
      return err(DomainError.validation('ubigeo.out_of_range', 'Ubigeo fuera de rango', { value: raw }));
    }
    return ok(new Ubigeo(code));
  }

  get departmentCode(): string {
    return this.code.slice(0, 2);
  }

  get provinceCode(): string {
    return this.code.slice(0, 4);
  }

  /** ¿Pertenece a la zona definida por un prefijo de 2, 4 o 6 dígitos? (zonas de envío) */
  matchesPrefix(prefix: string): boolean {
    return [2, 4, 6].includes(prefix.length) && this.code.startsWith(prefix);
  }

  toString(): string {
    return this.code;
  }
}
