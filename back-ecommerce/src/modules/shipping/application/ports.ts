import { type ShippingMethod, type ShippingMethodProps } from '../domain/shipping-method';
import { type ShippingZone, type ShippingZoneProps } from '../domain/shipping-zone';

export type SaveOutcome = 'saved' | 'code_taken';

/**
 * Guardan con concurrencia optimista: `expectedVersion` null = alta; si la versión cambió lanzan
 * `ConcurrencyConflictError`. Un código repetido devuelve `code_taken`.
 */
export interface ShippingMethodRepository {
  findById(id: string): Promise<ShippingMethod | null>;
  save(method: ShippingMethod, expectedVersion: number | null): Promise<SaveOutcome>;
}

export interface ShippingZoneRepository {
  findById(id: string): Promise<ShippingZone | null>;
  save(zone: ShippingZone, expectedVersion: number | null): Promise<SaveOutcome>;
}

export interface ShippingZoneSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly priority: number;
  readonly isActive: boolean;
  readonly prefixCount: number;
  readonly rateCount: number;
  readonly version: number;
}

export interface ShippingQueries {
  /** Todos los métodos, en su orden. */
  methods(): Promise<ShippingMethodProps[]>;
  zones(): Promise<ShippingZoneSummary[]>;
  /** Zonas activas con algún prefijo que contenga el Ubigeo (departamento, provincia o distrito). */
  activeZonesCovering(ubigeoCode: string): Promise<ShippingZoneProps[]>;
  /** Ids que NO existen entre los dados. */
  missingMethodIds(ids: readonly string[]): Promise<string[]>;
}

export const SHIPPING_METHOD_REPOSITORY = Symbol('ShippingMethodRepository');
export const SHIPPING_ZONE_REPOSITORY = Symbol('ShippingZoneRepository');
export const SHIPPING_QUERIES = Symbol('ShippingQueries');
