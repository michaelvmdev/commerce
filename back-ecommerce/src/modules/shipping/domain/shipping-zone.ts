import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';

/**
 * Zona de envío (doc 05 §6.1): un conjunto de prefijos de Ubigeo — departamento (`15`),
 * provincia (`1501`) o distrito (`150122`) — con sus tarifas por método (§6.3). Una dirección
 * pertenece a la zona activa con el prefijo **más largo** que la contiene (a igual largo, la de
 * mayor prioridad): «Lima Metropolitana A» por distritos gana a «Lima» por departamento.
 */

export type ShippingRateType = 'flat' | 'weight_based' | 'order_value';

export interface ShippingRate {
  readonly methodId: string;
  /** Plana; por peso (rango + extra por kg); por monto de la compra (rango). */
  readonly type: ShippingRateType;
  readonly minWeightGrams: number | null;
  readonly maxWeightGrams: number | null;
  readonly minOrderCents: number | null;
  readonly maxOrderCents: number | null;
  /** Precio con IGV. */
  readonly priceCents: number;
  /** Por peso: cargo por cada kg (o fracción) sobre el mínimo del rango. */
  readonly extraPerKgCents: number | null;
  /** Días hábiles de tránsito desde el despacho: se muestra un rango («llega entre…»). */
  readonly transitDaysMin: number;
  readonly transitDaysMax: number;
  readonly validFrom: Date | null;
  readonly validTo: Date | null;
  readonly isActive: boolean;
}

export interface ShippingZoneDefinition {
  /** Código interno en MAYÚSCULAS: `LIMA-A`. */
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  /** Desempate entre zonas con un prefijo del mismo largo (mayor primero). */
  readonly priority: number;
  readonly isActive: boolean;
  readonly ubigeoPrefixes: readonly string[];
  readonly rates: readonly ShippingRate[];
}

export interface ShippingZoneProps extends ShippingZoneDefinition {
  readonly id: string;
  readonly version: number;
}

export const ZONE_LIMITS = { prefixes: 2000, rates: 100, transitDays: 60 } as const;

const invalid = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.validation(code, message, details));

const cents = (value: number | null) => value === null || (Number.isInteger(value) && value >= 0);

/** Prefijo de Ubigeo válido: 2, 4 o 6 dígitos con departamento 01–25 y sin «00» en provincia/distrito. */
export function isUbigeoPrefix(prefix: string): boolean {
  if (!/^\d{2}(\d{2}){0,2}$/.test(prefix)) return false;
  const department = Number(prefix.slice(0, 2));
  return department >= 1 && department <= 25 && !/^(\d{2})*00/.test(prefix.slice(2));
}

function validateRate(rate: ShippingRate, index: number): Result<ShippingRate, DomainError> {
  const fail = (message: string) => invalid('shipping.invalid_rate', message, { index });
  const weightRange = rate.minWeightGrams !== null || rate.maxWeightGrams !== null;
  const orderRange = rate.minOrderCents !== null || rate.maxOrderCents !== null;
  if (!cents(rate.priceCents) || rate.priceCents === null) return fail('El precio debe ser un monto ≥ 0');
  if (
    !Number.isInteger(rate.transitDaysMin) ||
    !Number.isInteger(rate.transitDaysMax) ||
    rate.transitDaysMin < 0 ||
    rate.transitDaysMax < rate.transitDaysMin ||
    rate.transitDaysMax > ZONE_LIMITS.transitDays
  ) {
    return fail('Tránsito en días hábiles: mínimo ≥ 0, máximo ≥ mínimo y hasta 60');
  }
  if (rate.validFrom !== null && rate.validTo !== null && rate.validTo <= rate.validFrom) {
    return fail('La vigencia termina antes de empezar');
  }
  switch (rate.type) {
    case 'flat':
      if (weightRange || orderRange || rate.extraPerKgCents !== null) {
        return fail('Una tarifa plana no lleva rangos ni extra por kg');
      }
      return ok(rate);
    case 'weight_based': {
      const min = rate.minWeightGrams ?? 0;
      if (
        orderRange ||
        !cents(min) ||
        !cents(rate.maxWeightGrams) ||
        (rate.maxWeightGrams !== null && rate.maxWeightGrams < min) ||
        !cents(rate.extraPerKgCents)
      ) {
        return fail('Por peso: rango en gramos (mínimo ≤ máximo) y extra por kg ≥ 0');
      }
      return ok({ ...rate, minWeightGrams: min });
    }
    case 'order_value': {
      const min = rate.minOrderCents ?? 0;
      if (
        weightRange ||
        rate.extraPerKgCents !== null ||
        !cents(min) ||
        !cents(rate.maxOrderCents) ||
        (rate.maxOrderCents !== null && rate.maxOrderCents < min)
      ) {
        return fail('Por monto: rango de compra (mínimo ≤ máximo), sin pesos ni extra por kg');
      }
      return ok({ ...rate, minOrderCents: min });
    }
    default:
      return fail('Tipo de tarifa desconocido');
  }
}

export function validateZone(def: ShippingZoneDefinition): Result<ShippingZoneDefinition, DomainError> {
  const code = def.code.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)) {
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
  if (!Number.isInteger(def.priority) || Math.abs(def.priority) > 1000) {
    return invalid('shipping.invalid_priority', 'Prioridad entre −1000 y 1000');
  }
  const prefixes = [...new Set(def.ubigeoPrefixes.map((prefix) => prefix.trim()))].sort();
  if (prefixes.length === 0 || prefixes.length > ZONE_LIMITS.prefixes) {
    return invalid('shipping.invalid_prefixes', 'La zona necesita de 1 a 2000 prefijos de Ubigeo');
  }
  const wrong = prefixes.filter((prefix) => !isUbigeoPrefix(prefix));
  if (wrong.length > 0) {
    return invalid(
      'shipping.invalid_prefixes',
      'Prefijos de Ubigeo de 2 (departamento), 4 (provincia) o 6 dígitos (distrito)',
      { prefixes: wrong.slice(0, 10) },
    );
  }
  if (def.rates.length > ZONE_LIMITS.rates) {
    return invalid('shipping.invalid_rate', 'Hasta 100 tarifas por zona');
  }
  const rates: ShippingRate[] = [];
  for (const [index, rate] of def.rates.entries()) {
    const valid = validateRate(rate, index);
    if (!valid.ok) return valid;
    rates.push(valid.value);
  }
  return ok({ ...def, code, name, description, ubigeoPrefixes: prefixes, rates });
}

export class ShippingZone extends AggregateRoot {
  private constructor(private props: ShippingZoneProps) {
    super(props.id);
  }

  static create(id: string, def: ShippingZoneDefinition): Result<ShippingZone, DomainError> {
    const valid = validateZone(def);
    return valid.ok ? ok(new ShippingZone({ ...valid.value, id, version: 0 })) : valid;
  }

  static restore(props: ShippingZoneProps): ShippingZone {
    return new ShippingZone({ ...props });
  }

  get version(): number {
    return this.props.version;
  }

  get snapshot(): ShippingZoneProps {
    return this.props;
  }

  /** Métodos que usan sus tarifas (para verificar que existan). */
  get methodIds(): string[] {
    return [...new Set(this.props.rates.map((rate) => rate.methodId))];
  }

  update(def: ShippingZoneDefinition): Result<void, DomainError> {
    const valid = validateZone(def);
    if (!valid.ok) return valid;
    this.props = { ...this.props, ...valid.value };
    return ok(undefined);
  }
}
