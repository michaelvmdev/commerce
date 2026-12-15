import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';

import { CLOCK } from '../../../shared/application/tokens';
import { CODE_NOT_FOUND, normalizeCouponCode } from '../../promotions/domain/eligibility';
import { CART_REPOSITORY, type CartRepository } from '../domain/repositories';
import { CartAccess, type CartIdentity, type CartMutation } from './cart-access';

const codeNotFound = () => DomainError.businessRule(CODE_NOT_FOUND.code, CODE_NOT_FOUND.message);

export class ApplyCartCouponCommand {
  constructor(
    readonly identity: CartIdentity,
    readonly code: string,
  ) {}
}

/**
 * Ingresa un código (doc 03 §4.4: en el carrito se **valida**, no se consume). Si no se puede usar
 * (no existe, vencido, sin elegibilidad, límites, ya hay otro cupón de pedido) responde 422 con el
 * motivo y no lo guarda; si es válido pero hoy no da descuento (p. ej. falta el mínimo) se guarda
 * y la vista dice por qué no aplica.
 */
@CommandHandler(ApplyCartCouponCommand)
export class ApplyCartCouponHandler implements ICommandHandler<
  ApplyCartCouponCommand,
  Result<CartMutation, DomainError>
> {
  constructor(
    private readonly access: CartAccess,
    @Inject(CART_REPOSITORY) private readonly carts: CartRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ApplyCartCouponCommand): Promise<Result<CartMutation, DomainError>> {
    const code = normalizeCouponCode(cmd.code);
    if (code === null) return err(codeNotFound());
    const now = this.clock.now();
    const { cart, newToken } = await this.access.findOrCreate(cmd.identity, now);
    const added = cart.addCoupon(code, now);
    if (!added.ok) return added;
    const view = await this.access.view(cart, now);
    // La vista informa todos los códigos del carrito: el recién agregado siempre está.
    const outcome = view.coupons.find((coupon) => coupon.code === code)!;
    if (outcome.status === 'invalid') {
      return err(DomainError.businessRule(outcome.reason!, outcome.message!, outcome.details ?? undefined));
    }
    await this.carts.save(cart);
    return ok({ cartToken: newToken, cart: view });
  }
}

export class RemoveCartCouponCommand {
  constructor(
    readonly identity: CartIdentity,
    readonly code: string,
  ) {}
}

@CommandHandler(RemoveCartCouponCommand)
export class RemoveCartCouponHandler implements ICommandHandler<
  RemoveCartCouponCommand,
  Result<CartMutation, DomainError>
> {
  constructor(
    private readonly access: CartAccess,
    @Inject(CART_REPOSITORY) private readonly carts: CartRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: RemoveCartCouponCommand): Promise<Result<CartMutation, DomainError>> {
    const now = this.clock.now();
    const cart = await this.access.find(cmd.identity, now);
    const code = normalizeCouponCode(cmd.code) ?? cmd.code;
    if (cart === null) {
      return err(DomainError.notFound('cart.coupon_not_found', 'Ese código no está en tu carrito', { code }));
    }
    const removed = cart.removeCoupon(code, now);
    if (!removed.ok) return removed;
    await this.carts.save(cart);
    return ok({ cartToken: null, cart: await this.access.view(cart, now) });
  }
}
