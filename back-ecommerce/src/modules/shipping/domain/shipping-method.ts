import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Método de envío (doc 05 §6.2): estándar, express, mismo día, programado o recojo. El precio y
 * el plazo de tránsito los da la tarifa de cada zona; el método aporta la preparación y la hora
 * de corte. Los métodos sin dirección (recojo en agencia o tienda) esperan los puntos de recojo.
 */

export type ShippingMethodKind =
  'home_delivery' | 'express' | 'same_day' | 'agency_pickup' | 'store_pickup' | 'scheduled';

export const SHIPPING_METHOD_KINDS: readonly ShippingMethodKind[] = [
  'home_delivery',
  'express',
  'same_day',
  'agency_pickup',
  'store_pickup',
  'scheduled',
];

export interface ShippingMethodDefinition {
  /** Código estable en minúsculas: `standard`, `express`. */
  readonly code: string;
  readonly name: string;
  readonly kind: ShippingMethodKind;
  readonly description: string | null;
  /** Hora de corte «HH:mm» (Lima): después, el pedido cuenta desde el siguiente día hábil. */
  readonly cutoffTime: string | null;
  /** Días hábiles de preparación antes de despachar. */
  readonly preparationDays: number;
  readonly carrierCode: string | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface ShippingMethodProps extends ShippingMethodDefinition {
  readonly id: string;
  /** Recojo en agencia o tienda: no lleva dirección de entrega. */
  readonly requiresAddress: boolean;
  readonly version: number;
}

const PICKUP_KINDS: ReadonlySet<ShippingMethodKind> = new Set(['agency_pickup', 'store_pickup']);

const invalid = (code: string, message: string) => err(DomainError.validation(code, message));

export function validateMethod(def: ShippingMethodDefinition): Result<ShippingMethodDefinition, DomainError> {
  const code = def.code.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(code)) {
    return invalid('shipping.invalid_code', 'Código de 2 a 40 caracteres: letras, números, «-» o «_»');
  }
  const name = def.name.trim();
  if (name.length === 0 || name.length > 120) {
    return invalid('shipping.invalid_name', 'El nombre es obligatorio (hasta 120 caracteres)');
  }
  const description = def.description?.trim() || null;
  if (description !== null && description.length > 500) {
    return invalid('shipping.invalid_description', 'Descripción de hasta 500 caracteres');
  }
  if (!SHIPPING_METHOD_KINDS.includes(def.kind)) {
    return invalid('shipping.invalid_kind', 'Tipo de método desconocido');
  }
  if (def.cutoffTime !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(def.cutoffTime)) {
    return invalid('shipping.invalid_cutoff', 'Hora de corte en formato HH:mm (hora de Lima)');
  }
  if (!Number.isInteger(def.preparationDays) || def.preparationDays < 0 || def.preparationDays > 30) {
    return invalid('shipping.invalid_preparation', 'Preparación de 0 a 30 días hábiles');
  }
  const carrierCode = def.carrierCode?.trim() || null;
  if (carrierCode !== null && carrierCode.length > 40) {
    return invalid('shipping.invalid_carrier', 'Código de courier de hasta 40 caracteres');
  }
  if (!Number.isInteger(def.sortOrder) || Math.abs(def.sortOrder) > 10_000) {
    return invalid('shipping.invalid_sort_order', 'Orden entre −10 000 y 10 000');
  }
  return ok({ ...def, code, name, description, carrierCode });
}

export class ShippingMethod extends AggregateRoot {
  private constructor(private props: ShippingMethodProps) {
    super(props.id);
  }

  static create(id: string, def: ShippingMethodDefinition): Result<ShippingMethod, DomainError> {
    const valid = validateMethod(def);
    if (!valid.ok) return valid;
    return ok(
      new ShippingMethod({
        ...valid.value,
        id,
        requiresAddress: !PICKUP_KINDS.has(valid.value.kind),
        version: 0,
      }),
    );
  }

  static restore(props: ShippingMethodProps): ShippingMethod {
    return new ShippingMethod({ ...props });
  }

  get version(): number {
    return this.props.version;
  }

  get snapshot(): ShippingMethodProps {
    return this.props;
  }

  /** El código y el tipo no cambian: los pedidos y las promociones los referencian. */
  update(def: ShippingMethodDefinition): Result<void, DomainError> {
    const valid = validateMethod(def);
    if (!valid.ok) return valid;
    if (valid.value.code !== this.props.code || valid.value.kind !== this.props.kind) {
      return err(
        DomainError.conflict('shipping.method_locked', 'El código y el tipo de un método no se cambian'),
      );
    }
    this.props = { ...this.props, ...valid.value };
    return ok(undefined);
  }
}
