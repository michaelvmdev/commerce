import { DomainError, err, ok, type Result } from '@commerce/kernel';

const RUC_WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2] as const;
/** Prefijos válidos de RUC: 10 persona natural, 15/16/17 otros, 20 persona jurídica. */
const RUC_PREFIXES = new Set(['10', '15', '16', '17', '20']);

/** DNI: 8 dígitos. */
export class Dni {
  private constructor(readonly value: string) {}

  static create(raw: string): Result<Dni, DomainError> {
    const value = raw.trim();
    if (!/^\d{8}$/.test(value)) {
      return err(DomainError.validation('dni.invalid_format', 'El DNI debe tener 8 dígitos', { value: raw }));
    }
    return ok(new Dni(value));
  }

  toString(): string {
    return this.value;
  }
}

/** RUC: 11 dígitos, prefijo válido y dígito verificador (módulo 11 de SUNAT). */
export class Ruc {
  private constructor(readonly value: string) {}

  static create(raw: string): Result<Ruc, DomainError> {
    const value = raw.trim();
    if (!/^\d{11}$/.test(value)) {
      return err(
        DomainError.validation('ruc.invalid_format', 'El RUC debe tener 11 dígitos', { value: raw }),
      );
    }
    if (!RUC_PREFIXES.has(value.slice(0, 2))) {
      return err(
        DomainError.validation('ruc.invalid_prefix', 'El RUC debe empezar con 10, 15, 16, 17 o 20', {
          value,
        }),
      );
    }
    if (Ruc.checkDigit(value.slice(0, 10)) !== Number(value[10])) {
      return err(
        DomainError.validation('ruc.invalid_check_digit', 'El dígito verificador del RUC no es válido', {
          value,
        }),
      );
    }
    return ok(new Ruc(value));
  }

  /** Dígito verificador de los 10 primeros dígitos. */
  static checkDigit(firstTen: string): number {
    const sum = RUC_WEIGHTS.reduce((acc, weight, i) => acc + weight * Number(firstTen[i]), 0);
    const digit = 11 - (sum % 11);
    return digit === 10 ? 0 : digit === 11 ? 1 : digit;
  }

  /** RUC de persona jurídica (empresa). */
  isCompany(): boolean {
    return this.value.startsWith('20');
  }

  toString(): string {
    return this.value;
  }
}

export type IdentityDocumentType = 'dni' | 'ce' | 'ruc' | 'passport';

/** Documento de identidad del cliente (boleta: DNI/CE/pasaporte; factura: RUC). */
export class IdentityDocument {
  private constructor(
    readonly type: IdentityDocumentType,
    readonly number: string,
  ) {}

  static create(type: IdentityDocumentType, raw: string): Result<IdentityDocument, DomainError> {
    const value = raw.trim().toUpperCase();
    switch (type) {
      case 'dni': {
        const dni = Dni.create(value);
        return dni.ok ? ok(new IdentityDocument('dni', dni.value.value)) : dni;
      }
      case 'ruc': {
        const ruc = Ruc.create(value);
        return ruc.ok ? ok(new IdentityDocument('ruc', ruc.value.value)) : ruc;
      }
      case 'ce':
        return /^[A-Z0-9]{9,12}$/.test(value)
          ? ok(new IdentityDocument('ce', value))
          : err(
              DomainError.validation(
                'ce.invalid_format',
                'El carné de extranjería debe tener de 9 a 12 caracteres alfanuméricos',
                { value: raw },
              ),
            );
      case 'passport':
        return /^[A-Z0-9]{6,12}$/.test(value)
          ? ok(new IdentityDocument('passport', value))
          : err(
              DomainError.validation(
                'passport.invalid_format',
                'El pasaporte debe tener de 6 a 12 caracteres alfanuméricos',
                { value: raw },
              ),
            );
    }
  }

  /** Solo el RUC permite emitir factura. */
  allowsFactura(): boolean {
    return this.type === 'ruc';
  }
}
