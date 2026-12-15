import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { type CartLineView, type CartMutation, type CartView } from '../../application/cart-access';
import { type MergeResult } from '../../application/commands';

export class AddCartItemRequestDto {
  @ApiProperty({ format: 'uuid', description: 'Variante (SKU) a agregar' }) @IsUUID() variantId!: string;
  @ApiProperty({ example: 1, minimum: 1 }) @IsInt() @Min(1) @Max(1_000) quantity!: number;
}

export class SetLineQuantityRequestDto {
  @ApiProperty({ example: 2, minimum: 0, description: '0 quita la línea' })
  @IsInt()
  @Min(0)
  @Max(1_000)
  quantity!: number;
}

export class ApplyCouponRequestDto {
  @ApiProperty({ example: 'VERANO20', description: 'Se normaliza: mayúsculas, sin espacios ni guiones' })
  @IsString()
  @MaxLength(60)
  code!: string;
}

export class ChooseShippingRequestDto {
  @ApiProperty({ example: '150122', description: 'Ubigeo del distrito de entrega (6 dígitos)' })
  @Matches(/^\d{6}$/)
  ubigeoCode!: string;
  @ApiPropertyOptional({
    nullable: true,
    example: 'standard',
    description: 'Método elegido; sin él, el más barato (con su promoción)',
  })
  @IsOptional()
  @ValidateIf((_o: object, value: unknown) => value !== null)
  @IsString()
  @MaxLength(40)
  methodCode?: string | null;
}

export class CartCouponParamsDto {
  @ApiProperty({ example: 'VERANO20' }) @IsString() @MaxLength(60) code!: string;
}

export class CartLineParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() lineId!: string;
}

class QuantityRulesDto {
  @ApiProperty() min!: number;
  @ApiProperty({ nullable: true, type: Number }) max!: number | null;
  @ApiProperty() step!: number;
}

class LineDiscountDto {
  @ApiProperty({ format: 'uuid' }) promotionId!: string;
  @ApiProperty({ example: '3x2 en polos' }) name!: string;
  @ApiProperty({ nullable: true, type: String }) couponCode!: string | null;
  @ApiProperty({ description: 'Parte del descuento prorrateada a esta línea' }) amountCents!: number;
}

class AppliedPromotionDto {
  @ApiProperty({ format: 'uuid' }) promotionId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['product', 'order', 'shipping'] }) promotionClass!: 'product' | 'order' | 'shipping';
  @ApiProperty({ nullable: true, type: String }) couponCode!: string | null;
  @ApiProperty() discountCents!: number;
}

class CouponOutcomeDto {
  @ApiProperty({ example: 'VERANO20' }) code!: string;
  @ApiProperty({
    enum: ['applied', 'not_applied', 'invalid'],
    description: '`not_applied`: válido pero hoy no da descuento (se conserva por si el carrito cambia)',
  })
  status!: string;
  @ApiProperty({ nullable: true, type: String, example: 'promotions.minimum_not_reached' }) reason!:
    string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Requiere una compra mínima de S/ 150.00 (te faltan S/ 32.40)',
  })
  message!: string | null;
  @ApiProperty({ nullable: true, type: Object }) details!: Record<string, unknown> | null;
}

class PromotionHintDto {
  @ApiProperty({ format: 'uuid' }) promotionId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() missingCents!: number;
  @ApiProperty({ example: 'Te faltan S/ 23.10 para obtener Envío gratis' }) message!: string;
}

class UbigeoPlaceDto {
  @ApiProperty({ example: '150122' }) code!: string;
  @ApiProperty({ example: 'LIMA' }) department!: string;
  @ApiProperty({ example: 'LIMA' }) province!: string;
  @ApiProperty({ example: 'MIRAFLORES' }) district!: string;
}

class DeliveryWindowDto {
  @ApiProperty({ example: '2026-12-16', description: 'Fecha de Lima' }) from!: string;
  @ApiProperty({ example: '2026-12-18' }) to!: string;
}

class ShippingOptionDto {
  @ApiProperty({ format: 'uuid' }) methodId!: string;
  @ApiProperty({ example: 'standard' }) methodCode!: string;
  @ApiProperty({ example: 'Envío a domicilio' }) name!: string;
  @ApiProperty({ example: 'home_delivery' }) kind!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ description: 'Con IGV, antes de promociones' }) priceCents!: number;
  @ApiProperty() discountCents!: number;
  @ApiProperty() finalPriceCents!: number;
  @ApiProperty({ type: DeliveryWindowDto, description: 'Entrega estimada en días hábiles' })
  delivery!: DeliveryWindowDto;
  @ApiProperty({ nullable: true, type: String, description: 'Promoción de envío que lo descuenta' })
  promotionId!: string | null;
  @ApiProperty({ nullable: true, type: String }) couponCode!: string | null;
}

class CartShippingDto {
  @ApiProperty({ type: UbigeoPlaceDto }) ubigeo!: UbigeoPlaceDto;
  @ApiProperty({ description: 'Alguna zona de envío cubre el distrito' }) covered!: boolean;
  @ApiProperty({ nullable: true, type: String, description: 'Zona que cubre el distrito' })
  zoneCode!: string | null;
  @ApiProperty({ type: [ShippingOptionDto] }) options!: ShippingOptionDto[];
  @ApiProperty({ nullable: true, type: String, description: 'El elegido o, si no, el más barato' })
  selectedMethodId!: string | null;
}

class CartOptionDto {
  @ApiProperty({ example: 'Talla' }) name!: string;
  @ApiProperty({ example: 'M' }) value!: string;
}

class LineIssueDto {
  @ApiProperty({
    enum: [
      'unavailable',
      'price_changed',
      'quantity_below_min',
      'quantity_above_max',
      'quantity_step',
      'insufficient_stock',
    ],
  })
  code!: string;
  @ApiPropertyOptional({ description: 'price_changed: precio que vio el cliente' }) previousCents?: number;
  @ApiPropertyOptional({ description: 'price_changed: precio vigente' }) currentCents?: number;
  @ApiPropertyOptional() min?: number;
  @ApiPropertyOptional() max?: number;
  @ApiPropertyOptional() step?: number;
  @ApiPropertyOptional({ description: 'insufficient_stock: unidades disponibles' }) available?: number;
}

export class CartLineDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) variantId!: string;
  @ApiProperty({ nullable: true, type: String }) productId!: string | null;
  @ApiProperty({ nullable: true, type: String }) sku!: string | null;
  @ApiProperty({ nullable: true, type: String }) title!: string | null;
  @ApiProperty({ nullable: true, type: String }) variantTitle!: string | null;
  @ApiProperty({ nullable: true, type: String }) slug!: string | null;
  @ApiProperty({ nullable: true, type: String }) imageUrl!: string | null;
  @ApiProperty({ type: [CartOptionDto] }) options!: CartOptionDto[];
  @ApiProperty() quantity!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'Precio vigente con IGV (céntimos)' })
  unitPriceCents!: number | null;
  @ApiProperty({ nullable: true, type: Number }) compareAtPriceCents!: number | null;
  @ApiProperty({ nullable: true, type: Number }) lineTotalCents!: number | null;
  @ApiProperty({ description: 'Descuentos de promociones prorrateados a la línea' }) discountCents!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'Total de la línea − descuento' })
  netTotalCents!: number | null;
  @ApiProperty({ type: [LineDiscountDto] }) discounts!: LineDiscountDto[];
  @ApiProperty({ nullable: true, enum: ['gravado', 'exonerado', 'inafecto'] }) taxCategory!: string | null;
  @ApiProperty({ nullable: true, type: QuantityRulesDto }) quantityRules!: QuantityRulesDto | null;
  @ApiProperty() isGift!: boolean;
  @ApiProperty() addedAt!: string;
  @ApiProperty({ type: [LineIssueDto] }) issues!: LineIssueDto[];

  static from(view: CartLineView): CartLineDto {
    return {
      ...view,
      options: [...view.options],
      quantityRules: view.quantityRules === null ? null : { ...view.quantityRules },
      discounts: view.discounts.map((discount) => ({ ...discount })),
      addedAt: view.addedAt.toISOString(),
      issues: view.issues.map((issue) => ({ ...issue })),
    };
  }
}

class CartTotalsDto {
  @ApiProperty({ description: 'Unidades que se pueden comprar' }) itemCount!: number;
  @ApiProperty() subtotalCents!: number;
  @ApiProperty({ description: 'Promociones y cupones' }) discountCents!: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Envío del método elegido, ya con su promoción; null sin destino o sin cobertura',
  })
  shippingCents!: number | null;
  @ApiProperty() totalCents!: number;
  @ApiProperty({ description: 'Base imponible de lo gravado' }) taxableCents!: number;
  @ApiProperty() igvCents!: number;
  @ApiProperty() exoneratedCents!: number;
  @ApiProperty() unaffectedCents!: number;
}

export class CartResponseDto {
  @ApiProperty({ nullable: true, type: String, description: 'null mientras no exista el carrito' })
  id!: string | null;
  @ApiProperty({ example: 'PEN' }) currency!: 'PEN';
  @ApiProperty({ type: [CartLineDto] }) lines!: CartLineDto[];
  @ApiProperty({ type: [CartLineDto] }) savedForLater!: CartLineDto[];
  @ApiProperty({ type: CartTotalsDto }) totals!: CartTotalsDto;
  @ApiProperty({ type: [AppliedPromotionDto], description: 'Qué se aplicó y cuánto' })
  promotions!: AppliedPromotionDto[];
  @ApiProperty({ type: [CouponOutcomeDto], description: 'Códigos ingresados con su estado' })
  coupons!: CouponOutcomeDto[];
  @ApiProperty({ type: [PromotionHintDto], description: '«Te faltan S/ … para …»' })
  promotionHints!: PromotionHintDto[];
  @ApiProperty({ type: CartShippingDto, nullable: true, description: 'Destino elegido y métodos cotizados' })
  shipping!: CartShippingDto | null;
  @ApiProperty({ example: 1800, description: 'Tasa del IGV en puntos básicos' }) igvRateBasisPoints!: number;
  @ApiProperty({ description: 'Tiene líneas y ninguna con un aviso bloqueante' }) checkoutReady!: boolean;

  static from(view: CartView): CartResponseDto {
    return {
      id: view.id,
      currency: view.currency,
      lines: view.lines.map((line) => CartLineDto.from(line)),
      savedForLater: view.savedForLater.map((line) => CartLineDto.from(line)),
      totals: { ...view.totals },
      promotions: view.promotions.map((promotion) => ({ ...promotion })),
      coupons: view.coupons.map((coupon) => ({
        ...coupon,
        details: coupon.details === null ? null : { ...coupon.details },
      })),
      promotionHints: view.promotionHints.map((hint) => ({ ...hint })),
      shipping:
        view.shipping === null
          ? null
          : {
              ubigeo: { ...view.shipping.ubigeo },
              covered: view.shipping.covered,
              zoneCode: view.shipping.zoneCode,
              options: view.shipping.options.map((option) => ({
                ...option,
                delivery: { ...option.delivery },
              })),
              selectedMethodId: view.shipping.selectedMethodId,
            },
      igvRateBasisPoints: view.igvRateBasisPoints,
      checkoutReady: view.checkoutReady,
    };
  }
}

export class CartMutationResponseDto {
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Token del carrito de invitado: solo cuando se creó en esta petición (el BFF lo guarda en su cookie)',
  })
  cartToken!: string | null;
  @ApiProperty({ type: CartResponseDto }) cart!: CartResponseDto;

  static from(mutation: CartMutation): CartMutationResponseDto {
    return { cartToken: mutation.cartToken, cart: CartResponseDto.from(mutation.cart) };
  }
}

class MergeReportDto {
  @ApiProperty({ type: [String], description: 'Variantes que quedaron en el máximo permitido' })
  cappedVariantIds!: string[];
  @ApiProperty({ type: [String], description: 'Variantes que no entraron (carrito lleno)' })
  skippedVariantIds!: string[];
}

export class CartMergeResponseDto {
  @ApiProperty({ type: CartResponseDto }) cart!: CartResponseDto;
  @ApiProperty({ type: MergeReportDto }) merge!: MergeReportDto;

  static from(result: MergeResult): CartMergeResponseDto {
    return {
      cart: CartResponseDto.from(result.cart),
      merge: {
        cappedVariantIds: [...result.merge.cappedVariantIds],
        skippedVariantIds: [...result.merge.skippedVariantIds],
      },
    };
  }
}
