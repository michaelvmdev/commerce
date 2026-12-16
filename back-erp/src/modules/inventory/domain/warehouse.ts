import { DomainError, err, ok, type Result } from '@commerce/kernel';

/** Tipos de almacén (doc 13 §3.1) y de ubicación (§3.2). */
export const WAREHOUSE_KINDS = [
  'central',
  'store',
  'transit',
  'returns',
  'consignment',
  'third_party',
] as const;
export type WarehouseKind = (typeof WAREHOUSE_KINDS)[number];
export const LOCATION_KINDS = [
  'receiving',
  'storage',
  'picking',
  'shipping',
  'quarantine',
  'transit',
] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];

export interface WarehouseSettings {
  readonly name: string;
  readonly ubigeoCode: string | null;
  readonly address: string | null;
  /** Su stock cuenta para la tienda online. */
  readonly sellsOnline: boolean;
  /** Colchón por SKU que no se ofrece online (tiendas físicas, doc 13 §7.2). */
  readonly onlineBufferUnits: number;
  readonly priority: number;
  readonly isActive: boolean;
}

export interface NewWarehouse extends WarehouseSettings {
  readonly code: string;
  readonly kind: WarehouseKind;
}

const invalid = (code: string, message: string) => err(DomainError.validation(code, message));

/** Código en mayúsculas, sin espacios (`ALM01`, `TDA-MIRAFLORES`). */
export function normalizeCode(code: string, maxLength: number): string | null {
  const normalized = code.trim().toUpperCase();
  return new RegExp(`^[A-Z0-9][A-Z0-9_-]{0,${maxLength - 1}}$`).test(normalized) ? normalized : null;
}

export function validateWarehouseSettings(
  settings: WarehouseSettings,
): Result<WarehouseSettings, DomainError> {
  const name = settings.name.trim();
  if (name.length === 0 || name.length > 120)
    return invalid('inventory.invalid_name', 'Indica un nombre de hasta 120 caracteres');
  if (settings.ubigeoCode !== null && !/^\d{6}$/.test(settings.ubigeoCode)) {
    return invalid('inventory.invalid_ubigeo', 'El Ubigeo del distrito tiene 6 dígitos');
  }
  const address = settings.address?.trim() ?? '';
  if (address.length > 250)
    return invalid('inventory.invalid_address', 'La dirección admite hasta 250 caracteres');
  if (
    !Number.isInteger(settings.onlineBufferUnits) ||
    settings.onlineBufferUnits < 0 ||
    settings.onlineBufferUnits > 1000
  ) {
    return invalid('inventory.invalid_buffer', 'El colchón online es un entero entre 0 y 1 000');
  }
  if (!Number.isInteger(settings.priority) || Math.abs(settings.priority) > 10_000) {
    return invalid('inventory.invalid_priority', 'La prioridad es un entero entre −10 000 y 10 000');
  }
  return ok({ ...settings, name, address: address.length > 0 ? address : null });
}

export function validateNewWarehouse(input: NewWarehouse): Result<NewWarehouse, DomainError> {
  const code = normalizeCode(input.code, 20);
  if (code === null)
    return invalid(
      'inventory.invalid_code',
      'El código admite letras, números, guion y guion bajo (hasta 20)',
    );
  const settings = validateWarehouseSettings(input);
  if (!settings.ok) return settings;
  return ok({ ...settings.value, code, kind: input.kind });
}
