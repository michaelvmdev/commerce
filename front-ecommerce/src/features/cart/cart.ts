import { shopFetch } from '@/lib/server/shop';
import { type CartResponseDto } from '@/generated/store/model';

/** Carrito del cliente (JWT) o del invitado (cookie), sin caché. */
export function loadCart(): Promise<CartResponseDto> {
  return shopFetch<CartResponseDto>('/store/cart');
}
