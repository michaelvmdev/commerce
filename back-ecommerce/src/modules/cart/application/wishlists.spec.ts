import { type DomainError, FixedClock, type IdGenerator, type Result } from '@commerce/kernel';
import { type WishlistRepository } from '../domain/repositories';
import { WishlistBook, type WishlistProduct, type WishlistProps } from '../domain/wishlist';
import { type WishlistCatalog, type WishlistShareTokens } from './ports';
import {
  ChangeWishlistsCommand,
  ChangeWishlistsHandler,
  GetSharedWishlistHandler,
  GetSharedWishlistQuery,
  GetWishlistHandler,
  GetWishlistQuery,
  ListWishlistsHandler,
  ListWishlistsQuery,
  SavedWishlistVariantsHandler,
  SavedWishlistVariantsQuery,
  type WishlistOperation,
} from './wishlists';

const NOW = new Date('2027-01-01T15:00:00Z');
const CUSTOMER = '01900000-0000-7000-8000-000000000001';
const V1 = '01900000-0000-7000-8000-0000000000a1';
const V2 = '01900000-0000-7000-8000-0000000000a2';
const HIDDEN = '01900000-0000-7000-8000-0000000000a3';

class InMemoryWishlists implements WishlistRepository {
  readonly lists = new Map<string, WishlistProps[]>();
  readonly active = new Set<string>([CUSTOMER]);

  load(customerId: string): Promise<WishlistBook | null> {
    if (!this.active.has(customerId)) return Promise.resolve(null);
    return Promise.resolve(WishlistBook.load(customerId, this.lists.get(customerId) ?? []));
  }

  async mutate<T>(
    customerId: string,
    change: (book: WishlistBook) => Result<T, DomainError>,
  ): Promise<Result<T, DomainError> | null> {
    const book = await this.load(customerId);
    if (book === null) return null;
    const result = change(book);
    if (result.ok) this.lists.set(customerId, [...book.all]);
    return result;
  }

  findShared(shareToken: string): Promise<WishlistProps | null> {
    for (const [customerId, lists] of this.lists) {
      if (!this.active.has(customerId)) continue;
      const found = lists.find((list) => list.shareToken === shareToken);
      if (found !== undefined) return Promise.resolve(found);
    }
    return Promise.resolve(null);
  }
}

function product(variantId: string, overrides: Partial<WishlistProduct> = {}): WishlistProduct {
  return {
    variantId,
    productId: `p-${variantId}`,
    slug: `producto-${variantId.slice(-2)}`,
    published: true,
    productTitle: 'Polo básico',
    variantTitle: 'Rojo / M',
    options: [{ name: 'Color', value: 'Rojo' }],
    imageUrl: `/img/${variantId.slice(-2)}.jpg`,
    imageAlt: 'Polo rojo',
    priceCents: 5990,
    compareAtPriceCents: null,
    availability: { status: 'in_stock', remaining: null },
    purchasable: true,
    ...overrides,
  };
}

class FakeCatalog implements WishlistCatalog {
  readonly products = new Map<string, WishlistProduct>([
    [V1, product(V1)],
    [V2, product(V2, { priceCents: 3990, imageUrl: null })],
    [HIDDEN, product(HIDDEN, { published: false })],
  ]);
  describe(variantIds: readonly string[]): Promise<Map<string, WishlistProduct>> {
    return Promise.resolve(
      new Map(variantIds.filter((id) => this.products.has(id)).map((id) => [id, this.products.get(id)!])),
    );
  }
}

let counter = 0;
const ids: IdGenerator = { next: () => `id-${++counter}` };
const tokens: WishlistShareTokens = { issue: () => `share-${counter}` };

let repo: InMemoryWishlists;
let catalog: FakeCatalog;
const clock = new FixedClock(NOW);

function change(operation: WishlistOperation, customerId = CUSTOMER) {
  return new ChangeWishlistsHandler(repo, catalog, tokens, clock, ids).execute(
    new ChangeWishlistsCommand(customerId, operation),
  );
}

function code(result: Result<unknown, DomainError>): string | undefined {
  return result.ok ? undefined : result.error.code;
}

beforeEach(() => {
  counter = 0;
  repo = new InMemoryWishlists();
  catalog = new FakeCatalog();
});

describe('ChangeWishlistsHandler', () => {
  it('agregar sin lista crea «Mi lista» con el precio vigente', async () => {
    const added = await change({ kind: 'add_item', wishlistId: null, variantId: V1 });
    expect(added).toEqual({ ok: true, value: { wishlistId: 'id-1', added: true, shareToken: null } });
    expect(repo.lists.get(CUSTOMER)?.[0]).toMatchObject({
      name: 'Mi lista',
      isDefault: true,
      items: [{ variantId: V1, priceAtAddCents: 5990, addedAt: NOW }],
    });
  });

  it('no agrega variantes inexistentes ni de fichas no publicadas', async () => {
    expect(code(await change({ kind: 'add_item', wishlistId: null, variantId: 'nada' }))).toBe(
      'wishlists.variant_not_found',
    );
    expect(code(await change({ kind: 'add_item', wishlistId: null, variantId: HIDDEN }))).toBe(
      'wishlists.variant_not_found',
    );
    expect(repo.lists.size).toBe(0);
  });

  it('cliente inexistente o no activo', async () => {
    expect(code(await change({ kind: 'create', name: 'A' }, 'otro'))).toBe('customers.not_found');
  });

  it('crea, renombra, mueve, comparte y borra', async () => {
    const main = await change({ kind: 'add_item', wishlistId: null, variantId: V1 });
    const mainId = main.ok ? main.value.wishlistId : '';
    const gifts = await change({ kind: 'create', name: 'Regalos' });
    const giftsId = gifts.ok ? gifts.value.wishlistId : '';
    expect(code(await change({ kind: 'create', name: 'regalos' }))).toBe('wishlists.name_taken');

    expect((await change({ kind: 'rename', wishlistId: giftsId, name: 'Navidad' })).ok).toBe(true);
    expect(
      await change({ kind: 'move_item', wishlistId: mainId, variantId: V1, targetWishlistId: giftsId }),
    ).toEqual({ ok: true, value: { wishlistId: giftsId, added: null, shareToken: null } });

    const shared = await change({ kind: 'share', wishlistId: giftsId });
    expect(shared.ok && shared.value.shareToken).toMatch(/^share-/);
    expect((await change({ kind: 'unshare', wishlistId: giftsId })).ok).toBe(true);

    expect(code(await change({ kind: 'remove', wishlistId: mainId }))).toBe(
      'wishlists.default_not_removable',
    );
    expect((await change({ kind: 'remove', wishlistId: giftsId })).ok).toBe(true);
    expect(code(await change({ kind: 'remove_item', wishlistId: mainId, variantId: V1 }))).toBe(
      'wishlists.item_not_found',
    );
    expect(repo.lists.get(CUSTOMER)?.map((l) => l.name)).toEqual(['Mi lista']);
  });

  it('un error no guarda nada', async () => {
    await change({ kind: 'add_item', wishlistId: null, variantId: V1 });
    const before = repo.lists.get(CUSTOMER);
    await change({ kind: 'rename', wishlistId: 'nada', name: 'X' });
    expect(repo.lists.get(CUSTOMER)).toBe(before);
  });
});

describe('consultas', () => {
  async function seed() {
    await change({ kind: 'add_item', wishlistId: null, variantId: V1 });
    await change({ kind: 'add_item', wishlistId: null, variantId: V2 });
    // La ficha se oculta después de guardarla.
    catalog.products.set(HIDDEN, product(HIDDEN));
    await change({ kind: 'add_item', wishlistId: null, variantId: HIDDEN });
    catalog.products.set(HIDDEN, product(HIDDEN, { published: false }));
    const list = repo.lists.get(CUSTOMER)![0]!;
    return list.id;
  }

  it('el listado trae cantidad e imágenes de las publicadas', async () => {
    await seed();
    const result = await new ListWishlistsHandler(repo, catalog, clock).execute(
      new ListWishlistsQuery(CUSTOMER),
    );
    expect(result.ok && result.value).toEqual([
      expect.objectContaining({ name: 'Mi lista', itemCount: 3, previewImageUrls: ['/img/a1.jpg'] }),
    ]);
  });

  it('el detalle trae cada producto con la baja de precio', async () => {
    const listId = await seed();
    catalog.products.set(V1, product(V1, { priceCents: 4990 }));
    const result = await new GetWishlistHandler(repo, catalog, clock).execute(
      new GetWishlistQuery(CUSTOMER, listId),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.items.map((i) => [i.variantId, i.priceDropCents])).toEqual([
      [HIDDEN, null],
      [V2, null],
      [V1, 1000],
    ]);
    expect(
      code(await new GetWishlistHandler(repo, catalog, clock).execute(new GetWishlistQuery(CUSTOMER, 'x'))),
    ).toBe('wishlists.not_found');
  });

  it('una variante que ya no existe no aparece', async () => {
    const listId = await seed();
    catalog.products.delete(V2);
    const result = await new GetWishlistHandler(repo, catalog, clock).execute(
      new GetWishlistQuery(CUSTOMER, listId),
    );
    expect(result.ok && result.value.items.map((i) => i.variantId)).toEqual([HIDDEN, V1]);
  });

  it('marca en qué listas está cada variante', async () => {
    const listId = await seed();
    const result = await new SavedWishlistVariantsHandler(repo).execute(
      new SavedWishlistVariantsQuery(CUSTOMER, [V1, 'otra']),
    );
    expect(result).toEqual({
      ok: true,
      value: {
        lists: [{ id: listId, name: 'Mi lista', isDefault: true }],
        saved: [{ wishlistId: listId, variantId: V1 }],
      },
    });
    expect(
      code(await new SavedWishlistVariantsHandler(repo).execute(new SavedWishlistVariantsQuery('x', []))),
    ).toBe('customers.not_found');
  });

  it('la lista compartida solo muestra lo publicado y deja de verse al dejar de compartir', async () => {
    const listId = await seed();
    const shared = await change({ kind: 'share', wishlistId: listId });
    const token = shared.ok ? shared.value.shareToken! : '';
    const handler = new GetSharedWishlistHandler(repo, catalog, clock);
    const view = await handler.execute(new GetSharedWishlistQuery(token));
    expect(view.ok && view.value.name).toBe('Mi lista');
    expect(view.ok && view.value.items.map((i) => i.variantId)).toEqual([V2, V1]);

    repo.active.delete(CUSTOMER);
    expect(code(await handler.execute(new GetSharedWishlistQuery(token)))).toBe('wishlists.shared_not_found');
    repo.active.add(CUSTOMER);
    await change({ kind: 'unshare', wishlistId: listId });
    expect(code(await handler.execute(new GetSharedWishlistQuery(token)))).toBe('wishlists.shared_not_found');
  });

  it('el listado de un cliente inexistente', async () => {
    const result = await new ListWishlistsHandler(repo, catalog, clock).execute(new ListWishlistsQuery('x'));
    expect(code(result)).toBe('customers.not_found');
  });
});
