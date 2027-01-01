import { type DomainError, type Result } from '@commerce/kernel';
import { type Cart } from './cart';
import { type WishlistBook, type WishlistProps } from './wishlist';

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

/**
 * Listas de deseos de un cliente (todas juntas: los límites y la predeterminada son de todas).
 * `null` si el cliente no existe o no está activo (anonimizado, suspendido).
 */
export interface WishlistRepository {
  load(customerId: string): Promise<WishlistBook | null>;
  /**
   * Bloquea al cliente, carga sus listas, aplica `change` y, si da `ok`, guarda la diferencia en
   * la misma transacción: dos pestañas no se pisan.
   */
  mutate<T>(
    customerId: string,
    change: (book: WishlistBook) => Result<T, DomainError>,
  ): Promise<Result<T, DomainError> | null>;
  /** Lista compartida por su enlace, de un cliente activo. */
  findShared(shareToken: string): Promise<WishlistProps | null>;
}

export const WISHLIST_REPOSITORY = Symbol('WishlistRepository');
