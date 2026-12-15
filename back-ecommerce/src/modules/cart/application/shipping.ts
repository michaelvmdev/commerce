import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';

import { UBIGEO_DIRECTORY, type UbigeoDirectory } from '../../../shared/application/geography';
import { CLOCK } from '../../../shared/application/tokens';
import { CART_REPOSITORY, type CartRepository } from '../domain/repositories';
import { CartAccess, type CartIdentity, type CartMutation } from './cart-access';

export class ChooseCartShippingCommand {
  constructor(
    readonly identity: CartIdentity,
    readonly ubigeoCode: string,
    /** null = el más barato que se ofrezca (con su promoción). */
    readonly methodCode: string | null,
  ) {}
}

/**
 * Elige el distrito de entrega (y, si quiere, el método) para ver el envío y su fecha estimada
 * desde el carrito (doc 02 paso 6, doc 04 §2.2). La dirección completa se pide en el checkout.
 */
@CommandHandler(ChooseCartShippingCommand)
export class ChooseCartShippingHandler implements ICommandHandler<
  ChooseCartShippingCommand,
  Result<CartMutation, DomainError>
> {
  constructor(
    private readonly access: CartAccess,
    @Inject(CART_REPOSITORY) private readonly carts: CartRepository,
    @Inject(UBIGEO_DIRECTORY) private readonly ubigeos: UbigeoDirectory,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ChooseCartShippingCommand): Promise<Result<CartMutation, DomainError>> {
    const ubigeoCode = cmd.ubigeoCode.trim();
    if ((await this.ubigeos.find(ubigeoCode)) === null) {
      return err(
        DomainError.validation('cart.ubigeo_not_found', 'El distrito no existe en el catálogo de Ubigeo', {
          ubigeoCode,
        }),
      );
    }
    const now = this.clock.now();
    const { cart, newToken } = await this.access.findOrCreate(cmd.identity, now);
    const chosen = cart.chooseShipping({ ubigeoCode, methodId: null }, now);
    if (!chosen.ok) return chosen;
    let view = await this.access.view(cart, now);
    if (cmd.methodCode !== null) {
      const code = cmd.methodCode.trim().toLowerCase();
      const option = view.shipping?.options.find((candidate) => candidate.methodCode === code);
      if (option === undefined) {
        return err(
          DomainError.businessRule(
            'cart.shipping_method_unavailable',
            'Ese método de envío no está disponible para tu distrito',
            { methodCode: code },
          ),
        );
      }
      cart.chooseShipping({ ubigeoCode, methodId: option.methodId }, now);
      view = await this.access.view(cart, now);
    }
    await this.carts.save(cart);
    return ok({ cartToken: newToken, cart: view });
  }
}

export class ClearCartShippingCommand {
  constructor(readonly identity: CartIdentity) {}
}

/** Olvida el destino elegido (idempotente). */
@CommandHandler(ClearCartShippingCommand)
export class ClearCartShippingHandler implements ICommandHandler<
  ClearCartShippingCommand,
  Result<CartMutation, DomainError>
> {
  constructor(
    private readonly access: CartAccess,
    @Inject(CART_REPOSITORY) private readonly carts: CartRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ClearCartShippingCommand): Promise<Result<CartMutation, DomainError>> {
    const now = this.clock.now();
    const cart = await this.access.find(cmd.identity, now);
    if (cart === null || cart.shipping === null)
      return ok({ cartToken: null, cart: await this.access.view(cart, now) });
    const cleared = cart.clearShipping(now);
    if (!cleared.ok) return cleared;
    await this.carts.save(cart);
    return ok({ cartToken: null, cart: await this.access.view(cart, now) });
  }
}
