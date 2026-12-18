import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { UBIGEO_DIRECTORY, type UbigeoDirectory } from '../../../shared/application/geography';
import { STORE_POLICIES, type StorePolicies } from '../../../shared/application/store-policies';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { type CartIdentity, type CartView } from '../../cart/application/cart-access';
import { type AddressInput, validateAddress } from '../../customers/domain/address-book';
import { EmailAddress } from '../../customers/domain/contact';
import { type InvoiceDataInput } from '../domain/invoice-data';
import {
  type CheckoutLine,
  type CheckoutPromotion,
  type ClientContext,
  Order,
  type OrderAddressProps,
  type OrderProps,
  type PromotionClass,
} from '../domain/order';
import {
  CHECKOUT_CARTS,
  CHECKOUT_DIRECTORY,
  type CheckoutCarts,
  type CheckoutDirectory,
  ORDER_REPOSITORY,
  type OrderRepository,
} from './ports';

export type ShippingAddressChoice =
  /** De la libreta del cliente (solo con sesión). */
  | { readonly kind: 'saved'; readonly addressId: string }
  | { readonly kind: 'new'; readonly address: Omit<AddressInput, 'label'> };

export interface CheckoutRequest {
  /** El invitado da correo y nombre; el cliente usa los de su cuenta salvo que indique otro nombre. */
  readonly contact: {
    readonly email: string | null;
    readonly name: string | null;
    readonly phone: string | null;
  };
  readonly shippingAddress: ShippingAddressChoice;
  readonly invoice: InvoiceDataInput;
  /** Aceptación de los T&C y la política de privacidad vigentes (obligatoria). */
  readonly acceptTerms: boolean;
  /** Total que el cliente vio: si el recálculo da otro, se le muestra antes de crear el pedido. */
  readonly expectedTotalCents: number;
  readonly customerNote: string | null;
}

export class PlaceOrderCommand {
  constructor(
    readonly identity: CartIdentity,
    readonly request: CheckoutRequest,
    readonly client: ClientContext,
  ) {}
}

const rule = (code: string, message: string, details?: Record<string, unknown>) =>
  err(DomainError.businessRule(code, message, details));

/**
 * Checkout (doc 04 §3): recalcula el carrito (precios, promociones con el correo del invitado,
 * envío), comprueba que el cliente vio ese total, y crea el pedido `pending_payment` con todo
 * congelado reservando los canjes y convirtiendo el carrito en la misma transacción. El cobro
 * (Culqi) y la reserva de stock en el ERP llegan con `payments` y la fase 3.
 */
@CommandHandler(PlaceOrderCommand)
export class PlaceOrderHandler implements ICommandHandler<
  PlaceOrderCommand,
  Result<OrderProps, DomainError>
> {
  constructor(
    @Inject(CHECKOUT_CARTS) private readonly carts: CheckoutCarts,
    @Inject(CHECKOUT_DIRECTORY) private readonly directory: CheckoutDirectory,
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
    @Inject(UBIGEO_DIRECTORY) private readonly ubigeos: UbigeoDirectory,
    @Inject(STORE_POLICIES) private readonly policies: StorePolicies,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ identity, request, client }: PlaceOrderCommand): Promise<Result<OrderProps, DomainError>> {
    const now = this.clock.now();
    if (!request.acceptTerms) {
      return err(
        DomainError.validation(
          'checkout.terms_required',
          'Debes aceptar los términos y condiciones y la política de privacidad',
        ),
      );
    }

    // 1. Quién compra.
    const customerId = identity.kind === 'customer' ? identity.customerId : null;
    const profile = customerId === null ? null : await this.directory.customer(customerId);
    if (customerId !== null && profile === null) {
      return err(DomainError.notFound('checkout.customer_not_found', 'No encontramos tu cuenta'));
    }
    let email: string;
    if (profile !== null) {
      email = profile.email;
    } else {
      const given = EmailAddress.create(request.contact.email ?? '');
      if (!given.ok) {
        return err(
          DomainError.validation('checkout.email_required', 'Escribe tu correo para enviarte el pedido'),
        );
      }
      email = given.value.value;
    }

    // 2. Dirección de entrega (copia).
    const address = await this.resolveAddress(customerId, request.shippingAddress);
    if (!address.ok) return address;

    // 3. Recalcular el carrito.
    const snapshot = await this.carts.load(identity, profile === null ? email : null, now);
    if (snapshot === null || snapshot.view.lines.length === 0) {
      return rule('checkout.cart_empty', 'Tu carrito está vacío');
    }
    const { view } = snapshot;
    if (!view.checkoutReady) {
      return rule(
        'checkout.cart_not_ready',
        'Revisa tu carrito: hay productos que no se pueden comprar así',
        {
          lines: view.lines
            .filter((line) => line.issues.some((issue) => issue.code !== 'price_changed'))
            .map((line) => ({ lineId: line.id, issues: line.issues.map((issue) => issue.code) })),
        },
      );
    }
    const shipping = view.shipping;
    if (shipping === null) {
      return rule('checkout.shipping_required', 'Elige el distrito de entrega para calcular el envío');
    }
    if (shipping.ubigeo.code !== address.value.ubigeoCode) {
      return rule(
        'checkout.address_mismatch',
        'La dirección está en otro distrito que el envío elegido: actualiza el envío del carrito',
        { shippingUbigeo: shipping.ubigeo.code, addressUbigeo: address.value.ubigeoCode },
      );
    }
    const option = shipping.options.find((candidate) => candidate.methodId === shipping.selectedMethodId);
    if (option === undefined) {
      return rule('checkout.shipping_unavailable', 'No hacemos envíos a ese distrito por ahora');
    }
    if (view.totals.totalCents !== request.expectedTotalCents) {
      return err(
        DomainError.conflict(
          'checkout.total_changed',
          'El total de tu pedido cambió (precios, promociones o envío): revísalo antes de confirmar',
          { expectedTotalCents: request.expectedTotalCents, totalCents: view.totals.totalCents },
        ),
      );
    }

    // 4. Textos legales aceptados (versión vigente) y número del pedido.
    const [termsVersionId, privacyVersionId, paymentWindowMinutes, number] = await Promise.all([
      this.directory.currentLegalVersion('terms', now),
      this.directory.currentLegalVersion('privacy', now),
      this.policies.paymentWindowMinutes(now),
      this.orders.nextNumber(),
    ]);

    const fullName = profile === null ? null : `${profile.firstName} ${profile.lastName}`;
    const placed = Order.place({
      id: this.ids.next(),
      number,
      customerId,
      cartId: snapshot.cartId,
      contact: {
        email,
        phone: request.contact.phone ?? profile?.phone ?? address.value.phone,
        name: request.contact.name ?? fullName ?? address.value.recipientName,
      },
      lines: checkoutLines(view),
      promotions: checkoutPromotions(view, option.promotionId, option.discountCents),
      shipping: {
        methodId: option.methodId,
        methodCode: option.methodCode,
        methodName: option.name,
        zoneCode: shipping.zoneCode,
        priceCents: option.priceCents,
        discountCents: option.discountCents,
        estimatedFrom: option.delivery.from,
        estimatedTo: option.delivery.to,
      },
      shippingAddress: address.value,
      invoice: request.invoice,
      igvRateBasisPoints: view.igvRateBasisPoints,
      termsVersionId,
      privacyVersionId,
      customerNote: request.customerNote,
      client,
      now,
      paymentWindowMinutes,
      nextId: () => this.ids.next(),
    });
    if (!placed.ok) return placed;
    const order = placed.value;
    if (order.totals.totalCents !== view.totals.totalCents) {
      // No debería pasar (mismas cifras que el carrito): mejor no crear un pedido con otro total.
      return err(
        DomainError.conflict(
          'checkout.total_changed',
          'El total de tu pedido cambió: revísalo antes de confirmar',
          {
            expectedTotalCents: request.expectedTotalCents,
            totalCents: order.totals.totalCents,
          },
        ),
      );
    }

    // 5. Guardar, reservar canjes y convertir el carrito, todo o nada.
    const outcome = await this.orders.place(order, {
      id: snapshot.cartId,
      expectedVersion: snapshot.cartVersion,
    });
    switch (outcome.kind) {
      case 'placed':
        return ok(order.snapshot());
      case 'cart_changed':
        return err(
          DomainError.conflict('checkout.cart_changed', 'Tu carrito cambió mientras confirmabas: revísalo'),
        );
      case 'promotion_unavailable':
        return err(
          DomainError.conflict(
            'checkout.promotion_unavailable',
            'Una promoción de tu carrito se agotó mientras confirmabas: revisa el nuevo total',
            { promotionId: outcome.promotionId, couponCode: outcome.couponCode },
          ),
        );
    }
  }

  private async resolveAddress(
    customerId: string | null,
    choice: ShippingAddressChoice,
  ): Promise<Result<OrderAddressProps, DomainError>> {
    let input: Omit<AddressInput, 'label'>;
    if (choice.kind === 'saved') {
      const saved =
        customerId === null ? null : await this.directory.savedAddress(customerId, choice.addressId);
      if (saved === null) {
        return err(DomainError.notFound('checkout.address_not_found', 'No encontramos esa dirección'));
      }
      input = saved;
    } else {
      const valid = validateAddress({ ...choice.address, label: null });
      if (!valid.ok) return valid;
      input = valid.value;
    }
    const place = await this.ubigeos.find(input.ubigeoCode);
    if (place === null) {
      return err(
        DomainError.validation(
          'checkout.ubigeo_not_found',
          'El distrito no existe en el catálogo de Ubigeo',
          {
            ubigeoCode: input.ubigeoCode,
          },
        ),
      );
    }
    return ok({
      recipientName: input.recipientName,
      phone: input.phone,
      ubigeoCode: place.code,
      department: place.department,
      province: place.province,
      district: place.district,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2,
      reference: input.reference,
      latitude: input.latitude,
      longitude: input.longitude,
    });
  }
}

function classes(view: CartView): Map<string, PromotionClass> {
  return new Map(view.promotions.map((promotion) => [promotion.promotionId, promotion.promotionClass]));
}

/** Líneas listas para comprar (el checkout ya exigió `checkoutReady`: todas con precio). */
function checkoutLines(view: CartView): CheckoutLine[] {
  const classOf = classes(view);
  return view.lines.flatMap((line) =>
    line.unitPriceCents === null || line.sku === null || line.title === null || line.taxCategory === null
      ? []
      : [
          {
            variantId: line.variantId,
            productId: line.productId,
            sku: line.sku,
            productTitle: line.title,
            variantTitle: line.variantTitle,
            options: line.options,
            imageUrl: line.imageUrl,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            taxCategory: line.taxCategory,
            isGift: line.isGift,
            discounts: line.discounts.map((discount) => ({
              promotionId: discount.promotionId,
              promotionClass: classOf.get(discount.promotionId) ?? 'product',
              name: discount.name,
              couponCode: discount.couponCode,
              amountCents: discount.amountCents,
            })),
          },
        ],
  );
}

/** Lo aplicado; la de envío cuenta solo si es la del método elegido, con su descuento real. */
function checkoutPromotions(
  view: CartView,
  shippingPromotionId: string | null,
  shippingDiscountCents: number,
): CheckoutPromotion[] {
  return view.promotions.flatMap((promotion) => {
    if (promotion.promotionClass !== 'shipping') return [{ ...promotion }];
    return promotion.promotionId === shippingPromotionId
      ? [{ ...promotion, discountCents: shippingDiscountCents }]
      : [];
  });
}
