import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { WISHLIST_REPOSITORY, type WishlistRepository } from '../domain/repositories';
import {
  type WishlistBook,
  type WishlistItemView,
  wishlistItemView,
  type WishlistProduct,
  type WishlistProps,
} from '../domain/wishlist';
import {
  WISHLIST_CATALOG,
  WISHLIST_SHARE_TOKENS,
  type WishlistCatalog,
  type WishlistShareTokens,
} from './ports';

const PREVIEW_IMAGES = 4;

export interface WishlistSummary {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly shareToken: string | null;
  readonly itemCount: number;
  /** Hasta 4 imágenes de lo último guardado, para la tarjeta de la lista. */
  readonly previewImageUrls: readonly string[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface WishlistDetail extends WishlistSummary {
  /** Lo último guardado primero; sin las variantes que ya no existen. */
  readonly items: readonly WishlistItemView[];
}

export interface SharedWishlistView {
  readonly name: string;
  /** Solo productos con la ficha publicada. */
  readonly items: readonly WishlistItemView[];
}

export interface SavedVariants {
  readonly lists: readonly { readonly id: string; readonly name: string; readonly isDefault: boolean }[];
  readonly saved: readonly { readonly wishlistId: string; readonly variantId: string }[];
}

export type WishlistOperation =
  | { readonly kind: 'create'; readonly name: string }
  | { readonly kind: 'rename'; readonly wishlistId: string; readonly name: string }
  | { readonly kind: 'remove'; readonly wishlistId: string }
  | { readonly kind: 'add_item'; readonly wishlistId: string | null; readonly variantId: string }
  | { readonly kind: 'remove_item'; readonly wishlistId: string; readonly variantId: string }
  | {
      readonly kind: 'move_item';
      readonly wishlistId: string;
      readonly variantId: string;
      readonly targetWishlistId: string;
    }
  | { readonly kind: 'share'; readonly wishlistId: string }
  | { readonly kind: 'unshare'; readonly wishlistId: string };

export interface WishlistChangeResult {
  readonly wishlistId: string;
  /** Solo al agregar: si era nuevo en la lista. */
  readonly added: boolean | null;
  /** Solo al compartir: el enlace. */
  readonly shareToken: string | null;
}

const customerNotFound = () => DomainError.notFound('customers.not_found', 'La cuenta no existe');
const listNotFound = () => DomainError.notFound('wishlists.not_found', 'La lista no existe');

async function summaries(
  lists: readonly WishlistProps[],
  catalog: WishlistCatalog,
  now: Date,
): Promise<WishlistSummary[]> {
  const previewIds = lists.flatMap((list) => list.items.slice(0, PREVIEW_IMAGES * 2).map((i) => i.variantId));
  const products = await catalog.describe([...new Set(previewIds)], now);
  return lists.map((list) => summaryOf(list, products));
}

function summaryOf(list: WishlistProps, products: ReadonlyMap<string, WishlistProduct>): WishlistSummary {
  const previewImageUrls = list.items
    .map((item) => products.get(item.variantId))
    .filter((product) => product?.published === true && product.imageUrl !== null)
    .map((product) => product!.imageUrl!)
    .slice(0, PREVIEW_IMAGES);
  return {
    id: list.id,
    name: list.name,
    isDefault: list.isDefault,
    shareToken: list.shareToken,
    itemCount: list.items.length,
    previewImageUrls,
    createdAt: list.createdAt,
    updatedAt: list.updatedAt,
  };
}

async function itemsOf(
  list: WishlistProps,
  catalog: WishlistCatalog,
  now: Date,
): Promise<{ products: Map<string, WishlistProduct>; items: WishlistItemView[] }> {
  const products = await catalog.describe(
    list.items.map((item) => item.variantId),
    now,
  );
  const items = list.items
    .filter((item) => products.has(item.variantId))
    .map((item) => wishlistItemView(item, products.get(item.variantId)!));
  return { products, items };
}

// ─── Consultas ────────────────────────────────────────────────────────────────

export class ListWishlistsQuery {
  constructor(readonly customerId: string) {}
}

@QueryHandler(ListWishlistsQuery)
export class ListWishlistsHandler implements IQueryHandler<
  ListWishlistsQuery,
  Result<WishlistSummary[], DomainError>
> {
  constructor(
    @Inject(WISHLIST_REPOSITORY) private readonly wishlists: WishlistRepository,
    @Inject(WISHLIST_CATALOG) private readonly catalog: WishlistCatalog,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ customerId }: ListWishlistsQuery): Promise<Result<WishlistSummary[], DomainError>> {
    const book = await this.wishlists.load(customerId);
    if (book === null) return err(customerNotFound());
    return ok(await summaries(book.all, this.catalog, this.clock.now()));
  }
}

export class GetWishlistQuery {
  constructor(
    readonly customerId: string,
    readonly wishlistId: string,
  ) {}
}

@QueryHandler(GetWishlistQuery)
export class GetWishlistHandler implements IQueryHandler<
  GetWishlistQuery,
  Result<WishlistDetail, DomainError>
> {
  constructor(
    @Inject(WISHLIST_REPOSITORY) private readonly wishlists: WishlistRepository,
    @Inject(WISHLIST_CATALOG) private readonly catalog: WishlistCatalog,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ customerId, wishlistId }: GetWishlistQuery): Promise<Result<WishlistDetail, DomainError>> {
    const book = await this.wishlists.load(customerId);
    if (book === null) return err(customerNotFound());
    const list = book.find(wishlistId);
    if (list === null) return err(listNotFound());
    const { products, items } = await itemsOf(list, this.catalog, this.clock.now());
    return ok({ ...summaryOf(list, products), items });
  }
}

/** En qué listas están las variantes de un producto (el corazón de la ficha). */
export class SavedWishlistVariantsQuery {
  constructor(
    readonly customerId: string,
    readonly variantIds: readonly string[],
  ) {}
}

@QueryHandler(SavedWishlistVariantsQuery)
export class SavedWishlistVariantsHandler implements IQueryHandler<
  SavedWishlistVariantsQuery,
  Result<SavedVariants, DomainError>
> {
  constructor(@Inject(WISHLIST_REPOSITORY) private readonly wishlists: WishlistRepository) {}

  async execute({
    customerId,
    variantIds,
  }: SavedWishlistVariantsQuery): Promise<Result<SavedVariants, DomainError>> {
    const book = await this.wishlists.load(customerId);
    if (book === null) return err(customerNotFound());
    return ok({
      lists: book.all.map(({ id, name, isDefault }) => ({ id, name, isDefault })),
      saved: book.savedVariants(variantIds),
    });
  }
}

export class GetSharedWishlistQuery {
  constructor(readonly shareToken: string) {}
}

@QueryHandler(GetSharedWishlistQuery)
export class GetSharedWishlistHandler implements IQueryHandler<
  GetSharedWishlistQuery,
  Result<SharedWishlistView, DomainError>
> {
  constructor(
    @Inject(WISHLIST_REPOSITORY) private readonly wishlists: WishlistRepository,
    @Inject(WISHLIST_CATALOG) private readonly catalog: WishlistCatalog,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ shareToken }: GetSharedWishlistQuery): Promise<Result<SharedWishlistView, DomainError>> {
    const list = await this.wishlists.findShared(shareToken);
    if (list === null) {
      return err(
        DomainError.notFound('wishlists.shared_not_found', 'La lista no existe o ya no se comparte'),
      );
    }
    const { items } = await itemsOf(list, this.catalog, this.clock.now());
    return ok({ name: list.name, items: items.filter((item) => item.product?.published === true) });
  }
}

// ─── Cambios ──────────────────────────────────────────────────────────────────

export class ChangeWishlistsCommand {
  constructor(
    readonly customerId: string,
    readonly operation: WishlistOperation,
  ) {}
}

@CommandHandler(ChangeWishlistsCommand)
export class ChangeWishlistsHandler implements ICommandHandler<
  ChangeWishlistsCommand,
  Result<WishlistChangeResult, DomainError>
> {
  constructor(
    @Inject(WISHLIST_REPOSITORY) private readonly wishlists: WishlistRepository,
    @Inject(WISHLIST_CATALOG) private readonly catalog: WishlistCatalog,
    @Inject(WISHLIST_SHARE_TOKENS) private readonly tokens: WishlistShareTokens,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({
    customerId,
    operation,
  }: ChangeWishlistsCommand): Promise<Result<WishlistChangeResult, DomainError>> {
    const now = this.clock.now();
    let priceAtAddCents: number | null = null;
    if (operation.kind === 'add_item') {
      const product = (await this.catalog.describe([operation.variantId], now)).get(operation.variantId);
      if (product === undefined || !product.published) {
        return err(DomainError.notFound('wishlists.variant_not_found', 'El producto no está disponible'));
      }
      priceAtAddCents = product.priceCents;
    }
    const newId = this.ids.next();
    const token = operation.kind === 'share' ? this.tokens.issue() : null;
    const result = await this.wishlists.mutate(customerId, (book) =>
      apply(book, operation, { now, newId, token, priceAtAddCents }),
    );
    return result ?? err(customerNotFound());
  }
}

function apply(
  book: WishlistBook,
  operation: WishlistOperation,
  context: { now: Date; newId: string; token: string | null; priceAtAddCents: number | null },
): Result<WishlistChangeResult, DomainError> {
  const { now } = context;
  const done = (wishlistId: string, extra: Partial<WishlistChangeResult> = {}) =>
    ok<WishlistChangeResult>({ wishlistId, added: null, shareToken: null, ...extra });
  switch (operation.kind) {
    case 'create': {
      const created = book.create({ id: context.newId, name: operation.name, now });
      return created.ok ? done(created.value.id) : created;
    }
    case 'rename': {
      const renamed = book.rename(operation.wishlistId, operation.name, now);
      return renamed.ok ? done(operation.wishlistId) : renamed;
    }
    case 'remove': {
      const removed = book.remove(operation.wishlistId);
      return removed.ok ? done(operation.wishlistId) : removed;
    }
    case 'add_item': {
      const added = book.addItem({
        wishlistId: operation.wishlistId,
        variantId: operation.variantId,
        priceAtAddCents: context.priceAtAddCents,
        now,
        newListId: context.newId,
      });
      return added.ok ? done(added.value.wishlistId, { added: added.value.added }) : added;
    }
    case 'remove_item': {
      const removed = book.removeItem(operation.wishlistId, operation.variantId, now);
      return removed.ok ? done(operation.wishlistId) : removed;
    }
    case 'move_item': {
      const moved = book.moveItem(operation.wishlistId, operation.variantId, operation.targetWishlistId, now);
      return moved.ok ? done(operation.targetWishlistId) : moved;
    }
    case 'share': {
      const shared = book.share(operation.wishlistId, context.token!, now);
      return shared.ok ? done(operation.wishlistId, { shareToken: shared.value }) : shared;
    }
    case 'unshare': {
      const unshared = book.unshare(operation.wishlistId, now);
      return unshared.ok ? done(operation.wishlistId) : unshared;
    }
  }
}
