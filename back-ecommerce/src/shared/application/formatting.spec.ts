import { formatLimaDate, formatLimaDateTime, formatSoles } from './formatting';

describe('formatos es-PE', () => {
  it('soles con miles y céntimos', () => {
    expect(formatSoles(124_990)).toBe('S/ 1,249.90');
    expect(formatSoles(5)).toBe('S/ 0.05');
    expect(formatSoles(-1_000)).toBe('-S/ 10.00');
  });

  it('fechas en Lima', () => {
    expect(formatLimaDate('2027-01-07')).toBe('07/01/2027');
    expect(formatLimaDate(new Date('2027-01-08T03:00:00Z'))).toBe('07/01/2027');
    expect(formatLimaDateTime(new Date('2027-01-07T20:04:00Z'))).toBe('07/01/2027 15:04 (hora de Lima)');
  });
});
