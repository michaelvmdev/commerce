import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { CLOCK } from '../../../shared/application/tokens';
import { CART_LIMITS, DEFAULT_QUANTITY_RULES, type MergeReport, type QuantityRules } from '../domain/cart';
import { sellablePrice, type VariantOffer } from '../domain/cart-pricing';
import { CART_REPOSITORY, type CartRepository } from '../domain/repositories';
import { CartAccess, type CartIdentity, type CartMutation, type CartView } from './cart-access';
import { CART_CATALOG, type CartCatalog } from './ports';

const DAY_MS = 86_400_000;

const lineNotFound = (lineId: string) =>
  DomainError.notFound('cart.line_not_found', 'La línea no existe en el carrito', { lineId });

export class GetCartQuery {
  constructor(readonly identity: CartIdentity) {}
}

/** Carrito recalculado (precios vigentes, IGV, avisos). Sin carrito → vista vacía. */
@QueryHandler(GetCartQuery)
export class GetCartHandler implements IQueryHandler<GetCartQuery, CartView> {
  constructor(
    private readonly access: CartAccess,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetCartQuery): Promise<CartView> {
    const now = this.clock.now();
    return this.access.view(await this.access.find(query.identity, now), now);
  }
}

export class AddCartItemCommand {
  constructor(
    readonly identity: CartIdentity,
    readonly variantId: string,
    readonly quantity: number,
  ) {}
}

/**
 * Agrega una variante (crea el carrito si no hay). El cliente solo envía SKU y cantidad:
 * el precio, las reglas de cantidad y el stock salen del catálogo.
 */
@CommandHandler(AddCartItemCommand)
export class AddCartItemHandler implements ICommandHandler<
  AddCartItemCommand,
  Result<CartMutation, DomainError>
> {
  constructor(
    private readonly access: CartAccess,
    @Inject(CART_REPOSITORY) private readonly carts: CartRepository,
    @Inject(CART_CATALOG) private readonly catalog: CartCatalog,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: AddCartItemCommand): Promise<Result<CartMutation, DomainError>> {
    const now = this.clock.now();
    const { cart, newToken } = await this.access.findOrCreate(cmd.identity, now);
    const offer = (await this.catalog.offers([cmd.variantId], now)).get(cmd.variantId) ?? null;
    const inCart =
      cart.activeLines.find((line) => line.variantId === cmd.variantId && !line.isGift)?.quantity ?? 0;
    const price = sellablePrice(offer, inCart + Math.max(cmd.quantity, 0));
    if (!price.ok) return price;
    const added = cart.addItem({
      lineId: this.access.newLineId(),
      variantId: cmd.variantId,
      quantity: cmd.quantity,
      unitPriceCents: price.value,
      rules: rulesOf(offer),
      now,
    });
    if (!added.ok) return added;
    await this.carts.save(cart);
    return ok({ cartToken: newToken, cart: await this.access.view(cart, now) });
  }
}

export type CartLineOperation =
  | { readonly kind: 'set_quantity'; readonly quantity: number }
  | { readonly kind: 'remove' }
  | { readonly kind: 'save_for_later' }
  | { readonly kind: 'move_to_cart' };

export class ChangeCartLineCommand {
  constructor(
    readonly identity: CartIdentity,
    readonly lineId: string,
    readonly operation: CartLineOperation,
  ) {}
}

/** Cambia la cantidad, quita, guarda para después o devuelve al carrito una línea. */
@CommandHandler(ChangeCartLineCommand)
export class ChangeCartLineHandler implements ICommandHandler<
  ChangeCartLineCommand,
  Result<CartMutation, DomainError>
> {
  constructor(
    private readonly access: CartAccess,
    @Inject(CART_REPOSITORY) private readonly carts: CartRepository,
    @Inject(CART_CATALOG) private readonly catalog: CartCatalog,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ChangeCartLineCommand): Promise<Result<CartMutation, DomainError>> {
    const now = this.clock.now();
    const cart = await this.access.find(cmd.identity, now);
    const line = cart?.lines.find((candidate) => candidate.id === cmd.lineId);
    if (cart === null || line === undefined) return err(lineNotFound(cmd.lineId));
    const { operation } = cmd;

    let result: Result<void, DomainError>;
    switch (operation.kind) {
      case 'remove':
        result = cart.removeLine(line.id, now);
        break;
      case 'save_for_later':
        result = cart.saveForLater(line.id, now);
        break;
      case 'set_quantity': {
        const offer = await this.offerOf(line.variantId, now);
        // Subir la cantidad exige que se siga vendiendo y haya stock; bajarla, no.
        if (!line.savedForLater && operation.quantity > line.quantity) {
          const price = sellablePrice(offer, operation.quantity);
          if (!price.ok) return price;
        }
        result = cart.setQuantity(line.id, operation.quantity, rulesOf(offer), now);
        break;
      }
      case 'move_to_cart': {
        // Solo vuelve al carrito lo que se sigue vendiendo (con el precio de hoy).
        const offer = await this.offerOf(line.variantId, now);
        const price = sellablePrice(offer, line.quantity);
        if (!price.ok) return price;
        result = cart.moveToCart(line.id, { rules: rulesOf(offer), unitPriceCents: price.value, now });
        break;
      }
    }
    if (!result.ok) return result;
    await this.carts.save(cart);
    return ok({ cartToken: null, cart: await this.access.view(cart, now) });
  }

  private async offerOf(variantId: string, now: Date): Promise<VariantOffer | null> {
    return (await this.catalog.offers([variantId], now)).get(variantId) ?? null;
  }
}

function rulesOf(offer: VariantOffer | null): QuantityRules {
  return offer?.rules ?? DEFAULT_QUANTITY_RULES;
}

export class ClearCartCommand {
  constructor(readonly identity: CartIdentity) {}
}

/** Vacía el carrito (lo guardado para después se conserva). Sin carrito no hace nada. */
@CommandHandler(ClearCartCommand)
export class ClearCartHandler implements ICommandHandler<
  ClearCartCommand,
  Result<CartMutation, DomainError>
> {
  constructor(
    private readonly access: CartAccess,
    @Inject(CART_REPOSITORY) private readonly carts: CartRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: ClearCartCommand): Promise<Result<CartMutation, DomainError>> {
    const now = this.clock.now();
    const cart = await this.access.find(cmd.identity, now);
    if (cart !== null && cart.activeLines.length > 0) {
      const cleared = cart.clear(now);
      if (!cleared.ok) return cleared;
      await this.carts.save(cart);
    }
    return ok({ cartToken: null, cart: await this.access.view(cart, now) });
  }
}

export class MergeGuestCartCommand {
  constructor(
    readonly customerId: string,
    readonly guestToken: string,
  ) {}
}

export interface MergeResult {
  readonly cart: CartView;
  readonly merge: MergeReport;
}

/**
 * Al iniciar sesión (doc 02 §2): el carrito del invitado se suma al del cliente con tope, o
 * pasa a ser suyo si no tenía. Sin carrito de invitado válido devuelve el del cliente
 * (repetir la llamada no duplica nada: el invitado ya quedó `merged`).
 */
@CommandHandler(MergeGuestCartCommand)
export class MergeGuestCartHandler implements ICommandHandler<
  MergeGuestCartCommand,
  Result<MergeResult, DomainError>
> {
  constructor(
    private readonly access: CartAccess,
    @Inject(CART_REPOSITORY) private readonly carts: CartRepository,
    @Inject(CART_CATALOG) private readonly catalog: CartCatalog,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: MergeGuestCartCommand): Promise<Result<MergeResult, DomainError>> {
    const now = this.clock.now();
    const identity: CartIdentity = { kind: 'customer', customerId: cmd.customerId };
    const empty: MergeReport = { cappedVariantIds: [], skippedVariantIds: [] };
    const [guest, mine] = await Promise.all([
      this.access.findGuest(cmd.guestToken, now),
      this.access.find(identity, now),
    ]);
    if (guest === null) return ok({ cart: await this.access.view(mine, now), merge: empty });

    if (mine === null) {
      const adopted = guest.adoptBy(cmd.customerId, now);
      if (!adopted.ok) return adopted;
      await this.carts.save(guest);
      return ok({ cart: await this.access.view(guest, now), merge: empty });
    }

    const offers = await this.catalog.offers([...new Set(guest.lines.map((line) => line.variantId))], now);
    const rules = new Map([...offers].map(([variantId, offer]) => [variantId, offer.rules]));
    const merged = mine.mergeGuest(guest, { rules, newLineId: () => this.access.newLineId(), now });
    if (!merged.ok) return merged;
    await this.carts.saveAll([mine, guest]);
    return ok({ cart: await this.access.view(mine, now), merge: merged.value });
  }
}

export class PurgeGuestCartsCommand {
  constructor(readonly limit = 1_000) {}
}

/** Retención (doc 17 §5): borra los carritos de invitados sin actividad hace más de 30 días. */
@CommandHandler(PurgeGuestCartsCommand)
export class PurgeGuestCartsHandler implements ICommandHandler<PurgeGuestCartsCommand, { deleted: number }> {
  constructor(
    @Inject(CART_REPOSITORY) private readonly carts: CartRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(cmd: PurgeGuestCartsCommand): Promise<{ deleted: number }> {
    const before = new Date(this.clock.now().getTime() - CART_LIMITS.guestInactivityDays * DAY_MS);
    return { deleted: await this.carts.deleteInactiveGuestCarts(before, cmd.limit) };
  }
}
