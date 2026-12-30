import { type CartIdentity, type CartView } from '../../cart/application/cart-access';
import {
  type FulfillmentStatus,
  type Order,
  type OrderPaymentStatus,
  type OrderStatus,
} from '../domain/order';

/** Carrito activo de quien confirma, con su vista recalculada en este instante. */
export interface CheckoutCartSnapshot {
  readonly cartId: string;
  /** Versión leída: si el carrito cambia antes de guardar el pedido, el checkout se rechaza. */
  readonly cartVersion: number;
  readonly view: CartView;
}

export interface CheckoutCarts {
  /** `guestEmail` revalida las promociones del invitado con su correo (primera compra, usos). */
  load(identity: CartIdentity, guestEmail: string | null, now: Date): Promise<CheckoutCartSnapshot | null>;
}

export interface CheckoutCustomer {
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly phone: string | null;
}

/** Dirección activa de la libreta del cliente (ya validada al guardarla). */
export interface SavedAddress {
  readonly recipientName: string;
  readonly phone: string;
  readonly ubigeoCode: string;
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  readonly reference: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
}

/** Lecturas de otros módulos que el checkout necesita (clientes y textos legales). */
export interface CheckoutDirectory {
  customer(customerId: string): Promise<CheckoutCustomer | null>;
  savedAddress(customerId: string, addressId: string): Promise<SavedAddress | null>;
  /** Versión publicada y vigente de un texto legal (`terms`, `privacy`); null si no hay. */
  currentLegalVersion(documentCode: string, now: Date): Promise<string | null>;
}

export type PlaceOutcome =
  | { readonly kind: 'placed' }
  /** El carrito cambió (otra pestaña) o ya se convirtió en otro pedido. */
  | { readonly kind: 'cart_changed' }
  /** Se agotaron los usos, el presupuesto o el código de una promoción mientras se confirmaba. */
  | {
      readonly kind: 'promotion_unavailable';
      readonly promotionId: string;
      readonly couponCode: string | null;
    };

export interface OrderRepository {
  /** Siguiente número legible (secuencia de la BD; puede tener huecos). */
  nextNumber(): Promise<number>;
  findById(id: string): Promise<Order | null>;
  /**
   * En una transacción: guarda el pedido, **reserva** los canjes con contadores atómicos (usos,
   * presupuesto y usos del código) y marca el carrito como convertido si sigue en esa versión.
   */
  place(order: Order, cart: { readonly id: string; readonly expectedVersion: number }): Promise<PlaceOutcome>;
  /**
   * Guarda una transición con la versión leída (si cambió: `ConcurrencyConflictError`), inserta
   * el historial nuevo y libera o confirma los canjes según su estado.
   */
  save(order: Order, expectedVersion: number): Promise<void>;
  /** Pedidos `pending_payment` con el plazo de pago vencido. */
  dueForExpiry(now: Date, limit: number): Promise<string[]>;
}

/** Pedido entregado que podría cerrarse (`completed`) si ya venció su plazo de devolución. */
export interface CompletionCandidate {
  readonly id: string;
  readonly placedAt: Date;
  /** Entrega más reciente de sus despachos. */
  readonly lastDeliveredAt: Date;
}

export interface OrderCompletionCandidates {
  /**
   * Pedidos `confirmed`, todo entregado, sin contracargo abierto ni devoluciones en curso, los de
   * entrega más antigua primero.
   */
  delivered(limit: number): Promise<CompletionCandidate[]>;
}

export const ORDER_COMPLETION_CANDIDATES = Symbol('OrderCompletionCandidates');

export interface OrderSummary {
  readonly id: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly paymentStatus: OrderPaymentStatus;
  readonly fulfillmentStatus: FulfillmentStatus;
  readonly email: string;
  readonly customerName: string;
  readonly itemCount: number;
  readonly totalCents: number;
  readonly placedAt: Date;
}

export interface OrderListFilter {
  /** Solo los de este cliente (tienda); null en el backoffice. */
  readonly customerId: string | null;
  readonly status: OrderStatus | null;
  /** Número de pedido (con o sin #) o parte del correo. */
  readonly text: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface OrderQueries {
  list(filter: OrderListFilter): Promise<{ items: OrderSummary[]; total: number }>;
}

/** El invitado accede a su pedido con el token del carrito que lo originó. */
export interface GuestOrderAccess {
  cartIdForToken(token: string): Promise<string | null>;
}

/** Lo mínimo para buscar el pedido de un invitado por su número (doc 05 §8). */
export interface GuestOrderMatch {
  readonly id: string;
  readonly email: string;
  readonly customerId: string | null;
}

export interface GuestOrderLookup {
  byNumber(number: number): Promise<GuestOrderMatch | null>;
}

/**
 * Enlace firmado de un pedido de invitado (HMAC con una clave derivada de `CUSTOMER_TOKEN_SECRET`,
 * sin guardar tokens): llega en los correos y lo entrega la búsqueda por número y correo, así el
 * invitado ve su pedido desde cualquier dispositivo. Sin secreto, `enabled` es false.
 */
export interface OrderAccessLinks {
  readonly enabled: boolean;
  token(orderId: string): string | null;
  verify(orderId: string, token: string): boolean;
}

export const CHECKOUT_CARTS = Symbol('CheckoutCarts');
export const CHECKOUT_DIRECTORY = Symbol('CheckoutDirectory');
export const ORDER_REPOSITORY = Symbol('OrderRepository');
export const ORDER_QUERIES = Symbol('OrderQueries');
export const GUEST_ORDER_ACCESS = Symbol('GuestOrderAccess');
export const GUEST_ORDER_LOOKUP = Symbol('GuestOrderLookup');
export const ORDER_ACCESS_LINKS = Symbol('OrderAccessLinks');
