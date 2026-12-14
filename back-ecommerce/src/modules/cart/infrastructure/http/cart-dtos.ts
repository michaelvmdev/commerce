import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsUUID, Max, Min } from 'class-validator';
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

export class CartLineParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() lineId!: string;
}

class QuantityRulesDto {
  @ApiProperty() min!: number;
  @ApiProperty({ nullable: true, type: Number }) max!: number | null;
  @ApiProperty() step!: number;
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
      addedAt: view.addedAt.toISOString(),
      issues: view.issues.map((issue) => ({ ...issue })),
    };
  }
}

class CartTotalsDto {
  @ApiProperty({ description: 'Unidades que se pueden comprar' }) itemCount!: number;
  @ApiProperty() subtotalCents!: number;
  @ApiProperty({ description: 'Promociones y cupones (próximamente)' }) discountCents!: number;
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
  @ApiProperty({ example: 1800, description: 'Tasa del IGV en puntos básicos' }) igvRateBasisPoints!: number;
  @ApiProperty({ description: 'Tiene líneas y ninguna con un aviso bloqueante' }) checkoutReady!: boolean;

  static from(view: CartView): CartResponseDto {
    return {
      id: view.id,
      currency: view.currency,
      lines: view.lines.map((line) => CartLineDto.from(line)),
      savedForLater: view.savedForLater.map((line) => CartLineDto.from(line)),
      totals: { ...view.totals },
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
