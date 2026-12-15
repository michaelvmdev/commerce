import { FixedClock, type IdGenerator } from '@commerce/kernel';

import { type UbigeoDirectory, type UbigeoPlace } from '../../../shared/application/geography';
import { AddressBook, type AddressInput, type CustomerAddressProps } from '../domain/address-book';
import { type Customer } from '../domain/customer';
import { type AddressBookRepository, type CustomerRepository } from '../domain/repositories';
import {
  ChangeAddressBookCommand,
  ChangeAddressBookHandler,
  ListAddressesHandler,
  ListAddressesQuery,
} from './addresses';

const NOW = new Date('2026-12-14T15:00:00Z');
const NONE = { shipping: false, billing: false };

const MIRAFLORES: UbigeoPlace = {
  code: '150122',
  department: 'Lima',
  province: 'Lima',
  district: 'Miraflores',
};
const CERCADO_AQP: UbigeoPlace = {
  code: '040101',
  department: 'Arequipa',
  province: 'Arequipa',
  district: 'Arequipa',
};

class FakeBooks implements AddressBookRepository {
  readonly rows = new Map<string, CustomerAddressProps & { customerId: string }>();
  saves = 0;
  async load(customerId: string) {
    return AddressBook.restore(
      customerId,
      [...this.rows.values()].filter((row) => row.customerId === customerId),
    );
  }
  async save(book: AddressBook) {
    this.saves += 1;
    for (const address of book.changes)
      this.rows.set(address.id, { ...address, customerId: book.customerId });
  }
}

class CountingIds implements IdGenerator {
  private n = 0;
  next() {
    this.n += 1;
    return `0193a1b2-c3d4-7e5f-8a6b-${String(this.n).padStart(12, '0')}`;
  }
}

function setup() {
  const active = new Set(['c1', 'c2']);
  const customers = {
    findById: async (id: string) =>
      id === 'gone'
        ? ({ isActive: false } as Customer)
        : active.has(id)
          ? ({ isActive: true } as Customer)
          : null,
  } as unknown as CustomerRepository;
  const places = new Map([MIRAFLORES, CERCADO_AQP].map((place) => [place.code, place]));
  const ubigeos = { find: async (code: string) => places.get(code) ?? null } as UbigeoDirectory;
  const books = new FakeBooks();
  const change = new ChangeAddressBookHandler(
    customers,
    books,
    ubigeos,
    new FixedClock(NOW),
    new CountingIds(),
  );
  const list = new ListAddressesHandler(customers, books, ubigeos);
  return {
    books,
    places,
    run: (customerId: string, operation: ChangeAddressBookCommand['operation']) =>
      change.execute(new ChangeAddressBookCommand(customerId, operation)),
    list: (customerId: string) => list.execute(new ListAddressesQuery(customerId)),
  };
}

const input = (overrides: Partial<AddressInput> = {}): AddressInput => ({
  label: 'Casa',
  recipientName: 'Rosa Quispe',
  phone: '987654321',
  ubigeoCode: '150122',
  addressLine1: 'Av. Larco 123',
  addressLine2: null,
  reference: null,
  latitude: null,
  longitude: null,
  ...overrides,
});

describe('libreta de direcciones', () => {
  it('agrega con los nombres del Ubigeo; la primera queda predeterminada', async () => {
    const app = setup();
    const added = await app.run('c1', { kind: 'add', input: input(), makeDefault: NONE });
    expect(added).toEqual({
      ok: true,
      value: expect.objectContaining({
        id: '0193a1b2-c3d4-7e5f-8a6b-000000000001',
        phone: '+51987654321',
        ubigeo: MIRAFLORES,
        isDefaultShipping: true,
        isDefaultBilling: true,
        createdAt: NOW,
      }),
    });
    expect(added.ok && 'archivedAt' in added.value!).toBe(false);
    await app.run('c1', {
      kind: 'add',
      input: input({ ubigeoCode: '040101' }),
      makeDefault: { shipping: true, billing: false },
    });
    const listed = await app.list('c1');
    expect(
      listed.ok && listed.value.map((a) => [a.ubigeo.district, a.isDefaultShipping, a.isDefaultBilling]),
    ).toEqual([
      ['Arequipa', true, false],
      ['Miraflores', false, true],
    ]);
    expect((await app.list('c2')).ok && (await app.list('c2'))).toEqual({ ok: true, value: [] });
  });

  it('el Ubigeo debe existir en el catálogo', async () => {
    const app = setup();
    const result = await app.run('c1', {
      kind: 'add',
      input: input({ ubigeoCode: '150199' }),
      makeDefault: NONE,
    });
    expect(result.ok ? null : result.error.code).toBe('customers.ubigeo_not_found');
    expect(app.books.saves).toBe(0);
  });

  it('edita, predetermina y archiva', async () => {
    const app = setup();
    await app.run('c1', { kind: 'add', input: input(), makeDefault: NONE });
    const second = await app.run('c1', {
      kind: 'add',
      input: input({ label: 'Oficina' }),
      makeDefault: NONE,
    });
    const id = second.ok ? second.value!.id : '';
    const updated = await app.run('c1', {
      kind: 'update',
      addressId: id,
      input: input({ label: 'Oficina', ubigeoCode: '040101' }),
      makeDefault: NONE,
    });
    expect(updated.ok && updated.value!.ubigeo).toEqual(CERCADO_AQP);
    const defaulted = await app.run('c1', {
      kind: 'set_default',
      addressId: id,
      choice: { shipping: true, billing: true },
    });
    expect(defaulted.ok && defaulted.value).toMatchObject({
      isDefaultShipping: true,
      isDefaultBilling: true,
    });
    expect(await app.run('c1', { kind: 'remove', addressId: id })).toEqual({ ok: true, value: null });
    const listed = await app.list('c1');
    expect(listed.ok && listed.value).toEqual([
      expect.objectContaining({ label: 'Casa', isDefaultShipping: true }),
    ]);
    expect(app.books.rows.get(id)).toMatchObject({ archivedAt: NOW });
    const missing = await app.run('c1', { kind: 'remove', addressId: id });
    expect(missing.ok ? null : missing.error.code).toBe('customers.address_not_found');
  });

  it('no toca libretas ajenas ni de cuentas inactivas', async () => {
    const app = setup();
    const added = await app.run('c1', { kind: 'add', input: input(), makeDefault: NONE });
    const id = added.ok ? added.value!.id : '';
    const foreign = await app.run('c2', {
      kind: 'set_default',
      addressId: id,
      choice: { shipping: true, billing: false },
    });
    expect(foreign.ok ? null : foreign.error.code).toBe('customers.address_not_found');
    for (const customerId of ['gone', 'nobody']) {
      const result = await app.list(customerId);
      expect(result.ok ? null : result.error.code).toBe('customers.not_found');
      const change = await app.run(customerId, { kind: 'add', input: input(), makeDefault: NONE });
      expect(change.ok).toBe(false);
    }
  });

  it('una dirección con un Ubigeo que ya no está activo se muestra sin nombres', async () => {
    const app = setup();
    await app.run('c1', { kind: 'add', input: input(), makeDefault: NONE });
    app.places.delete('150122');
    const listed = await app.list('c1');
    expect(listed.ok && listed.value[0]!.ubigeo).toEqual({
      code: '150122',
      department: '',
      province: '',
      district: '',
    });
    const invalid = await app.run('c1', {
      kind: 'add',
      input: input({ ubigeoCode: '040101', phone: 'x' }),
      makeDefault: NONE,
    });
    expect(invalid.ok ? null : invalid.error.code).toBe('customers.invalid_phone');
  });
});
