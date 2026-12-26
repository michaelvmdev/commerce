import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import {
  ApiCreatedResponse,
  ApiExcludeController,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { type DomainError, type Result } from '@commerce/kernel';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { PaginationQueryDto } from '../../../../shared/infrastructure/http/pagination';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import {
  CreateListingCommand,
  CreateMarketplaceAccountCommand,
  UpdateListingCommand,
  UpdateMarketplaceAccountCommand,
  type VersionRef,
} from '../../application/account-commands';
import {
  type AccountView,
  type ListingView,
  MARKETPLACES_READ_MODEL,
  type MarketplacesReadModel,
  type OrderSummaryView,
  type OrderView,
  type Page,
} from '../../application/ports';
import {
  CancelMarketplaceOrderCommand,
  type OrderOutcomeRef,
  RegisterMarketplaceOrderCommand,
  RetryMarketplaceOrderCommand,
  RunMarketplaceSyncCommand,
  type SyncReport,
} from '../../application/sync-commands';
import { LISTING_STATUSES, type ListingStatus, type SyncStatus } from '../../domain/listing';
import { ACCOUNT_LIMITS, MARKETPLACE_PROVIDERS } from '../../domain/marketplace-account';
import { type MarketplaceOrderStatus } from '../../domain/marketplace-order';

const READ = 'erp:marketplaces.read';
const MANAGE = 'erp:marketplaces.manage';
const SYNC_STATUSES: readonly SyncStatus[] = ['pending', 'synced', 'failed'];
const ORDER_STATUSES: readonly MarketplaceOrderStatus[] = ['received', 'imported', 'failed', 'cancelled'];

class AccountSettingsDto {
  @ApiProperty({ minLength: 2, maxLength: 120 }) @IsString() @MaxLength(120) name!: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({ default: 0, description: 'Unidades por SKU que no se publican' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(ACCOUNT_LIMITS.maxBuffer)
  stockBufferUnits?: number;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'Sin lista: la `DEFAULT`' })
  @IsOptional()
  @IsUUID()
  priceListId?: string | null;

  @ApiPropertyOptional({ default: 15, description: 'Días en que debería liquidar un pedido entregado' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(ACCOUNT_LIMITS.maxSettlementDays)
  settlementDays?: number;
}

class CreateAccountDto extends AccountSettingsDto {
  @ApiProperty({ description: 'Código en mayúsculas, inmutable (`FAL`, `MLP`)', example: 'FAL' })
  @IsString()
  @MaxLength(6)
  code!: string;

  @ApiProperty({ enum: MARKETPLACE_PROVIDERS }) @IsIn(MARKETPLACE_PROVIDERS) provider!: string;
}

class UpdateAccountDto extends AccountSettingsDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
}

class ListingQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'SKU, id de la publicación o nombre' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: SYNC_STATUSES }) @IsOptional() @IsIn(SYNC_STATUSES) syncStatus?: SyncStatus;
}

class CreateListingDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() variantId!: string;
  @ApiPropertyOptional({ description: 'SKU en el marketplace (por defecto, el nuestro)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  externalSku?: string;

  @ApiPropertyOptional({ description: 'Id de la publicación ya creada en el portal del marketplace' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  externalListingId?: string;

  @ApiPropertyOptional({ enum: LISTING_STATUSES, default: 'active' })
  @IsOptional()
  @IsIn(LISTING_STATUSES)
  status?: ListingStatus;
}

class UpdateListingDto {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty({ enum: LISTING_STATUSES }) @IsIn(LISTING_STATUSES) status!: ListingStatus;
  @ApiProperty() @IsString() @MaxLength(80) externalSku!: string;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  externalListingId?: string | null;
}

class OrderQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() accountId?: string;
  @ApiPropertyOptional({ enum: ORDER_STATUSES })
  @IsOptional()
  @IsIn(ORDER_STATUSES)
  status?: MarketplaceOrderStatus;

  @ApiPropertyOptional({ description: 'Id del pedido en el marketplace o número `MKT-`' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;
}

class RegisterOrderDto {
  @ApiProperty({
    description:
      'Pedido pagado tal como figura en el portal (montos en céntimos con IGV): `externalOrderId`, `placedAt`, `invoiceKind`, `buyer{documentType, documentNumber, name, email, phone?, fiscalAddress?}`, `shipTo{recipientName, phone, ubigeoCode, addressLine1, addressLine2?, reference?}`, `shippingCents`, `commissionCents?`, `lines[{externalSku, description?, quantity, unitPriceCents, discountCents}]`',
    type: 'object',
    additionalProperties: true,
  })
  @IsObject()
  order!: Record<string, unknown>;
}

class CancelOrderDto {
  @ApiProperty({ minLength: 3, maxLength: 250 }) @IsString() @MinLength(3) @MaxLength(250) reason!: string;
}

const settingsOf = (dto: AccountSettingsDto) => ({
  name: dto.name,
  isActive: dto.isActive ?? true,
  stockBufferUnits: dto.stockBufferUnits ?? 0,
  priceListId: dto.priceListId ?? null,
  settlementDays: dto.settlementDays ?? 15,
});

/** Marketplaces (doc 18): cuentas, publicaciones de stock y precio y pedidos importados. */
@ApiTags('marketplaces')
@Controller('marketplaces')
@StaffAuth()
export class MarketplacesController {
  constructor(
    private readonly commandBus: CommandBus,
    @Inject(MARKETPLACES_READ_MODEL) private readonly reads: MarketplacesReadModel,
  ) {}

  private async run<T>(command: object): Promise<T> {
    return unwrapOrThrow(await this.commandBus.execute<object, Result<T, DomainError>>(command));
  }

  @Get('accounts')
  @RequirePermissions(READ)
  @ApiOkResponse({ description: 'Cuentas con su estado de sincronización' })
  accounts(): Promise<AccountView[]> {
    return this.reads.accounts();
  }

  @Get('accounts/:id')
  @RequirePermissions(READ)
  async account(@Param('id', ParseUUIDPipe) id: string): Promise<AccountView> {
    const account = await this.reads.account(id);
    if (account === null) throw new NotFoundException('La cuenta de marketplace no existe');
    return account;
  }

  @Post('accounts')
  @RequirePermissions(MANAGE)
  @ApiCreatedResponse({
    description: 'Crea la cuenta (409 `marketplaces.account_code_taken`, 422 `marketplaces.invalid_account`)',
  })
  createAccount(@Body() dto: CreateAccountDto): Promise<VersionRef> {
    return this.run(
      new CreateMarketplaceAccountCommand({ ...settingsOf(dto), code: dto.code, provider: dto.provider }),
    );
  }

  @Put('accounts/:id')
  @RequirePermissions(MANAGE)
  @ApiOkResponse({
    description: 'Cambia nombre, estado, colchón, lista y plazo (409 `marketplaces.version_mismatch`)',
  })
  updateAccount(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAccountDto): Promise<VersionRef> {
    return this.run(new UpdateMarketplaceAccountCommand(id, dto.version, settingsOf(dto)));
  }

  @Get('accounts/:id/listings')
  @RequirePermissions(READ)
  listings(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListingQueryDto,
  ): Promise<Page<ListingView>> {
    return this.reads.listings({
      accountId: id,
      q: query.q ?? null,
      syncStatus: query.syncStatus ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Post('accounts/:id/listings')
  @RequirePermissions(MANAGE)
  @ApiCreatedResponse({
    description:
      'Publica una variante (409 `marketplaces.listing_exists`, `marketplaces.external_sku_taken`)',
  })
  createListing(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateListingDto): Promise<VersionRef> {
    return this.run(
      new CreateListingCommand(id, {
        variantId: dto.variantId,
        externalSku: dto.externalSku ?? null,
        externalListingId: dto.externalListingId ?? null,
        status: dto.status ?? 'active',
      }),
    );
  }

  @Put('listings/:id')
  @RequirePermissions(MANAGE)
  @ApiOkResponse({
    description: 'Pausa o reanuda, cambia el SKU o enlaza la publicación; queda pendiente de enviar',
  })
  updateListing(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateListingDto): Promise<VersionRef> {
    return this.run(
      new UpdateListingCommand(id, dto.version, {
        status: dto.status,
        externalSku: dto.externalSku,
        externalListingId: dto.externalListingId ?? null,
      }),
    );
  }

  @Get('orders')
  @RequirePermissions(READ)
  orders(@Query() query: OrderQueryDto): Promise<Page<OrderSummaryView>> {
    return this.reads.orders({
      accountId: query.accountId ?? null,
      status: query.status ?? null,
      q: query.q ?? null,
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get('orders/:id')
  @RequirePermissions(READ)
  async order(@Param('id', ParseUUIDPipe) id: string): Promise<OrderView> {
    const order = await this.reads.order(id);
    if (order === null) throw new NotFoundException('El pedido de marketplace no existe');
    return order;
  }

  @Post('accounts/:id/orders')
  @RequirePermissions(MANAGE)
  @ApiCreatedResponse({
    description:
      'Registra a mano un pedido pagado y lo pasa a pedido de venta (`outcome`: imported o failed con el motivo en el detalle; 409 `marketplaces.order_exists`, 422 `marketplaces.invalid_order`)',
  })
  registerOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RegisterOrderDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<OrderOutcomeRef> {
    return this.run(new RegisterMarketplaceOrderCommand(id, dto.order, staff));
  }

  @Post('orders/:id/retry')
  @RequirePermissions(MANAGE)
  @HttpCode(200)
  @ApiOkResponse({
    description: 'Reintenta la importación o la anulación (409 `marketplaces.order_not_pending`)',
  })
  retry(@Param('id', ParseUUIDPipe) id: string): Promise<OrderOutcomeRef> {
    return this.run(new RetryMarketplaceOrderCommand(id));
  }

  @Post('orders/:id/cancel')
  @RequirePermissions(MANAGE)
  @HttpCode(200)
  @ApiOkResponse({
    description:
      'Cancelación informada por el marketplace: anula el pedido de venta, emite la nota de crédito y acredita la cuenta por cobrar (409 `sales.order_already_shipped`)',
  })
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelOrderDto): Promise<OrderOutcomeRef> {
    return this.run(new CancelMarketplaceOrderCommand(id, dto.reason));
  }

  @Post('sync')
  @RequirePermissions(MANAGE)
  @HttpCode(200)
  @ApiOkResponse({ description: 'Corre la sincronización ahora (la misma del Cron)' })
  sync(): Promise<SyncReport> {
    return this.commandBus.execute(new RunMarketplaceSyncCommand());
  }
}

/** Sincronización de marketplaces para **Vercel Cron** (`Authorization: Bearer $CRON_SECRET`). */
@ApiExcludeController()
@Controller('internal/marketplaces')
export class MarketplacesCronController {
  constructor(
    private readonly config: AppConfig,
    private readonly commandBus: CommandBus,
  ) {}

  @Public()
  @Get('sync')
  async sync(@Headers('authorization') authorization?: string): Promise<SyncReport> {
    const secret = this.config.integration.cronSecret;
    if (secret === null || !sameText(authorization ?? '', `Bearer ${secret}`)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commandBus.execute(new RunMarketplaceSyncCommand());
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
