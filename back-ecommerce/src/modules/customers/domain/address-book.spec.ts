import { AddressBook, type AddressInput, validateAddress } from './address-book';

const at = (day: number) => new Date(`2026-12-${String(day).padStart(2, '0')}T15:00:00Z`);
const NONE = { shipping: false, billing: false };

const input = (overrides: Partial<AddressInput> = {}): AddressInput => ({
  label: ' Casa ',
  recipientName: ' Rosa Quispe ',
  phone: '987 654 321',
  ubigeoCode: '150122',
  addressLine1: ' Av. Larco 123 ',
  addressLine2: '  ',
  reference: 'Frente al parque',
  latitude: null,
  longitude: null,
  ...overrides,
});

function bookWith(count: number): AddressBook {
  const book = AddressBook.restore('c1', []);
  for (let i = 1; i <= count; i++) book.add(`a${i}`, input(), NONE, at(i));
  return book;
}

describe('validateAddress', () => {
  it('recorta los textos, vacía lo opcional en blanco y pasa el teléfono a E.164', () => {
    expect(validateAddress(input())).toEqual({
      ok: true,
      value: {
        label: 'Casa',
        recipientName: 'Rosa Quispe',
        phone: '+51987654321',
        ubigeoCode: '150122',
        addressLine1: 'Av. Larco 123',
        addressLine2: null,
        reference: 'Frente al parque',
        latitude: null,
        longitude: null,
      },
    });
  });

  it.each<[Partial<AddressInput>, string]>([
    [{ label: 'x'.repeat(61) }, 'customers.invalid_address_label'],
    [{ recipientName: '  ' }, 'customers.invalid_recipient'],
    [{ phone: '123' }, 'customers.invalid_phone'],
    [{ ubigeoCode: '15012' }, 'customers.invalid_ubigeo'],
    [{ ubigeoCode: '260101' }, 'customers.invalid_ubigeo'],
    [{ addressLine1: '' }, 'customers.invalid_address_line'],
    [{ addressLine2: 'x'.repeat(201) }, 'customers.invalid_address_line'],
    [{ reference: 'x'.repeat(251) }, 'customers.invalid_reference'],
    [{ latitude: -12.1 }, 'customers.invalid_coordinates'],
    [{ latitude: 95, longitude: -77 }, 'customers.invalid_coordinates'],
    [{ latitude: -12.1, longitude: Number.NaN }, 'customers.invalid_coordinates'],
    [{ latitude: -12.1, longitude: 190 }, 'customers.invalid_coordinates'],
  ])('rechaza %o', (overrides: Partial<AddressInput>, code: string) => {
    const result = validateAddress(input(overrides));
    expect(result.ok ? null : result.error.code).toBe(code);
  });

  it('acepta coordenadas válidas', () => {
    const result = validateAddress(input({ latitude: -12.121, longitude: -77.029 }));
    expect(result.ok && result.value).toMatchObject({ latitude: -12.121, longitude: -77.029 });
  });
});

describe('AddressBook', () => {
  it('la primera dirección es la predeterminada de envío y de facturación', () => {
    const book = AddressBook.restore('c1', []);
    const added = book.add('a1', input(), NONE, at(1));
    expect(added.ok && added.value).toMatchObject({
      id: 'a1',
      isDefaultShipping: true,
      isDefaultBilling: true,
      createdAt: at(1),
    });
    book.add('a2', input({ label: 'Oficina' }), NONE, at(2));
    expect(book.addresses.map((a) => [a.id, a.isDefaultShipping, a.isDefaultBilling])).toEqual([
      ['a1', true, true],
      ['a2', false, false],
    ]);
    expect(book.changes.map((a) => a.id)).toEqual(['a1', 'a2']);
  });

  it('una sola predeterminada de cada tipo', () => {
    const book = bookWith(3);
    book.add('a4', input(), { shipping: true, billing: false }, at(4));
    expect(book.find('a4')).toMatchObject({ isDefaultShipping: true, isDefaultBilling: false });
    expect(book.find('a1')).toMatchObject({ isDefaultShipping: false, isDefaultBilling: true });
    book.setDefault('a2', { shipping: false, billing: true });
    expect(book.addresses.filter((a) => a.isDefaultBilling).map((a) => a.id)).toEqual(['a2']);
    expect(book.addresses[0]!.id).toBe('a4');
    expect(book.setDefault('zz', { shipping: true, billing: true }).ok).toBe(false);
  });

  it('edita validando y puede cambiar la predeterminada', () => {
    const book = bookWith(2);
    const updated = book.update('a2', input({ addressLine1: 'Jr. Unión 456' }), {
      shipping: true,
      billing: false,
    });
    expect(updated.ok && updated.value).toMatchObject({
      addressLine1: 'Jr. Unión 456',
      isDefaultShipping: true,
    });
    expect(book.find('a1')!.isDefaultShipping).toBe(false);
    expect(book.update('a2', input({ phone: 'x' }), NONE).ok).toBe(false);
    const missing = book.update('zz', input(), NONE);
    expect(missing.ok ? null : missing.error.code).toBe('customers.address_not_found');
  });

  it('hasta 20 direcciones', () => {
    const book = bookWith(20);
    const result = book.add('a21', input(), NONE, at(21));
    expect(result.ok ? null : result.error).toMatchObject({
      code: 'customers.address_limit',
      details: { limit: 20 },
    });
    expect(bookWith(1).add('b', input({ recipientName: '' }), NONE, at(2)).ok).toBe(false);
  });

  it('archivar la predeterminada pasa la marca a la más reciente de las que quedan', () => {
    const book = bookWith(3);
    expect(book.remove('a1', at(10)).ok).toBe(true);
    expect(book.find('a1')).toBeNull();
    expect(book.addresses.map((a) => [a.id, a.isDefaultShipping, a.isDefaultBilling])).toEqual([
      ['a3', true, true],
      ['a2', false, false],
    ]);
    expect(book.changes.find((a) => a.id === 'a1')).toMatchObject({
      archivedAt: at(10),
      isDefaultShipping: false,
      isDefaultBilling: false,
    });
    expect(book.remove('a2', at(11)).ok).toBe(true);
    expect(book.addresses[0]).toMatchObject({ id: 'a3', isDefaultShipping: true });
    expect(book.remove('a3', at(12)).ok).toBe(true);
    expect(book.addresses).toEqual([]);
    const missing = book.remove('a3', at(13));
    expect(missing.ok ? null : missing.error.code).toBe('customers.address_not_found');
  });

  it('restaura solo las direcciones activas', () => {
    const book = AddressBook.restore('c1', [
      {
        ...input(),
        id: 'old',
        isDefaultShipping: false,
        isDefaultBilling: false,
        createdAt: at(1),
        archivedAt: at(2),
      },
      {
        ...input(),
        id: 'live',
        isDefaultShipping: true,
        isDefaultBilling: true,
        createdAt: at(3),
        archivedAt: null,
      },
    ]);
    expect(book.addresses.map((a) => a.id)).toEqual(['live']);
    expect(book.changes).toEqual([]);
  });
});
