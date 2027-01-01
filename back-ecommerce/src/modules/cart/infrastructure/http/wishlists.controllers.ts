import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';

import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { Public } from '../../../../shared/infrastructure/auth/staff-auth';
import { CurrentCustomer, CustomerAuth } from '../../../customers/infrastructure/http/customer-auth';
import { type VerifiedCustomer } from '../../../customers/infrastructure/security/customer-security';
import {
  ChangeWishlistsCommand,
  GetSharedWishlistQuery,
  GetWishlistQuery,
  ListWishlistsQuery,
  type SavedVariants,
  SavedWishlistVariantsQuery,
  type SharedWishlistView,
  type WishlistChangeResult,
  type WishlistDetail,
  type WishlistOperation,
  type WishlistSummary,
} from '../../application/wishlists';
import {
  AddWishlistItemRequestDto,
  MoveWishlistItemRequestDto,
  SavedWishlistVariantsDto,
  SavedWishlistVariantsQueryDto,
  SharedWishlistDto,
  SharedWishlistParamsDto,
  WishlistChangeResponseDto,
  WishlistDetailDto,
  WishlistItemParamsDto,
  WishlistNameRequestDto,
  WishlistParamsDto,
  WishlistSummaryDto,
} from './wishlist-dtos';

/**
 * Listas de deseos del cliente (doc 02 §7): varias, una predeterminada que no se borra,
 * compartibles por enlace, con el precio de cuando se guardó cada producto.
 */
@ApiTags('clientes · listas de deseos')
@CustomerAuth()
@Controller('customers/me/wishlists')
export class CustomerWishlistsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: [WishlistSummaryDto], description: 'La predeterminada primero' })
  async list(@CurrentCustomer() customer: VerifiedCustomer): Promise<WishlistSummaryDto[]> {
    const views = unwrapOrThrow(
      await this.queries.execute<ListWishlistsQuery, Result<WishlistSummary[], DomainError>>(
        new ListWishlistsQuery(customer.customerId),
      ),
    );
    return views.map((view) => WishlistSummaryDto.from(view));
  }

  @Post()
  @ApiCreatedResponse({
    type: WishlistChangeResponseDto,
    description: 'Hasta 10 listas, sin nombres repetidos',
  })
  create(@CurrentCustomer() customer: VerifiedCustomer, @Body() body: WishlistNameRequestDto) {
    return this.change(customer, { kind: 'create', name: body.name });
  }

  @Get('saved')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({
    type: SavedWishlistVariantsDto,
    description: 'En qué listas están las variantes de un producto',
  })
  async saved(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Query() query: SavedWishlistVariantsQueryDto,
  ): Promise<SavedWishlistVariantsDto> {
    return SavedWishlistVariantsDto.from(
      unwrapOrThrow(
        await this.queries.execute<SavedWishlistVariantsQuery, Result<SavedVariants, DomainError>>(
          new SavedWishlistVariantsQuery(customer.customerId, query.variantIds),
        ),
      ),
    );
  }

  @Post('items')
  @HttpCode(200)
  @ApiOkResponse({
    type: WishlistChangeResponseDto,
    description: 'Guarda una variante (repetirla no la duplica); sin lista, va a la predeterminada',
  })
  addItem(@CurrentCustomer() customer: VerifiedCustomer, @Body() body: AddWishlistItemRequestDto) {
    return this.change(customer, {
      kind: 'add_item',
      wishlistId: body.wishlistId ?? null,
      variantId: body.variantId,
    });
  }

  @Get(':wishlistId')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: WishlistDetailDto })
  async detail(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() { wishlistId }: WishlistParamsDto,
  ): Promise<WishlistDetailDto> {
    return WishlistDetailDto.fromDetail(
      unwrapOrThrow(
        await this.queries.execute<GetWishlistQuery, Result<WishlistDetail, DomainError>>(
          new GetWishlistQuery(customer.customerId, wishlistId),
        ),
      ),
    );
  }

  @Patch(':wishlistId')
  @ApiOkResponse({ type: WishlistChangeResponseDto })
  rename(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() { wishlistId }: WishlistParamsDto,
    @Body() body: WishlistNameRequestDto,
  ) {
    return this.change(customer, { kind: 'rename', wishlistId, name: body.name });
  }

  @Delete(':wishlistId')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Borra la lista con lo que tenga; la predeterminada no se borra' })
  async remove(@CurrentCustomer() customer: VerifiedCustomer, @Param() { wishlistId }: WishlistParamsDto) {
    await this.change(customer, { kind: 'remove', wishlistId });
  }

  @Post(':wishlistId/share')
  @HttpCode(200)
  @ApiOkResponse({
    type: WishlistChangeResponseDto,
    description: 'Activa el enlace (si ya estaba, el mismo)',
  })
  share(@CurrentCustomer() customer: VerifiedCustomer, @Param() { wishlistId }: WishlistParamsDto) {
    return this.change(customer, { kind: 'share', wishlistId });
  }

  @Delete(':wishlistId/share')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Deja de compartir: el enlace anterior ya no funciona' })
  async unshare(@CurrentCustomer() customer: VerifiedCustomer, @Param() { wishlistId }: WishlistParamsDto) {
    await this.change(customer, { kind: 'unshare', wishlistId });
  }

  @Delete(':wishlistId/items/:variantId')
  @HttpCode(204)
  @ApiNoContentResponse()
  async removeItem(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() { wishlistId, variantId }: WishlistItemParamsDto,
  ) {
    await this.change(customer, { kind: 'remove_item', wishlistId, variantId });
  }

  @Post(':wishlistId/items/:variantId/move')
  @HttpCode(200)
  @ApiOkResponse({
    type: WishlistChangeResponseDto,
    description: 'Pasa el producto a otra lista con su precio guardado',
  })
  moveItem(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() { wishlistId, variantId }: WishlistItemParamsDto,
    @Body() body: MoveWishlistItemRequestDto,
  ) {
    return this.change(customer, {
      kind: 'move_item',
      wishlistId,
      variantId,
      targetWishlistId: body.targetWishlistId,
    });
  }

  private async change(
    customer: VerifiedCustomer,
    operation: WishlistOperation,
  ): Promise<WishlistChangeResponseDto> {
    return WishlistChangeResponseDto.from(
      unwrapOrThrow(
        await this.commands.execute<ChangeWishlistsCommand, Result<WishlistChangeResult, DomainError>>(
          new ChangeWishlistsCommand(customer.customerId, operation),
        ),
      ),
    );
  }
}

/** Lista compartida por enlace: sin datos de quien la armó, solo productos publicados. */
@ApiTags('tienda · listas de deseos')
@Public()
@Controller('store/wishlists')
export class SharedWishlistsController {
  constructor(private readonly queries: QueryBus) {}

  @Get('shared/:shareToken')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: SharedWishlistDto })
  async shared(@Param() { shareToken }: SharedWishlistParamsDto): Promise<SharedWishlistDto> {
    return SharedWishlistDto.from(
      unwrapOrThrow(
        await this.queries.execute<GetSharedWishlistQuery, Result<SharedWishlistView, DomainError>>(
          new GetSharedWishlistQuery(shareToken),
        ),
      ),
    );
  }
}
