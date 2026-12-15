import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import {
  UBIGEO_DIRECTORY,
  type UbigeoDirectory,
  type UbigeoPlace,
} from '../../../shared/application/geography';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  type AddressBook,
  type AddressInput,
  type CustomerAddressProps,
  type DefaultChoice,
} from '../domain/address-book';
import {
  ADDRESS_BOOK_REPOSITORY,
  type AddressBookRepository,
  CUSTOMER_REPOSITORY,
  type CustomerRepository,
} from '../domain/repositories';

/** Dirección con los nombres de su Ubigeo (para mostrar y para los selectores encadenados). */
export interface AddressView extends Omit<CustomerAddressProps, 'ubigeoCode' | 'archivedAt'> {
  readonly ubigeo: UbigeoPlace;
}

const unknownUbigeo = () =>
  DomainError.validation(
    'customers.ubigeo_not_found',
    'El distrito elegido no existe en el catálogo de Ubigeos',
  );

/** Carga la libreta de un cliente activo. */
async function bookOf(
  customers: CustomerRepository,
  books: AddressBookRepository,
  customerId: string,
): Promise<Result<AddressBook, DomainError>> {
  const customer = await customers.findById(customerId);
  if (customer === null || !customer.isActive) {
    return err(DomainError.notFound('customers.not_found', 'La cuenta no existe'));
  }
  return ok(await books.load(customerId));
}

async function toViews(
  addresses: readonly CustomerAddressProps[],
  ubigeos: UbigeoDirectory,
): Promise<AddressView[]> {
  const places = new Map<string, UbigeoPlace>();
  for (const code of new Set(addresses.map((a) => a.ubigeoCode))) {
    const place = await ubigeos.find(code);
    // Un Ubigeo desactivado después de guardar la dirección se muestra igual, sin nombres.
    places.set(code, place ?? { code, department: '', province: '', district: '' });
  }
  return addresses.map(({ ubigeoCode, archivedAt: _archived, ...address }) => ({
    ...address,
    ubigeo: places.get(ubigeoCode)!,
  }));
}

// ─── Consultar ────────────────────────────────────────────────────────────────

export class ListAddressesQuery {
  constructor(readonly customerId: string) {}
}

@QueryHandler(ListAddressesQuery)
export class ListAddressesHandler implements IQueryHandler<
  ListAddressesQuery,
  Result<AddressView[], DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(ADDRESS_BOOK_REPOSITORY) private readonly books: AddressBookRepository,
    @Inject(UBIGEO_DIRECTORY) private readonly ubigeos: UbigeoDirectory,
  ) {}

  async execute({ customerId }: ListAddressesQuery): Promise<Result<AddressView[], DomainError>> {
    const book = await bookOf(this.customers, this.books, customerId);
    if (!book.ok) return book;
    return ok(await toViews(book.value.addresses, this.ubigeos));
  }
}

// ─── Agregar, editar, predeterminar y archivar ───────────────────────────────

export type AddressOperation =
  | { readonly kind: 'add'; readonly input: AddressInput; readonly makeDefault: DefaultChoice }
  | {
      readonly kind: 'update';
      readonly addressId: string;
      readonly input: AddressInput;
      readonly makeDefault: DefaultChoice;
    }
  | { readonly kind: 'set_default'; readonly addressId: string; readonly choice: DefaultChoice }
  | { readonly kind: 'remove'; readonly addressId: string };

export class ChangeAddressBookCommand {
  constructor(
    readonly customerId: string,
    readonly operation: AddressOperation,
  ) {}
}

/** Devuelve la dirección afectada (null al archivar). */
@CommandHandler(ChangeAddressBookCommand)
export class ChangeAddressBookHandler implements ICommandHandler<
  ChangeAddressBookCommand,
  Result<AddressView | null, DomainError>
> {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(ADDRESS_BOOK_REPOSITORY) private readonly books: AddressBookRepository,
    @Inject(UBIGEO_DIRECTORY) private readonly ubigeos: UbigeoDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({
    customerId,
    operation,
  }: ChangeAddressBookCommand): Promise<Result<AddressView | null, DomainError>> {
    const loaded = await bookOf(this.customers, this.books, customerId);
    if (!loaded.ok) return loaded;
    const book = loaded.value;
    const now = this.clock.now();
    if (
      (operation.kind === 'add' || operation.kind === 'update') &&
      (await this.ubigeos.find(operation.input.ubigeoCode.trim())) === null
    ) {
      return err(unknownUbigeo());
    }
    const result = this.apply(book, operation, now);
    if (!result.ok) return result;
    await this.books.save(book);
    if (result.value === null) return ok(null);
    const [view] = await toViews([result.value], this.ubigeos);
    return ok(view!);
  }

  private apply(
    book: AddressBook,
    operation: AddressOperation,
    now: Date,
  ): Result<CustomerAddressProps | null, DomainError> {
    switch (operation.kind) {
      case 'add':
        return book.add(this.ids.next(), operation.input, operation.makeDefault, now);
      case 'update':
        return book.update(operation.addressId, operation.input, operation.makeDefault);
      case 'set_default':
        return book.setDefault(operation.addressId, operation.choice);
      case 'remove': {
        const removed = book.remove(operation.addressId, now);
        return removed.ok ? ok(null) : removed;
      }
    }
  }
}
