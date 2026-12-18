import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiExcludeController,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { DomainError, type Result } from '@commerce/kernel';
import { AppConfig } from '../../../../config/app-config';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { DomainErrorException, unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  CurrentCustomer,
  CustomerAuth,
  MaybeCustomer,
  OptionalCustomerAuth,
} from '../../../customers/infrastructure/http/customer-auth';
import { type VerifiedCustomer } from '../../../customers/infrastructure/security/customer-security';
import { type CartIdentity, type CartMutation, type CartView } from '../../application/cart-access';
import {
  AddCartItemCommand,
  type CartLineOperation,
  ChangeCartLineCommand,
  ClearCartCommand,
  GetCartQuery,
  MergeGuestCartCommand,
  type MergeResult,
  PurgeGuestCartsCommand,
} from '../../application/commands';
import { ApplyCartCouponCommand, RemoveCartCouponCommand } from '../../application/coupons';
import { ChooseCartShippingCommand, ClearCartShippingCommand } from '../../application/shipping';
import {
  AddCartItemRequestDto,
  ApplyCouponRequestDto,
  CartCouponParamsDto,
  CartLineParamsDto,
  ChooseShippingRequestDto,
  CartMergeResponseDto,
  CartMutationResponseDto,
  CartResponseDto,
  SetLineQuantityRequestDto,
} from './cart-dtos';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';

/** Cabecera con el token del carrito de invitado (el BFF lo guarda en una cookie `httpOnly`). */
export const CART_TOKEN_HEADER = 'x-cart-token';

function identityOf(customer: VerifiedCustomer | null, token: string | undefined): CartIdentity {
  return customer !== null
    ? { kind: 'customer', customerId: customer.customerId }
    : { kind: 'guest', token: token?.trim() || null };
}

/**
 * Carrito de la tienda (doc 02). Invitado: `X-Cart-Token` (el BFF lo recibe en `cartToken` la
 * primera vez); cliente: `Authorization: Bearer <JWT del cliente>`, que tiene prioridad. El
 * cliente solo envía SKU y cantidad: precios, IGV y totales se recalculan en cada respuesta.
 */
@ApiTags('store-cart')
@Controller('store/cart')
@OptionalCustomerAuth()
@ApiHeader({ name: 'X-Cart-Token', required: false, description: 'Token del carrito de invitado' })
export class StoreCartController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Carrito recalculado (vacío si todavía no hay uno)' })
  @ApiOkResponse({ type: CartResponseDto })
  async get(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartResponseDto> {
    const view = await this.queries.execute<GetCartQuery, CartView>(
      new GetCartQuery(identityOf(customer, token)),
    );
    return CartResponseDto.from(view);
  }

  @Post('items')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Agrega una variante (crea el carrito si no hay; suma si ya está)' })
  @ApiOkResponse({ type: CartMutationResponseDto })
  @ApiUnprocessableEntityResponse({
    description: 'No se vende, sin stock suficiente o la cantidad no cumple las reglas de la variante',
  })
  async add(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Body() body: AddCartItemRequestDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMutationResponseDto> {
    return this.mutate(new AddCartItemCommand(identityOf(customer, token), body.variantId, body.quantity));
  }

  @Patch('lines/:lineId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Cambia la cantidad de una línea (0 la quita)' })
  @ApiOkResponse({ type: CartMutationResponseDto })
  @ApiNotFoundResponse({ description: 'La línea no existe en el carrito' })
  setQuantity(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() { lineId }: CartLineParamsDto,
    @Body() body: SetLineQuantityRequestDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMutationResponseDto> {
    return this.change(customer, token, lineId, { kind: 'set_quantity', quantity: body.quantity });
  }

  @Delete('lines/:lineId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Quita una línea' })
  @ApiOkResponse({ type: CartMutationResponseDto })
  remove(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() { lineId }: CartLineParamsDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMutationResponseDto> {
    return this.change(customer, token, lineId, { kind: 'remove' });
  }

  @Post('lines/:lineId/save-for-later')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Guarda la línea para después (sale de los totales)' })
  @ApiOkResponse({ type: CartMutationResponseDto })
  saveForLater(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() { lineId }: CartLineParamsDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMutationResponseDto> {
    return this.change(customer, token, lineId, { kind: 'save_for_later' });
  }

  @Post('lines/:lineId/move-to-cart')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Devuelve al carrito una línea guardada (suma con tope si ya está)' })
  @ApiOkResponse({ type: CartMutationResponseDto })
  moveToCart(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() { lineId }: CartLineParamsDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMutationResponseDto> {
    return this.change(customer, token, lineId, { kind: 'move_to_cart' });
  }

  @Delete()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Vacía el carrito (conserva lo guardado para después)' })
  @ApiOkResponse({ type: CartMutationResponseDto })
  clear(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMutationResponseDto> {
    return this.mutate(new ClearCartCommand(identityOf(customer, token)));
  }

  @Post('coupons')
  @RateLimit(RATE_LIMITS.couponApply)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Ingresa un código de cupón',
    description:
      'Se valida (no se consume): 422 con el motivo si no se puede usar; si es válido pero hoy no da descuento (p. ej. falta el mínimo) se guarda y `coupons[]` dice por qué.',
  })
  @ApiOkResponse({ type: CartMutationResponseDto })
  applyCoupon(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Body() { code }: ApplyCouponRequestDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMutationResponseDto> {
    return this.mutate(new ApplyCartCouponCommand(identityOf(customer, token), code));
  }

  @Delete('coupons/:code')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Quita un código de cupón' })
  @ApiOkResponse({ type: CartMutationResponseDto })
  removeCoupon(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Param() { code }: CartCouponParamsDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMutationResponseDto> {
    return this.mutate(new RemoveCartCouponCommand(identityOf(customer, token), code));
  }

  @Put('shipping')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Elige el distrito de entrega (y opcionalmente el método) para cotizar el envío',
    description:
      'La vista trae `shipping` con los métodos, su precio, la promoción de envío que aplica y la fecha estimada; `totals.shippingCents` suma el método elegido (o el más barato). 422 `cart.ubigeo_not_found` o `cart.shipping_method_unavailable`.',
  })
  @ApiOkResponse({ type: CartMutationResponseDto })
  chooseShipping(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Body() { ubigeoCode, methodCode }: ChooseShippingRequestDto,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMutationResponseDto> {
    return this.mutate(
      new ChooseCartShippingCommand(identityOf(customer, token), ubigeoCode, methodCode ?? null),
    );
  }

  @Delete('shipping')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Olvida el destino de envío elegido' })
  @ApiOkResponse({ type: CartMutationResponseDto })
  clearShipping(
    @MaybeCustomer() customer: VerifiedCustomer | null,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMutationResponseDto> {
    return this.mutate(new ClearCartShippingCommand(identityOf(customer, token)));
  }

  @Post('merge')
  @HttpCode(200)
  @CustomerAuth()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Al iniciar sesión: fusiona el carrito del invitado (`X-Cart-Token`) con el del cliente',
    description:
      'Suma cantidades con tope (máximo y múltiplos de cada variante). Si el cliente no tenía carrito, adopta el del invitado. Después el BFF borra la cookie del invitado.',
  })
  @ApiOkResponse({ type: CartMergeResponseDto })
  @ApiConflictResponse({ description: 'Otra operación cambió el carrito al mismo tiempo' })
  async merge(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Headers(CART_TOKEN_HEADER) token?: string,
  ): Promise<CartMergeResponseDto> {
    const guestToken = token?.trim();
    if (!guestToken) {
      throw new DomainErrorException(
        DomainError.validation('cart.missing_token', 'Falta la cabecera X-Cart-Token del invitado'),
      );
    }
    const result = await this.commands.execute<MergeGuestCartCommand, Result<MergeResult, DomainError>>(
      new MergeGuestCartCommand(customer.customerId, guestToken),
    );
    return CartMergeResponseDto.from(unwrapOrThrow(result));
  }

  private change(
    customer: VerifiedCustomer | null,
    token: string | undefined,
    lineId: string,
    operation: CartLineOperation,
  ): Promise<CartMutationResponseDto> {
    return this.mutate(new ChangeCartLineCommand(identityOf(customer, token), lineId, operation));
  }

  private async mutate(command: object): Promise<CartMutationResponseDto> {
    const result = await this.commands.execute<object, Result<CartMutation, DomainError>>(command);
    return CartMutationResponseDto.from(unwrapOrThrow(result));
  }
}

/**
 * Purga de carritos de invitados vencidos (30 días, doc 17 §5) para **Vercel Cron**
 * (`vercel.json`), con `Authorization: Bearer $CRON_SECRET`. Sin secreto responde siempre 401.
 */
@ApiExcludeController()
@Controller('internal/carts')
export class CartMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('purge')
  async purge(@Headers('authorization') authorization?: string): Promise<{ deleted: number }> {
    const secret = this.config.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<PurgeGuestCartsCommand, { deleted: number }>(new PurgeGuestCartsCommand());
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
