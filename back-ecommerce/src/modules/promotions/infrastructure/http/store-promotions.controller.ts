import { Controller, Get, Header, Param } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiNotFoundResponse, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';

import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { GetStorePromotionQuery, ListStorePromotionsQuery } from '../../application/store-promotions';
import { type PublicPromotion } from '../../domain/public-promotion';

const STORE_CACHE = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';

class StorePromotionParamsDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() promotionId!: string;
}

class PromotionTermsDto {
  @ApiProperty({ example: 'promo_cyber_polos' }) documentCode!: string;
  @ApiProperty({ example: 'Términos y condiciones del 3x2 en polos' }) title!: string;
  @ApiProperty({ example: 2 }) versionNumber!: number;
}

class PromotionTierDto {
  @ApiProperty({ example: 20000 }) minSubtotalCents!: number;
  @ApiProperty({ nullable: true, type: Number }) amountCents!: number | null;
  @ApiProperty({ nullable: true, type: Number, example: 10 }) percent!: number | null;
}

export class StorePromotionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: '3x2 en polos' }) name!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ enum: ['product', 'order', 'shipping'] }) promotionClass!: string;
  @ApiProperty({ enum: ['automatic', 'coupon'] }) trigger!: string;
  @ApiProperty({ example: '3x2', description: 'El beneficio en una frase' }) benefit!: string;
  @ApiProperty({ enum: ['active', 'upcoming', 'paused', 'ended'] }) status!: string;
  @ApiProperty({ type: String, format: 'date-time' }) startsAt!: Date;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) endsAt!: Date | null;
  @ApiProperty({ nullable: true, type: Number, description: 'DL 1044: unidades mínimas disponibles' })
  minimumUnitsAvailable!: number | null;
  @ApiProperty({ enum: ['all', 'any'] }) conditionLogic!: string;
  @ApiProperty({ nullable: true, type: Number }) minimumSubtotalCents!: number | null;
  @ApiProperty({ nullable: true, type: Number }) minimumQuantity!: number | null;
  @ApiProperty({ type: [PromotionTierDto] }) tiers!: PromotionTierDto[];
  @ApiProperty() requiresAccount!: boolean;
  @ApiProperty() firstOrderOnly!: boolean;
  @ApiProperty({ description: 'Solo para ciertos clientes (lista cerrada o segmentos)' })
  restrictedAudience!: boolean;
  @ApiProperty({ description: 'Solo para envíos a ciertas zonas' }) restrictedDestinations!: boolean;
  @ApiProperty({ type: [String] }) shippingMethodCodes!: string[];
  @ApiProperty({ nullable: true, type: Number }) usageLimitPerCustomer!: number | null;
  @ApiProperty({ nullable: true, type: Number }) maxApplicationsPerOrder!: number | null;
  @ApiProperty({ nullable: true, type: Number }) maxDiscountCents!: number | null;
  @ApiProperty() excludeDiscountedItems!: boolean;
  @ApiProperty({ description: 'Solo ciertos productos (los detalla el T&C)' })
  appliesToSelectedProducts!: boolean;
  @ApiProperty() exclusive!: boolean;
  @ApiProperty() combinesWithProduct!: boolean;
  @ApiProperty() combinesWithOrder!: boolean;
  @ApiProperty({ nullable: true, type: PromotionTermsDto }) terms!: PromotionTermsDto | null;
}

/**
 * Promociones en la tienda (doc 03 §10, DL 1044): las que se anuncian y la ficha de cada una con
 * su duración, unidades mínimas, condiciones y la versión publicada de sus T&C.
 */
@ApiTags('tienda · promociones')
@Public()
@Controller('store/promotions')
export class StorePromotionsController {
  constructor(private readonly queries: QueryBus) {}

  @Get()
  @Header('Cache-Control', STORE_CACHE)
  @ApiOkResponse({
    type: [StorePromotionDto],
    description: 'Automáticas vigentes para cualquier cliente; las que terminan antes primero',
  })
  list(): Promise<PublicPromotion[]> {
    return this.queries.execute(new ListStorePromotionsQuery());
  }

  @Get(':promotionId')
  @Header('Cache-Control', STORE_CACHE)
  @ApiOkResponse({
    type: StorePromotionDto,
    description: 'Ficha de una promoción que llegó a activarse (también por cupón, pausada o vencida)',
  })
  @ApiNotFoundResponse({ description: '`promotions.not_found`: no existe, nunca se activó o es del sistema' })
  async detail(@Param() { promotionId }: StorePromotionParamsDto): Promise<PublicPromotion> {
    return unwrapOrThrow(
      await this.queries.execute<GetStorePromotionQuery, Result<PublicPromotion, DomainError>>(
        new GetStorePromotionQuery(promotionId),
      ),
    );
  }
}
