import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';
import { Ubigeo } from '@commerce/peru';

import { PhoneNumber } from './contact';

/**
 * Libreta de direcciones del cliente (doc 04 §2.2, doc 08). Agregado por cliente para mantener
 * a lo más **una dirección predeterminada de envío y una de facturación**. Las direcciones no se
 * borran: se archivan (el pedido guarda su propia copia).
 */

export const ADDRESS_LIMITS = {
  addresses: 20,
  label: 60,
  recipientName: 160,
  addressLine: 200,
  reference: 250,
} as const;

/** Lo que el cliente escribe; el Ubigeo debe existir en el catálogo (lo verifica la aplicación). */
export interface AddressInput {
  readonly label: string | null;
  readonly recipientName: string;
  readonly phone: string;
  readonly ubigeoCode: string;
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  /** «Frente al parque», «puerta verde»: muy usada en Perú para que el courier encuentre el lugar. */
  readonly reference: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
}

export interface CustomerAddressProps extends AddressInput {
  readonly id: string;
  /** Teléfono en E.164. */
  readonly phone: string;
  readonly isDefaultShipping: boolean;
  readonly isDefaultBilling: boolean;
  readonly createdAt: Date;
  readonly archivedAt: Date | null;
}

export interface DefaultChoice {
  readonly shipping: boolean;
  readonly billing: boolean;
}

const invalid = (code: string, message: string) => err(DomainError.validation(code, message));
const notFound = () => err(DomainError.notFound('customers.address_not_found', 'La dirección no existe'));

/** Texto obligatorio recortado, o el error. */
function required(value: string, max: number, code: string, message: string): Result<string, DomainError> {
  const trimmed = value.trim();
  return trimmed.length === 0 || trimmed.length > max ? invalid(code, message) : ok(trimmed);
}

function optional(value: string | null, max: number, code: string, message: string) {
  if (value === null) return ok(null);
  const trimmed = value.trim();
  if (trimmed.length === 0) return ok(null);
  return trimmed.length > max ? invalid(code, message) : ok(trimmed);
}

/** Valida y normaliza (textos recortados, teléfono en E.164). */
export function validateAddress(input: AddressInput): Result<AddressInput, DomainError> {
  const label = optional(
    input.label,
    ADDRESS_LIMITS.label,
    'customers.invalid_address_label',
    'Etiqueta de hasta 60 caracteres',
  );
  if (!label.ok) return label;
  const recipient = required(
    input.recipientName,
    ADDRESS_LIMITS.recipientName,
    'customers.invalid_recipient',
    'Indica quién recibe (hasta 160 caracteres)',
  );
  if (!recipient.ok) return recipient;
  const phone = PhoneNumber.create(input.phone);
  if (!phone.ok) return phone;
  const ubigeo = Ubigeo.create(input.ubigeoCode);
  if (!ubigeo.ok)
    return invalid('customers.invalid_ubigeo', 'Elige el departamento, la provincia y el distrito');
  const line1 = required(
    input.addressLine1,
    ADDRESS_LIMITS.addressLine,
    'customers.invalid_address_line',
    'Escribe la dirección (Av./Jr./Calle y número, hasta 200 caracteres)',
  );
  if (!line1.ok) return line1;
  const line2 = optional(
    input.addressLine2,
    ADDRESS_LIMITS.addressLine,
    'customers.invalid_address_line',
    'Interior o departamento de hasta 200 caracteres',
  );
  if (!line2.ok) return line2;
  const reference = optional(
    input.reference,
    ADDRESS_LIMITS.reference,
    'customers.invalid_reference',
    'Referencia de hasta 250 caracteres',
  );
  if (!reference.ok) return reference;
  const { latitude, longitude } = input;
  if (
    (latitude === null) !== (longitude === null) ||
    (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) ||
    (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180))
  ) {
    return invalid('customers.invalid_coordinates', 'Coordenadas inválidas (latitud y longitud juntas)');
  }
  return ok({
    label: label.value,
    recipientName: recipient.value,
    phone: phone.value.value,
    ubigeoCode: ubigeo.value.code,
    addressLine1: line1.value,
    addressLine2: line2.value,
    reference: reference.value,
    latitude,
    longitude,
  });
}

export class AddressBook extends AggregateRoot {
  private readonly changed = new Set<string>();
  /** Archivadas en esta operación (ya no forman parte de la libreta). */
  private readonly archived: CustomerAddressProps[] = [];

  private constructor(
    readonly customerId: string,
    private readonly entries: CustomerAddressProps[],
  ) {
    super(customerId);
  }

  /** Reconstruye con las direcciones **activas** (sin archivar). */
  static restore(customerId: string, addresses: readonly CustomerAddressProps[]): AddressBook {
    return new AddressBook(
      customerId,
      addresses.filter((address) => address.archivedAt === null).map((address) => ({ ...address })),
    );
  }

  /** Más reciente primero; la predeterminada de envío encabeza la lista. */
  get addresses(): readonly CustomerAddressProps[] {
    return [...this.entries].sort(
      (a, b) =>
        Number(b.isDefaultShipping) - Number(a.isDefaultShipping) ||
        b.createdAt.getTime() - a.createdAt.getTime() ||
        b.id.localeCompare(a.id),
    );
  }

  /** Direcciones (incluidas las archivadas en esta operación) que hay que guardar. */
  get changes(): readonly CustomerAddressProps[] {
    return [...this.changed].map((id) => this.archivedOrActive(id)!);
  }

  private archivedOrActive(id: string): CustomerAddressProps | undefined {
    return this.entries.find((a) => a.id === id) ?? this.archived.find((a) => a.id === id);
  }

  find(id: string): CustomerAddressProps | null {
    return this.entries.find((address) => address.id === id) ?? null;
  }

  /** La primera dirección queda como predeterminada de envío y de facturación. */
  add(
    id: string,
    input: AddressInput,
    makeDefault: DefaultChoice,
    now: Date,
  ): Result<CustomerAddressProps, DomainError> {
    if (this.entries.length >= ADDRESS_LIMITS.addresses) {
      return err(
        DomainError.businessRule('customers.address_limit', 'Puedes guardar hasta 20 direcciones', {
          limit: ADDRESS_LIMITS.addresses,
        }),
      );
    }
    const valid = validateAddress(input);
    if (!valid.ok) return valid;
    const first = this.entries.length === 0;
    this.entries.push({
      ...valid.value,
      id,
      isDefaultShipping: false,
      isDefaultBilling: false,
      createdAt: now,
      archivedAt: null,
    });
    this.changed.add(id);
    this.applyDefaults(id, {
      shipping: first || makeDefault.shipping,
      billing: first || makeDefault.billing,
    });
    return ok(this.find(id)!);
  }

  update(
    id: string,
    input: AddressInput,
    makeDefault: DefaultChoice,
  ): Result<CustomerAddressProps, DomainError> {
    const index = this.entries.findIndex((address) => address.id === id);
    if (index < 0) return notFound();
    const valid = validateAddress(input);
    if (!valid.ok) return valid;
    this.entries[index] = { ...this.entries[index]!, ...valid.value };
    this.changed.add(id);
    this.applyDefaults(id, makeDefault);
    return ok(this.find(id)!);
  }

  setDefault(id: string, choice: DefaultChoice): Result<CustomerAddressProps, DomainError> {
    if (this.find(id) === null) return notFound();
    this.applyDefaults(id, choice);
    return ok(this.find(id)!);
  }

  /** Archiva; si era la predeterminada, pasa a serlo la más reciente de las que quedan. */
  remove(id: string, now: Date): Result<void, DomainError> {
    const index = this.entries.findIndex((address) => address.id === id);
    if (index < 0) return notFound();
    const [removed] = this.entries.splice(index, 1);
    this.archived.push({ ...removed!, isDefaultShipping: false, isDefaultBilling: false, archivedAt: now });
    this.changed.add(id);
    const next = this.addresses[0];
    if (next !== undefined) {
      this.applyDefaults(next.id, {
        shipping: removed!.isDefaultShipping,
        billing: removed!.isDefaultBilling,
      });
    }
    return ok(undefined);
  }

  private applyDefaults(id: string, choice: DefaultChoice): void {
    this.entries.forEach((address, index) => {
      const isTarget = address.id === id;
      const shipping = choice.shipping ? isTarget : address.isDefaultShipping;
      const billing = choice.billing ? isTarget : address.isDefaultBilling;
      if (shipping !== address.isDefaultShipping || billing !== address.isDefaultBilling) {
        this.entries[index] = { ...address, isDefaultShipping: shipping, isDefaultBilling: billing };
        this.changed.add(address.id);
      }
    });
  }
}
