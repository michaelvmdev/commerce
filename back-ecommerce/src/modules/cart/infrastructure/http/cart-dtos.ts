import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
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
  @ApiProperty({ nullable: true, type: Number, description: 'Se cotiza en el checkout' })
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
