import { DomainError, err, ok, ValueObject, type Result } from '@commerce/kernel';

const SKU_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,59}$/;

/**
 * Código interno de la variante (doc 01 §1): único en la empresa e **inmutable**.
 * Se normaliza a mayúsculas; solo letras, dígitos, punto, guion y guion bajo.
 */
export class Sku extends ValueObject<{ value: string }> {
  static of(raw: string): Result<Sku, DomainError> {
    const value = raw.trim().toUpperCase();
    if (!SKU_PATTERN.test(value)) {
      return err(
        DomainError.validation(
          'products.invalid_sku',
          'El SKU debe tener de 1 a 60 caracteres: letras, dígitos, punto, guion o guion bajo',
          { sku: raw },
        ),
      );
    }
    return ok(new Sku({ value }));
  }

  get value(): string {
    return this.props.value;
  }
}

/**
 * Código de barras GTIN (EAN-8, UPC-A, EAN-13, GTIN-14) con dígito verificador válido.
 * Evita etiquetas que el lector del almacén no reconocerá.
 */
export class Barcode extends ValueObject<{ value: string }> {
  static of(raw: string): Result<Barcode, DomainError> {
    const value = raw.trim();
    if (!/^(\d{8}|\d{12,14})$/.test(value) || !hasValidGtinCheckDigit(value)) {
      return err(
        DomainError.validation(
          'products.invalid_barcode',
          'El código de barras debe ser un GTIN (8, 12, 13 o 14 dígitos) con dígito verificador válido',
          { barcode: raw },
        ),
      );
    }
    return ok(new Barcode({ value }));
  }

  get value(): string {
    return this.props.value;
  }
}

/** GS1: pesos 3 y 1 alternados desde la derecha (sin contar el dígito verificador). */
function hasValidGtinCheckDigit(digits: string): boolean {
  const body = digits.slice(0, -1);
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const fromRight = body.length - 1 - i;
    sum += Number(body[i]) * (fromRight % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === Number(digits.at(-1));
}
