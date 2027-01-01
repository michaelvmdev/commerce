import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateIf } from 'class-validator';

import {
  type SavedVariants,
  type SharedWishlistView,
  type WishlistChangeResult,
  type WishlistDetail,
  type WishlistSummary,
} from '../../application/wishlists';
import { type WishlistItemView, type WishlistProduct } from '../../domain/wishlist';

const nullable = (_o: object, value: unknown) => value !== null;

export class WishlistParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() wishlistId!: string;
}

export class WishlistItemParamsDto extends WishlistParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() variantId!: string;
}

export class SharedWishlistParamsDto {
  @ApiProperty({ example: 'kX2v9Qp…', description: 'Enlace de la lista compartida' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{32,40}$/)
  shareToken!: string;
}

export class WishlistNameRequestDto {
  @ApiProperty({ example: 'Regalos de Navidad', maxLength: 80 }) @IsString() @MaxLength(200) name!: string;
}

export class AddWishlistItemRequestDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() variantId!: string;
  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Lista a la que va; sin ella, la predeterminada (se crea «Mi lista» si no hay)',
  })
  @IsOptional()
  @ValidateIf(nullable)
  @IsUUID()
  wishlistId?: string | null;
}

export class MoveWishlistItemRequestDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() targetWishlistId!: string;
}

export class SavedWishlistVariantsQueryDto {
  @ApiProperty({
    example: 'uuid1,uuid2',
    description: 'Variantes del producto separadas por coma (hasta 100)',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id.length > 0)
      : value,
  )
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  variantIds!: string[];
}

class WishlistOptionDto {
  @ApiProperty({ example: 'Color' }) name!: string;
  @ApiProperty({ example: 'Rojo' }) value!: string;
}

class WishlistAvailabilityDto {
  @ApiProperty({ enum: ['in_stock', 'low_stock', 'out_of_stock', 'backorder', 'preorder'] })
  status!: string;
  @ApiProperty({ nullable: true, type: Number, description: 'Solo con `low_stock`' })
  remaining!: number | null;
}

export class WishlistProductDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ example: 'polo-basico' }) slug!: string;
  @ApiProperty({ description: 'Ficha publicada; si no, no se enlaza' }) published!: boolean;
  @ApiProperty({ example: 'Polo básico' }) productTitle!: string;
  @ApiProperty({ nullable: true, type: String, example: 'Rojo / M' }) variantTitle!: string | null;
  @ApiProperty({ type: [WishlistOptionDto] }) options!: WishlistOptionDto[];
  @ApiProperty({ nullable: true, type: String }) imageUrl!: string | null;
  @ApiProperty({ nullable: true, type: String }) imageAlt!: string | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Precio vigente con IGV, en céntimos' })
  priceCents!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Precio tachado' })
  compareAtPriceCents!: number | null;
  @ApiProperty({ type: WishlistAvailabilityDto }) availability!: WishlistAvailabilityDto;
  @ApiProperty({ description: 'Se puede agregar al carrito' }) purchasable!: boolean;

  static from(product: WishlistProduct): WishlistProductDto {
    const { variantId: _variantId, ...rest } = product;
    return { ...rest, options: [...rest.options], availability: { ...rest.availability } };
  }
}

export class WishlistItemDto {
  @ApiProperty({ format: 'uuid' }) variantId!: string;
  @ApiProperty() addedAt!: Date;
  @ApiProperty({ nullable: true, type: Number, description: 'Precio con IGV cuando se guardó' })
  priceAtAddCents!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Cuánto bajó desde que se guardó' })
  priceDropCents!: number | null;
  @ApiProperty({ type: WishlistProductDto }) product!: WishlistProductDto;

  static from(item: WishlistItemView): WishlistItemDto {
    return {
      variantId: item.variantId,
      addedAt: item.addedAt,
      priceAtAddCents: item.priceAtAddCents,
      priceDropCents: item.priceDropCents,
      product: WishlistProductDto.from(item.product!),
    };
  }
}

export class WishlistSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'Mi lista' }) name!: string;
  @ApiProperty({ description: 'La principal: no se borra' }) isDefault!: boolean;
  @ApiProperty({ nullable: true, type: String, description: 'Enlace para compartir; null = privada' })
  shareToken!: string | null;
  @ApiProperty() itemCount!: number;
  @ApiProperty({ type: [String], description: 'Hasta 4 imágenes de lo último guardado' })
  previewImageUrls!: string[];
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;

  static from(view: WishlistSummary): WishlistSummaryDto {
    return {
      id: view.id,
      name: view.name,
      isDefault: view.isDefault,
      shareToken: view.shareToken,
      itemCount: view.itemCount,
      previewImageUrls: [...view.previewImageUrls],
      createdAt: view.createdAt,
      updatedAt: view.updatedAt,
    };
  }
}

export class WishlistDetailDto extends WishlistSummaryDto {
  @ApiProperty({ type: [WishlistItemDto], description: 'Lo último guardado primero' })
  items!: WishlistItemDto[];

  static fromDetail(view: WishlistDetail): WishlistDetailDto {
    return { ...WishlistSummaryDto.from(view), items: view.items.map((item) => WishlistItemDto.from(item)) };
  }
}

export class SharedWishlistDto {
  @ApiProperty({ example: 'Regalos de Navidad' }) name!: string;
  @ApiProperty({ type: [WishlistItemDto], description: 'Solo productos publicados' })
  items!: WishlistItemDto[];

  static from(view: SharedWishlistView): SharedWishlistDto {
    return { name: view.name, items: view.items.map((item) => WishlistItemDto.from(item)) };
  }
}

export class WishlistChangeResponseDto {
  @ApiProperty({ format: 'uuid', description: 'La lista afectada (al mover, la de destino)' })
  wishlistId!: string;
  @ApiProperty({ nullable: true, type: Boolean, description: 'Al agregar: si era nuevo en la lista' })
  added!: boolean | null;
  @ApiProperty({ nullable: true, type: String, description: 'Al compartir: el enlace' })
  shareToken!: string | null;

  static from(result: WishlistChangeResult): WishlistChangeResponseDto {
    return { ...result };
  }
}

class WishlistRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() isDefault!: boolean;
}

class SavedVariantDto {
  @ApiProperty({ format: 'uuid' }) wishlistId!: string;
  @ApiProperty({ format: 'uuid' }) variantId!: string;
}

export class SavedWishlistVariantsDto {
  @ApiProperty({ type: [WishlistRefDto], description: 'Las listas del cliente, la predeterminada primero' })
  lists!: WishlistRefDto[];
  @ApiProperty({ type: [SavedVariantDto], description: 'En qué listas está cada variante pedida' })
  saved!: SavedVariantDto[];

  static from(view: SavedVariants): SavedWishlistVariantsDto {
    return { lists: view.lists.map((list) => ({ ...list })), saved: view.saved.map((s) => ({ ...s })) };
  }
}
