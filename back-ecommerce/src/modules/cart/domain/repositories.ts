import { type Cart } from './cart';

export interface CartRepository {
  /** Carrito activo del cliente (hay como máximo uno, índice único parcial). */
  findActiveByCustomer(customerId: string): Promise<Cart | null>;
  /** Carrito activo del invitado por el SHA-256 de su token. */
  findActiveByTokenHash(tokenHash: string): Promise<Cart | null>;
  /**
   * Alta o edición con concurrencia optimista (`version`): reemplaza las líneas. Si otra
   * petición cambió el carrito, o el cliente ya tiene otro activo, lanza `ConcurrencyConflictError`.
   */
  save(cart: Cart): Promise<void>;
  /** Guarda varios carritos en una transacción (fusión: el del cliente y el del invitado). */
  saveAll(carts: readonly Cart[]): Promise<void>;
  /**
   * Borra los carritos de invitados sin actividad desde `before` (no los convertidos en pedido,
   * que el pedido referencia). Devuelve cuántos borró.
   */
  deleteInactiveGuestCarts(before: Date, limit: number): Promise<number>;
}

export const CART_REPOSITORY = Symbol('CartRepository');
