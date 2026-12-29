import { describe, expect, it } from 'vitest';
import { limaToday, trimDecimal } from './format';

describe('limaToday', () => {
  it('uses the Lima calendar day, five hours behind UTC', () => {
    expect(limaToday(new Date('2026-12-29T03:00:00Z'))).toBe('2026-12-28');
    expect(limaToday(new Date('2026-12-29T05:00:00Z'))).toBe('2026-12-29');
  });
});

describe('trimDecimal', () => {
  it('drops trailing zeros but keeps the minimum decimals', () => {
    expect(trimDecimal('15.500000')).toBe('15.50');
    expect(trimDecimal('3.751200', 3)).toBe('3.7512');
    expect(trimDecimal('9.000', 0)).toBe('9');
    expect(trimDecimal('12', 2)).toBe('12.00');
    expect(trimDecimal('-0.10')).toBe('-0.10');
  });

  it('leaves other values alone', () => {
    expect(trimDecimal(null)).toBe('—');
    expect(trimDecimal('')).toBe('—');
    expect(trimDecimal('1e5')).toBe('1e5');
  });
});
