import { DomainError, err, ok, type Result } from '@commerce/kernel';

export type Currency = 'PEN' | 'USD';

const SYMBOLS: Record<Currency, string> = { PEN: 'S/', USD: 'US$' };

/**
 * Dinero en CÉNTIMOS enteros (nunca float). Seguro hasta ±9 007 199 254 740 991 céntimos.
 * Los montos negativos se permiten (ajustes, diferencias); las reglas de cada agregado
 * deciden si los aceptan.
 */
export class Money {
  private constructor(
    readonly cents: number,
    readonly currency: Currency,
  ) {}

  static of(cents: number, currency: Currency = 'PEN'): Result<Money, DomainError> {
    if (!Number.isSafeInteger(cents)) {
      return err(
        DomainError.validation('money.not_integer_cents', 'El monto debe ser un entero de céntimos', {
          cents,
        }),
      );
    }
    return ok(new Money(cents, currency));
  }

  /** Para valores que ya se sabe que son válidos (constantes, pruebas). Lanza si no lo son. */
  static cents(cents: number, currency: Currency = 'PEN'): Money {
    const result = Money.of(cents, currency);
    if (!result.ok) throw result.error;
    return result.value;
  }

  static zero(currency: Currency = 'PEN'): Money {
    return new Money(0, currency);
  }

  /** Convierte un texto decimal ("49.90") a céntimos sin pasar por float. */
  static fromDecimalString(amount: string, currency: Currency = 'PEN'): Result<Money, DomainError> {
    const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
    if (!match) {
      return err(
        DomainError.validation('money.invalid_decimal', 'Monto decimal inválido (máx. 2 decimales)', {
          amount,
        }),
      );
    }
    const [, sign, units, decimals = ''] = match;
    const cents = Number(units) * 100 + Number(decimals.padEnd(2, '0'));
    return Money.of(sign ? -cents : cents, currency);
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.cents(this.cents + other.cents, this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.cents(this.cents - other.cents, this.currency);
  }

  multiply(quantity: number): Money {
    if (!Number.isInteger(quantity)) throw new RangeError('La cantidad debe ser entera');
    return Money.cents(this.cents * quantity, this.currency);
  }

  /** Porcentaje en puntos básicos (1 800 = 18 %), redondeo a la mitad hacia arriba. */
  percentage(basisPoints: number): Money {
    if (!Number.isInteger(basisPoints)) throw new RangeError('Los puntos básicos deben ser enteros');
    return Money.cents(roundHalfUpDiv(this.cents * basisPoints, 10_000), this.currency);
  }

  /**
   * Reparte el monto en partes proporcionales a `weights` con el MÉTODO DEL RESTO MAYOR:
   * la suma de las partes es exactamente el total (doc 03 §7.3, prorrateo de descuentos).
   */
  allocate(weights: readonly number[]): Money[] {
    if (weights.length === 0) throw new RangeError('Se requiere al menos un peso');
    if (weights.some((w) => !Number.isFinite(w) || w < 0)) throw new RangeError('Los pesos deben ser ≥ 0');
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    if (totalWeight === 0) throw new RangeError('La suma de pesos debe ser > 0');

    const sign = this.cents < 0 ? -1 : 1;
    const amount = Math.abs(this.cents);
    const exact = weights.map((w) => (amount * w) / totalWeight);
    const parts = exact.map((value) => Math.floor(value));
    let remainder = amount - parts.reduce((sum, p) => sum + p, 0);

    const byFraction = exact
      .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
      .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (const { index } of byFraction) {
      if (remainder === 0) break;
      parts[index]! += 1;
      remainder -= 1;
    }
    return parts.map((p) => Money.cents(sign * p, this.currency));
  }

  isZero(): boolean {
    return this.cents === 0;
  }

  isNegative(): boolean {
    return this.cents < 0;
  }

  compare(other: Money): -1 | 0 | 1 {
    this.assertSameCurrency(other);
    return this.cents === other.cents ? 0 : this.cents < other.cents ? -1 : 1;
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.cents === other.cents;
  }

  /** "49.90" (sin símbolo) — para APIs y comprobantes. */
  toDecimalString(): string {
    const abs = Math.abs(this.cents);
    const units = Math.floor(abs / 100);
    const decimals = String(abs % 100).padStart(2, '0');
    return `${this.cents < 0 ? '-' : ''}${units}.${decimals}`;
  }

  /** "S/ 1,249.90" — formato peruano para mostrar. */
  format(): string {
    const [units = '0', decimals = '00'] = this.toDecimalString().replace('-', '').split('.');
    const grouped = units.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${this.cents < 0 ? '-' : ''}${SYMBOLS[this.currency]} ${grouped}.${decimals}`;
  }

  toJSON(): { cents: number; currency: Currency } {
    return { cents: this.cents, currency: this.currency };
  }

  private assertSameCurrency(other: Money): void {
    if (other.currency !== this.currency) {
      throw new RangeError(`No se pueden operar monedas distintas (${this.currency} vs ${other.currency})`);
    }
  }
}

/** División entera con redondeo a la mitad hacia arriba (alejándose de cero). */
export function roundHalfUpDiv(numerator: number, denominator: number): number {
  const quotient = Math.abs(numerator) / Math.abs(denominator);
  const rounded = Math.floor(quotient + 0.5);
  return Math.sign(numerator) * Math.sign(denominator) * rounded;
}
