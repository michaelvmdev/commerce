import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  type Clock,
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  LISTING_STATUSES,
  type ListingStatus,
  normalizeExternalSku,
  normalizeListingId,
} from '../domain/listing';
import { type AccountSettings, MarketplaceAccount } from '../domain/marketplace-account';
import {
  LISTING_REPOSITORY,
  type ListingRepository,
  MARKETPLACE_ACCOUNT_REPOSITORY,
  type MarketplaceAccountRepository,
} from './ports';

export interface VersionRef {
  readonly id: string;
  readonly version: number;
}

const accountNotFound = () =>
  err(DomainError.notFound('marketplaces.account_not_found', 'La cuenta de marketplace no existe'));

const versionMismatch = (what: string) =>
  err(
    DomainError.conflict('marketplaces.version_mismatch', `Otra persona cambió ${what}: vuelve a cargarla`),
  );

async function checkPriceList(
  accounts: MarketplaceAccountRepository,
  priceListId: string | null,
): Promise<Result<void, DomainError>> {
  if (priceListId === null || (await accounts.priceListUsable(priceListId))) return ok(undefined);
  return err(
    DomainError.validation(
      'marketplaces.price_list_not_found',
      'La lista de precios no existe, está inactiva o sus precios no incluyen IGV',
      { priceListId },
    ),
  );
}

export class CreateMarketplaceAccountCommand {
  constructor(readonly input: AccountSettings & { code: string; provider: string }) {}
}

@CommandHandler(CreateMarketplaceAccountCommand)
export class CreateMarketplaceAccountHandler implements ICommandHandler<
  CreateMarketplaceAccountCommand,
  Result<VersionRef, DomainError>
> {
  constructor(
    @Inject(MARKETPLACE_ACCOUNT_REPOSITORY) private readonly accounts: MarketplaceAccountRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({ input }: CreateMarketplaceAccountCommand): Promise<Result<VersionRef, DomainError>> {
    const created = MarketplaceAccount.create({ ...input, id: this.ids.next() });
    if (!created.ok) return created;
    const list = await checkPriceList(this.accounts, input.priceListId);
    if (!list.ok) return list;
    if (!(await this.accounts.create(created.value))) {
      return err(
        DomainError.conflict(
          'marketplaces.account_code_taken',
          `Ya existe una cuenta con el código ${created.value.code}`,
        ),
      );
    }
    return ok({ id: created.value.id, version: created.value.version });
  }
}

export class UpdateMarketplaceAccountCommand {
  constructor(
    readonly id: string,
    readonly version: number,
    readonly settings: AccountSettings,
  ) {}
}

@CommandHandler(UpdateMarketplaceAccountCommand)
export class UpdateMarketplaceAccountHandler implements ICommandHandler<
  UpdateMarketplaceAccountCommand,
  Result<VersionRef, DomainError>
> {
  constructor(
    @Inject(MARKETPLACE_ACCOUNT_REPOSITORY) private readonly accounts: MarketplaceAccountRepository,
  ) {}

  async execute(command: UpdateMarketplaceAccountCommand): Promise<Result<VersionRef, DomainError>> {
    const account = await this.accounts.findById(command.id);
    if (account === null) return accountNotFound();
    if (account.version !== command.version) return versionMismatch('la cuenta');
    const list = await checkPriceList(this.accounts, command.settings.priceListId);
    if (!list.ok) return list;
    const updated = account.update(command.settings);
    if (!updated.ok) return updated;
    try {
      await this.accounts.save(account, command.version);
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) return versionMismatch('la cuenta');
      throw error;
    }
    return ok({ id: account.id, version: account.version });
  }
}

/** Publica una variante en una cuenta (doc 18 §4). El SKU del marketplace es por defecto el nuestro. */
export class CreateListingCommand {
  constructor(
    readonly accountId: string,
    readonly input: {
      readonly variantId: string;
      readonly externalSku: string | null;
      readonly externalListingId: string | null;
      readonly status: ListingStatus;
    },
  ) {}
}

@CommandHandler(CreateListingCommand)
export class CreateListingHandler implements ICommandHandler<
  CreateListingCommand,
  Result<VersionRef, DomainError>
> {
  constructor(
    @Inject(MARKETPLACE_ACCOUNT_REPOSITORY) private readonly accounts: MarketplaceAccountRepository,
    @Inject(LISTING_REPOSITORY) private readonly listings: ListingRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ accountId, input }: CreateListingCommand): Promise<Result<VersionRef, DomainError>> {
    if ((await this.accounts.findById(accountId)) === null) return accountNotFound();
    const sku = await this.listings.variantSku(input.variantId);
    if (sku === null) return variantNotFound();
    const externalSku = normalizeExternalSku(input.externalSku ?? sku);
    if (!externalSku.ok) return externalSku;
    const listingId = normalizeListingId(input.externalListingId);
    if (!listingId.ok) return listingId;
    if (!LISTING_STATUSES.includes(input.status)) return invalidStatus();
    const id = this.ids.next();
    const outcome = await this.listings.create({
      id,
      accountId,
      variantId: input.variantId,
      externalSku: externalSku.value,
      externalListingId: listingId.value,
      status: input.status,
      publishedStock: null,
      publishedPriceCents: null,
      publishedAt: null,
      syncStatus: 'pending',
      syncAttempts: 0,
      nextSyncAt: this.clock.now(),
      lastError: null,
      version: 0,
    });
    if (outcome === 'variant_not_found') return variantNotFound();
    if (outcome === 'variant_taken') {
      return err(
        DomainError.conflict('marketplaces.listing_exists', 'La variante ya está publicada en esta cuenta'),
      );
    }
    if (outcome === 'sku_taken') return skuTaken(externalSku.value);
    return ok({ id, version: 0 });
  }
}

export class UpdateListingCommand {
  constructor(
    readonly id: string,
    readonly version: number,
    readonly changes: { status: ListingStatus; externalSku: string; externalListingId: string | null },
  ) {}
}

@CommandHandler(UpdateListingCommand)
export class UpdateListingHandler implements ICommandHandler<
  UpdateListingCommand,
  Result<VersionRef, DomainError>
> {
  constructor(
    @Inject(LISTING_REPOSITORY) private readonly listings: ListingRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: UpdateListingCommand): Promise<Result<VersionRef, DomainError>> {
    const listing = await this.listings.findById(command.id);
    if (listing === null) {
      return err(DomainError.notFound('marketplaces.listing_not_found', 'La publicación no existe'));
    }
    if (listing.version !== command.version) return versionMismatch('la publicación');
    const externalSku = normalizeExternalSku(command.changes.externalSku);
    if (!externalSku.ok) return externalSku;
    const listingId = normalizeListingId(command.changes.externalListingId);
    if (!listingId.ok) return listingId;
    if (!LISTING_STATUSES.includes(command.changes.status)) return invalidStatus();
    const outcome = await this.listings.update(
      command.id,
      command.version,
      { status: command.changes.status, externalSku: externalSku.value, externalListingId: listingId.value },
      this.clock.now(),
    );
    if (outcome === 'version_mismatch') return versionMismatch('la publicación');
    if (outcome === 'sku_taken') return skuTaken(externalSku.value);
    return ok({ id: command.id, version: command.version + 1 });
  }
}

const variantNotFound = () =>
  err(DomainError.validation('marketplaces.variant_not_found', 'La variante no existe o está archivada'));

const invalidStatus = () =>
  err(DomainError.validation('marketplaces.invalid_listing_status', 'El estado debe ser active o paused'));

const skuTaken = (sku: string) =>
  err(
    DomainError.conflict(
      'marketplaces.external_sku_taken',
      `Otra publicación de la cuenta ya usa el SKU ${sku}`,
      {
        externalSku: sku,
      },
    ),
  );
