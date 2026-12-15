import { Inject, Injectable } from '@nestjs/common';

import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { CartAccess, type CartIdentity } from '../../../cart/application/cart-access';
import { CART_TOKENS, type CartTokens } from '../../../cart/application/ports';
import {
  type CheckoutCarts,
  type CheckoutCartSnapshot,
  type GuestOrderAccess,
} from '../../application/ports';

/** El checkout lee el carrito con el mismo recálculo que ve el cliente (módulo `cart`). */
@Injectable()
export class CartAccessCheckoutCarts implements CheckoutCarts {
  constructor(private readonly access: CartAccess) {}

  async load(
    identity: CartIdentity,
    guestEmail: string | null,
    now: Date,
  ): Promise<CheckoutCartSnapshot | null> {
    const cart = await this.access.find(identity, now);
    if (cart === null) return null;
    return {
      cartId: cart.id,
      cartVersion: cart.version,
      view: await this.access.view(cart, now, guestEmail),
    };
  }
}

/** El invitado abre su pedido con el token del carrito que lo originó (ya convertido). */
@Injectable()
export class CartTokenGuestOrderAccess implements GuestOrderAccess {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CART_TOKENS) private readonly tokens: CartTokens,
  ) {}

  async cartIdForToken(token: string): Promise<string | null> {
    const cart = await this.prisma.cart.findUnique({
      where: { tokenHash: this.tokens.hash(token) },
      select: { id: true },
    });
    return cart?.id ?? null;
  }
}
