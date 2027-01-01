import {
  DEFAULT_WISHLIST_NAME,
  normalizeWishlistName,
  WISHLIST_LIMITS,
  WishlistBook,
  wishlistItemView,
  type WishlistProduct,
  type WishlistProps,
} from './wishlist';

const NOW = new Date('2027-01-01T15:00:00Z');
const LATER = new Date('2027-01-02T15:00:00Z');
const CUSTOMER = '01900000-0000-7000-8000-000000000001';
const V1 = '01900000-0000-7000-8000-0000000000a1';
const V2 = '01900000-0000-7000-8000-0000000000a2';

function list(overrides: Partial<WishlistProps> = {}): WishlistProps {
  return {
    id: 'list-1',
    name: DEFAULT_WISHLIST_NAME,
    isDefault: true,
    shareToken: null,
    createdAt: NOW,
    updatedAt: NOW,
    items: [],
    ...overrides,
  };
}

function errorCode(result: { ok: boolean; error?: { code: string } }): string | undefined {
  return result.ok ? undefined : result.error?.code;
}

describe('normalizeWishlistName', () => {
  it('recorta y junta los espacios', () => {
    expect(normalizeWishlistName('  Regalos   de  Navidad ')).toEqual({
      ok: true,
      value: 'Regalos de Navidad',
    });
  });

  it('rechaza vacío o más de 80 caracteres', () => {
    expect(errorCode(normalizeWishlistName('   '))).toBe('wishlists.invalid_name');
    expect(errorCode(normalizeWishlistName('x'.repeat(81)))).toBe('wishlists.invalid_name');
    expect(normalizeWishlistName('x'.repeat(80)).ok).toBe(true);
  });
});

describe('WishlistBook', () => {
  describe('create', () => {
    it('la primera lista es la predeterminada y las demás no', () => {
      const book = WishlistBook.load(CUSTOMER, []);
      const first = book.create({ id: 'a', name: 'Cumpleaños', now: NOW });
      const second = book.create({ id: 'b', name: 'Casa', now: LATER });
      expect(first.ok && first.value.isDefault).toBe(true);
      expect(second.ok && second.value.isDefault).toBe(false);
      expect(book.all.map((l) => l.id)).toEqual(['a', 'b']);
    });

    it('no repite nombres sin importar mayúsculas', () => {
      const book = WishlistBook.load(CUSTOMER, [list({ name: 'Casa' })]);
      expect(errorCode(book.create({ id: 'b', name: ' casa ', now: NOW }))).toBe('wishlists.name_taken');
    });

    it(`admite hasta ${WISHLIST_LIMITS.lists} listas`, () => {
      const lists = Array.from({ length: WISHLIST_LIMITS.lists }, (_, i) =>
        list({ id: `l${i}`, name: `Lista ${i}`, isDefault: i === 0 }),
      );
      const book = WishlistBook.load(CUSTOMER, lists);
      expect(errorCode(book.create({ id: 'x', name: 'Otra', now: NOW }))).toBe('wishlists.too_many_lists');
    });
  });

  it('ordena la predeterminada primero aunque sea más nueva', () => {
    const book = WishlistBook.load(CUSTOMER, [
      list({ id: 'old', name: 'Vieja', isDefault: false, createdAt: new Date('2026-01-01') }),
      list({ id: 'main', isDefault: true, createdAt: LATER }),
    ]);
    expect(book.all.map((l) => l.id)).toEqual(['main', 'old']);
  });

  describe('rename', () => {
    it('cambia el nombre y la fecha', () => {
      const book = WishlistBook.load(CUSTOMER, [list()]);
      const renamed = book.rename('list-1', 'Favoritos', LATER);
      expect(renamed.ok && renamed.value).toMatchObject({ name: 'Favoritos', updatedAt: LATER });
    });

    it('el mismo nombre no cambia nada y no choca consigo misma', () => {
      const book = WishlistBook.load(CUSTOMER, [list({ name: 'Favoritos' })]);
      const renamed = book.rename('list-1', 'favoritos ', LATER);
      expect(renamed.ok).toBe(true);
      expect(book.find('list-1')?.name).toBe('favoritos');
    });

    it('lista inexistente', () => {
      expect(errorCode(WishlistBook.load(CUSTOMER, []).rename('x', 'A', NOW))).toBe('wishlists.not_found');
    });
  });

  describe('remove', () => {
    it('borra una lista que no es la predeterminada', () => {
      const book = WishlistBook.load(CUSTOMER, [list(), list({ id: 'b', name: 'Casa', isDefault: false })]);
      expect(book.remove('b').ok).toBe(true);
      expect(book.all.map((l) => l.id)).toEqual(['list-1']);
    });

    it('la predeterminada no se borra', () => {
      const book = WishlistBook.load(CUSTOMER, [list()]);
      expect(errorCode(book.remove('list-1'))).toBe('wishlists.default_not_removable');
      expect(errorCode(book.remove('nada'))).toBe('wishlists.not_found');
    });
  });

  describe('addItem', () => {
    it('sin lista crea la predeterminada «Mi lista»', () => {
      const book = WishlistBook.load(CUSTOMER, []);
      const added = book.addItem({
        wishlistId: null,
        variantId: V1,
        priceAtAddCents: 5990,
        now: NOW,
        newListId: 'new',
      });
      expect(added).toEqual({ ok: true, value: { wishlistId: 'new', added: true } });
      expect(book.find('new')).toMatchObject({ name: DEFAULT_WISHLIST_NAME, isDefault: true });
      expect(book.find('new')?.items).toEqual([{ variantId: V1, priceAtAddCents: 5990, addedAt: NOW }]);
    });

    it('sin lista indicada usa la predeterminada', () => {
      const book = WishlistBook.load(CUSTOMER, [list({ id: 'b', name: 'B', isDefault: false }), list()]);
      const added = book.addItem({
        wishlistId: null,
        variantId: V1,
        priceAtAddCents: null,
        now: NOW,
        newListId: 'x',
      });
      expect(added.ok && added.value.wishlistId).toBe('list-1');
    });

    it('repetir no duplica ni cambia el precio guardado', () => {
      const book = WishlistBook.load(CUSTOMER, [
        list({ items: [{ variantId: V1, priceAtAddCents: 7000, addedAt: NOW }] }),
      ]);
      const again = book.addItem({
        wishlistId: 'list-1',
        variantId: V1,
        priceAtAddCents: 5000,
        now: LATER,
        newListId: 'x',
      });
      expect(again).toEqual({ ok: true, value: { wishlistId: 'list-1', added: false } });
      expect(book.find('list-1')?.items).toEqual([{ variantId: V1, priceAtAddCents: 7000, addedAt: NOW }]);
    });

    it('lo nuevo va primero', () => {
      const book = WishlistBook.load(CUSTOMER, [
        list({ items: [{ variantId: V1, priceAtAddCents: 7000, addedAt: NOW }] }),
      ]);
      book.addItem({ wishlistId: 'list-1', variantId: V2, priceAtAddCents: 100, now: LATER, newListId: 'x' });
      expect(book.find('list-1')?.items.map((i) => i.variantId)).toEqual([V2, V1]);
      expect(book.find('list-1')?.updatedAt).toEqual(LATER);
    });

    it(`una lista admite hasta ${WISHLIST_LIMITS.itemsPerList} productos`, () => {
      const items = Array.from({ length: WISHLIST_LIMITS.itemsPerList }, (_, i) => ({
        variantId: `v${i}`,
        priceAtAddCents: null,
        addedAt: NOW,
      }));
      const book = WishlistBook.load(CUSTOMER, [list({ items })]);
      const full = book.addItem({
        wishlistId: null,
        variantId: V1,
        priceAtAddCents: 1,
        now: NOW,
        newListId: 'x',
      });
      expect(errorCode(full)).toBe('wishlists.list_full');
    });

    it('lista inexistente', () => {
      const book = WishlistBook.load(CUSTOMER, []);
      const added = book.addItem({
        wishlistId: 'nada',
        variantId: V1,
        priceAtAddCents: 1,
        now: NOW,
        newListId: 'x',
      });
      expect(errorCode(added)).toBe('wishlists.not_found');
    });
  });

  describe('removeItem', () => {
    it('quita el producto', () => {
      const book = WishlistBook.load(CUSTOMER, [
        list({ items: [{ variantId: V1, priceAtAddCents: 1, addedAt: NOW }] }),
      ]);
      expect(book.removeItem('list-1', V1, LATER).ok).toBe(true);
      expect(book.find('list-1')?.items).toEqual([]);
    });

    it('producto o lista inexistentes', () => {
      const book = WishlistBook.load(CUSTOMER, [list()]);
      expect(errorCode(book.removeItem('list-1', V1, NOW))).toBe('wishlists.item_not_found');
      expect(errorCode(book.removeItem('nada', V1, NOW))).toBe('wishlists.not_found');
    });
  });

  describe('moveItem', () => {
    const item = { variantId: V1, priceAtAddCents: 4990, addedAt: NOW };

    it('pasa el producto con su precio guardado', () => {
      const book = WishlistBook.load(CUSTOMER, [
        list({ items: [item] }),
        list({
          id: 'b',
          name: 'B',
          isDefault: false,
          items: [{ variantId: V2, priceAtAddCents: 1, addedAt: LATER }],
        }),
      ]);
      expect(book.moveItem('list-1', V1, 'b', LATER).ok).toBe(true);
      expect(book.find('list-1')?.items).toEqual([]);
      expect(book.find('b')?.items.map((i) => i.variantId)).toEqual([V2, V1]);
      expect(book.find('b')?.items[1]).toEqual(item);
    });

    it('si ya estaba en la otra lista solo lo quita de la primera', () => {
      const book = WishlistBook.load(CUSTOMER, [
        list({ items: [item] }),
        list({ id: 'b', name: 'B', isDefault: false, items: [{ ...item, priceAtAddCents: 9990 }] }),
      ]);
      expect(book.moveItem('list-1', V1, 'b', LATER).ok).toBe(true);
      expect(book.find('list-1')?.items).toEqual([]);
      expect(book.find('b')?.items).toEqual([{ ...item, priceAtAddCents: 9990 }]);
    });

    it('a la misma lista no hace nada', () => {
      const book = WishlistBook.load(CUSTOMER, [list({ items: [item] })]);
      expect(book.moveItem('list-1', V1, 'list-1', LATER).ok).toBe(true);
      expect(book.find('list-1')?.items).toEqual([item]);
    });

    it('errores: lista destino llena, producto o lista inexistentes', () => {
      const full = Array.from({ length: WISHLIST_LIMITS.itemsPerList }, (_, i) => ({
        variantId: `v${i}`,
        priceAtAddCents: null,
        addedAt: NOW,
      }));
      const book = WishlistBook.load(CUSTOMER, [
        list({ items: [item] }),
        list({ id: 'b', name: 'B', isDefault: false, items: full }),
      ]);
      expect(errorCode(book.moveItem('list-1', V1, 'b', LATER))).toBe('wishlists.list_full');
      expect(errorCode(book.moveItem('list-1', V2, 'b', LATER))).toBe('wishlists.item_not_found');
      expect(errorCode(book.moveItem('list-1', V1, 'nada', LATER))).toBe('wishlists.not_found');
    });
  });

  describe('share / unshare', () => {
    it('activa el enlace una sola vez y lo apaga', () => {
      const book = WishlistBook.load(CUSTOMER, [list()]);
      expect(book.share('list-1', 'token-1', NOW)).toEqual({ ok: true, value: 'token-1' });
      expect(book.share('list-1', 'token-2', LATER)).toEqual({ ok: true, value: 'token-1' });
      expect(book.unshare('list-1', LATER).ok).toBe(true);
      expect(book.find('list-1')?.shareToken).toBeNull();
      expect(book.share('list-1', 'token-3', LATER)).toEqual({ ok: true, value: 'token-3' });
    });

    it('lista inexistente', () => {
      const book = WishlistBook.load(CUSTOMER, []);
      expect(errorCode(book.share('x', 't', NOW))).toBe('wishlists.not_found');
      expect(errorCode(book.unshare('x', NOW))).toBe('wishlists.not_found');
    });
  });

  it('savedVariants dice en qué listas está cada variante', () => {
    const book = WishlistBook.load(CUSTOMER, [
      list({ items: [{ variantId: V1, priceAtAddCents: 1, addedAt: NOW }] }),
      list({
        id: 'b',
        name: 'B',
        isDefault: false,
        items: [{ variantId: V1, priceAtAddCents: 1, addedAt: NOW }],
      }),
    ]);
    expect(book.savedVariants([V1, V2])).toEqual([
      { wishlistId: 'list-1', variantId: V1 },
      { wishlistId: 'b', variantId: V1 },
    ]);
  });
});

describe('wishlistItemView', () => {
  const product = (priceCents: number | null): WishlistProduct => ({
    variantId: V1,
    productId: 'p',
    slug: 'polo',
    published: true,
    productTitle: 'Polo',
    variantTitle: null,
    options: [],
    imageUrl: null,
    imageAlt: null,
    priceCents,
    compareAtPriceCents: null,
    availability: { status: 'in_stock', remaining: null },
    purchasable: priceCents !== null,
  });
  const item = { variantId: V1, priceAtAddCents: 5990, addedAt: NOW };

  it('calcula cuánto bajó', () => {
    expect(wishlistItemView(item, product(4990)).priceDropCents).toBe(1000);
  });

  it('sin baja, sin precio o sin producto no informa baja', () => {
    expect(wishlistItemView(item, product(5990)).priceDropCents).toBeNull();
    expect(wishlistItemView(item, product(6990)).priceDropCents).toBeNull();
    expect(wishlistItemView(item, product(null)).priceDropCents).toBeNull();
    expect(wishlistItemView({ ...item, priceAtAddCents: null }, product(100)).priceDropCents).toBeNull();
    expect(wishlistItemView(item, null)).toEqual({
      variantId: V1,
      addedAt: NOW,
      priceAtAddCents: 5990,
      priceDropCents: null,
      product: null,
    });
  });
});
