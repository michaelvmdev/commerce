import { unwrap } from '@commerce/kernel';
import { addBusinessDays, isBusinessDay, limaDate } from './business-days';
import { Dni, IdentityDocument, Ruc } from './identity-documents';
import { Ubigeo } from './ubigeo';

const codeOf = (result: { ok: boolean; error?: { code: string } }) => (result.ok ? 'ok' : result.error?.code);

describe('Dni', () => {
  it('acepta 8 dígitos y rechaza el resto', () => {
    expect(unwrap(Dni.create(' 12345678 ')).toString()).toBe('12345678');
    expect(codeOf(Dni.create('1234567'))).toBe('dni.invalid_format');
    expect(codeOf(Dni.create('1234567A'))).toBe('dni.invalid_format');
  });
});

describe('Ruc', () => {
  it('acepta RUC reales con dígito verificador correcto', () => {
    expect(unwrap(Ruc.create('20131312955')).isCompany()).toBe(true); // SUNAT
    expect(unwrap(Ruc.create('20100070970')).toString()).toBe('20100070970'); // dígito 10 → 0
  });

  it('cuando el cálculo da 11 el dígito verificador es 1', () => {
    expect(Ruc.checkDigit('2000000006')).toBe(1);
    expect(Ruc.create('20000000061').ok).toBe(true);
  });

  it('acepta RUC de persona natural (10) que no es empresa', () => {
    const base = '1046708317';
    const ruc = unwrap(Ruc.create(`${base}${Ruc.checkDigit(base)}`));
    expect(ruc.isCompany()).toBe(false);
  });

  it('rechaza formato, prefijo y dígito verificador inválidos', () => {
    expect(codeOf(Ruc.create('2013131295'))).toBe('ruc.invalid_format');
    expect(codeOf(Ruc.create('30131312955'))).toBe('ruc.invalid_prefix');
    expect(codeOf(Ruc.create('20131312956'))).toBe('ruc.invalid_check_digit');
  });
});

describe('IdentityDocument', () => {
  it('valida según el tipo y normaliza a mayúsculas', () => {
    expect(unwrap(IdentityDocument.create('dni', '12345678')).number).toBe('12345678');
    expect(unwrap(IdentityDocument.create('ce', 'ab1234567')).number).toBe('AB1234567');
    expect(unwrap(IdentityDocument.create('passport', 'x123456')).number).toBe('X123456');
    expect(unwrap(IdentityDocument.create('ruc', '20131312955')).type).toBe('ruc');
  });

  it('propaga el error del tipo correspondiente', () => {
    expect(codeOf(IdentityDocument.create('dni', '123'))).toBe('dni.invalid_format');
    expect(codeOf(IdentityDocument.create('ruc', '123'))).toBe('ruc.invalid_format');
    expect(codeOf(IdentityDocument.create('ce', '12'))).toBe('ce.invalid_format');
    expect(codeOf(IdentityDocument.create('passport', '1'))).toBe('passport.invalid_format');
  });

  it('solo el RUC permite factura', () => {
    expect(unwrap(IdentityDocument.create('ruc', '20131312955')).allowsFactura()).toBe(true);
    expect(unwrap(IdentityDocument.create('dni', '12345678')).allowsFactura()).toBe(false);
  });
});

describe('Ubigeo', () => {
  it('descompone departamento y provincia', () => {
    const miraflores = unwrap(Ubigeo.create('150122'));
    expect(miraflores.departmentCode).toBe('15');
    expect(miraflores.provinceCode).toBe('1501');
    expect(miraflores.toString()).toBe('150122');
  });

  it('rechaza formato y rangos imposibles', () => {
    expect(codeOf(Ubigeo.create('15012'))).toBe('ubigeo.invalid_format');
    expect(codeOf(Ubigeo.create('260101'))).toBe('ubigeo.out_of_range');
    expect(codeOf(Ubigeo.create('000101'))).toBe('ubigeo.out_of_range');
    expect(codeOf(Ubigeo.create('150001'))).toBe('ubigeo.out_of_range');
    expect(codeOf(Ubigeo.create('150100'))).toBe('ubigeo.out_of_range');
  });

  it('coincide con prefijos de zona de 2, 4 o 6 dígitos', () => {
    const ubigeo = unwrap(Ubigeo.create('150122'));
    expect(ubigeo.matchesPrefix('15')).toBe(true);
    expect(ubigeo.matchesPrefix('1501')).toBe(true);
    expect(ubigeo.matchesPrefix('150122')).toBe(true);
    expect(ubigeo.matchesPrefix('07')).toBe(false);
    expect(ubigeo.matchesPrefix('150')).toBe(false);
  });
});

describe('Días hábiles', () => {
  const holidays = new Set(['2026-12-08', '2026-12-09', '2026-12-25']);

  it('el plazo de 15 días hábiles de un reclamo del 1 de diciembre de 2026 vence el 24', () => {
    expect(addBusinessDays('2026-12-01', 15, holidays)).toBe('2026-12-24');
  });

  it('salta fines de semana y feriados', () => {
    expect(isBusinessDay('2026-12-05', holidays)).toBe(false); // sábado
    expect(isBusinessDay('2026-12-06', holidays)).toBe(false); // domingo
    expect(isBusinessDay('2026-12-08', holidays)).toBe(false); // feriado
    expect(isBusinessDay('2026-12-07', holidays)).toBe(true);
    expect(addBusinessDays('2026-12-04', 1, holidays)).toBe('2026-12-07');
    expect(addBusinessDays('2026-12-04', 0, holidays)).toBe('2026-12-04');
  });

  it('rechaza fechas y cantidades inválidas', () => {
    expect(() => addBusinessDays('2026-02-30', 1, holidays)).toThrow(RangeError);
    expect(() => addBusinessDays('01/12/2026', 1, holidays)).toThrow(RangeError);
    expect(() => addBusinessDays('2026-12-01', -1, holidays)).toThrow(RangeError);
    expect(() => addBusinessDays('2026-12-01', 1.5, holidays)).toThrow(RangeError);
  });

  it('obtiene la fecha calendario de Lima (UTC−5)', () => {
    expect(limaDate(new Date('2026-12-02T03:00:00Z'))).toBe('2026-12-01');
    expect(limaDate(new Date('2026-12-02T05:00:00Z'))).toBe('2026-12-02');
  });
});
