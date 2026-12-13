import { unwrap } from '@commerce/kernel';
import { Money, roundHalfUpDiv } from './money';
import { addTax, rateToBasisPoints, splitTaxIncluded } from './igv';

const pen = (cents: number) => Money.cents(cents);
const centsOf = (list: Money[]) => list.map((m) => m.cents);

describe('Money', () => {
  it('solo acepta céntimos enteros seguros', () => {
    expect(Money.of(4990).ok).toBe(true);
    const fraction = Money.of(49.9);
    expect(fraction.ok).toBe(false);
    if (!fraction.ok) expect(fraction.error.code).toBe('money.not_integer_cents');
    expect(() => Money.cents(Number.MAX_SAFE_INTEGER + 1)).toThrow();
  });

  it('convierte texto decimal a céntimos sin pasar por float', () => {
    expect(unwrap(Money.fromDecimalString('49.90')).cents).toBe(4990);
    expect(unwrap(Money.fromDecimalString('0.1')).cents).toBe(10);
    expect(unwrap(Money.fromDecimalString('-1.5')).cents).toBe(-150);
    expect(unwrap(Money.fromDecimalString(' 7 ')).cents).toBe(700);
    expect(Money.fromDecimalString('1.234').ok).toBe(false);
    expect(Money.fromDecimalString('abc').ok).toBe(false);
  });

  it('suma, resta y multiplica en la misma moneda', () => {
    expect(pen(1000).add(pen(250)).cents).toBe(1250);
    expect(pen(1000).subtract(pen(1250)).cents).toBe(-250);
    expect(pen(4990).multiply(3).cents).toBe(14970);
    expect(() => pen(100).multiply(1.5)).toThrow(RangeError);
    expect(() => pen(100).add(Money.cents(100, 'USD'))).toThrow('monedas distintas');
  });

  it('calcula porcentajes en puntos básicos redondeando a la mitad hacia arriba', () => {
    expect(pen(10_000).percentage(1_800).cents).toBe(1_800);
    expect(pen(3).percentage(1_800).cents).toBe(1); // 0.54 → 1
    expect(pen(1).percentage(1_800).cents).toBe(0); // 0.18 → 0
    expect(pen(-3).percentage(1_800).cents).toBe(-1);
    expect(() => pen(1).percentage(0.5)).toThrow(RangeError);
  });

  describe('allocate (método del resto mayor)', () => {
    it('reparte un cupón de S/ 30 en un pedido de S/ 200 (doc 03 §7.1)', () => {
      expect(centsOf(pen(3_000).allocate([10_000, 6_000, 4_000]))).toEqual([1_500, 900, 600]);
    });

    it('reparte el 2x1 entre las unidades del grupo y la suma es exacta (doc 03 §7.2)', () => {
      const parts = pen(4_000).allocate([5_000, 4_000]);
      expect(centsOf(parts)).toEqual([2_222, 1_778]);
      expect(parts[0]!.add(parts[1]!).cents).toBe(4_000);
    });

    it('asigna los céntimos sobrantes a las fracciones mayores y desempata por orden', () => {
      expect(centsOf(pen(1_000).allocate([1, 1, 1]))).toEqual([334, 333, 333]);
      expect(centsOf(pen(-1_000).allocate([1, 1, 1]))).toEqual([-334, -333, -333]);
      expect(centsOf(pen(5).allocate([0, 1]))).toEqual([0, 5]);
    });

    it('rechaza pesos inválidos', () => {
      expect(() => pen(10).allocate([])).toThrow(RangeError);
      expect(() => pen(10).allocate([1, -1])).toThrow(RangeError);
      expect(() => pen(10).allocate([0, 0])).toThrow(RangeError);
      expect(() => pen(10).allocate([Number.NaN])).toThrow(RangeError);
    });
  });

  it('compara, detecta cero y negativos', () => {
    expect(pen(1).compare(pen(2))).toBe(-1);
    expect(pen(2).compare(pen(2))).toBe(0);
    expect(pen(3).compare(pen(2))).toBe(1);
    expect(Money.zero().isZero()).toBe(true);
    expect(pen(-1).isNegative()).toBe(true);
    expect(pen(1).equals(pen(1))).toBe(true);
    expect(pen(1).equals(Money.cents(1, 'USD'))).toBe(false);
  });

  it('formatea en estilo peruano y serializa a JSON', () => {
    expect(pen(124_990).format()).toBe('S/ 1,249.90');
    expect(pen(5).format()).toBe('S/ 0.05');
    expect(pen(-150).format()).toBe('-S/ 1.50');
    expect(Money.cents(100_000_000, 'USD').format()).toBe('US$ 1,000,000.00');
    expect(pen(-150).toDecimalString()).toBe('-1.50');
    expect(JSON.stringify(pen(4990))).toBe('{"cents":4990,"currency":"PEN"}');
  });

  it('roundHalfUpDiv redondea alejándose de cero', () => {
    expect(roundHalfUpDiv(5, 2)).toBe(3);
    expect(roundHalfUpDiv(-5, 2)).toBe(-3);
    expect(roundHalfUpDiv(4, 3)).toBe(1);
  });
});

describe('IGV', () => {
  it('separa base e IGV de un precio con IGV incluido (doc 10 §1.2)', () => {
    const { base, tax, total } = splitTaxIncluded(pen(11_800), 1_800);
    expect([base.cents, tax.cents, total.cents]).toEqual([10_000, 1_800, 11_800]);
  });

  it('base + IGV siempre suma exactamente el total', () => {
    for (const cents of [1, 99, 4_990, 12_345, 999_999]) {
      const { base, tax } = splitTaxIncluded(pen(cents), 1_800);
      expect(base.add(tax).cents).toBe(cents);
    }
    const { base, tax } = splitTaxIncluded(pen(4_990), 1_800);
    expect([base.cents, tax.cents]).toEqual([4_229, 761]);
  });

  it('agrega IGV a una base', () => {
    const { tax, total } = addTax(pen(10_000), 1_800);
    expect([tax.cents, total.cents]).toEqual([1_800, 11_800]);
  });

  it('convierte la tasa configurada a puntos básicos sin float', () => {
    expect(rateToBasisPoints('0.18')).toBe(1_800);
    expect(rateToBasisPoints('0.1800')).toBe(1_800);
    expect(rateToBasisPoints('1')).toBe(10_000);
    expect(() => rateToBasisPoints('18%')).toThrow(RangeError);
  });

  it('rechaza tasas fuera de rango', () => {
    expect(() => splitTaxIncluded(pen(100), 10_001)).toThrow(RangeError);
    expect(() => addTax(pen(100), -1)).toThrow(RangeError);
    expect(() => addTax(pen(100), 1.5)).toThrow(RangeError);
  });
});
