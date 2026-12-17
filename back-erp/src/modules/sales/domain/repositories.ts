import { type Carrier } from './carrier';
import { type SalesChannel, type SalesOrder } from './sales-order';

/** Repositorio del agregado `SalesOrder` (con el cliente de facturación que crea o actualiza). */
export interface SalesOrderRepository {
  findById(id: string): Promise<SalesOrder | null>;
  findByExternal(channel: SalesChannel, externalReference: string): Promise<SalesOrder | null>;
  /**
   * Crea el pedido y crea o actualiza su cliente por documento (B2C, doc 15 §2). false si otro
   * proceso ya lo había creado (mismo canal y referencia).
   */
  create(order: SalesOrder): Promise<boolean>;
  /** Estado, almacén y anulación. Lanza `ConcurrencyConflictError` si cambió la versión. */
  save(order: SalesOrder, expectedVersion: number): Promise<void>;
}

export const SALES_ORDER_REPOSITORY = Symbol('SalesOrderRepository');

/** Couriers (catálogo pequeño: se lista entero). */
export interface CarrierRepository {
  list(): Promise<Carrier[]>;
  findById(id: string): Promise<Carrier | null>;
  /** false si el código ya existe. */
  create(carrier: Carrier): Promise<boolean>;
  update(carrier: Carrier): Promise<void>;
}

export const CARRIER_REPOSITORY = Symbol('CarrierRepository');
