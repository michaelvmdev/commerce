import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/problem';
import { cookieJar, RedirectError } from '@/test/next-mocks';
import { type WishlistItemDto } from '@/generated/store/model';

const jar = cookieJar();
vi.mock('next/headers', () => ({ cookies: async () => jar }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new RedirectError('404');
  },
}));
vi.mock('@/lib/server/shop', () => ({ shopCall: vi.fn(), shopFetch: vi.fn() }));

const { shopCall, shopFetch } = await import('@/lib/server/shop');
const actions = await import('./actions');
const reads = await import('./wishlist');
const schema = await import('./schema');

const LIST = '01a2c067-e222-74d5-8d5a-ef9fe4f45a75';
const OTHER = '01a2c067-e222-74d5-8d5a-ef9fe4f45a76';
const VARIANT = '01a2c04f-160c-716b-a628-4404f824ed00';
const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345';
const notFound = expect.objectContaining({ location: '404' });
const problem = (status: number, code: string) => ({
  ok: false as const,
  problem: { type: 'about:blank', title: 'x', status, code, detail: 'Ya tienes una lista con ese nombre' },
});

function item(overrides: Partial<WishlistItemDto> = {}): WishlistItemDto {
  return {
    variantId: VARIANT,
    addedAt: '2027-01-01T15:00:00Z',
    priceAtAddCents: 5990,
    priceDropCents: null,
    product: {
      productId: 'p',
      slug: 'polo-basico',
      published: true,
      productTitle: 'Polo básico',
      variantTitle: null,
      options: [
        { name: 'Color', value: 'Rojo' },
        { name: 'Talla', value: 'M' },
      ],
      imageUrl: null,
      imageAlt: null,
      priceCents: 5990,
      compareAtPriceCents: null,
      availability: { status: 'in_stock', remaining: null },
      purchasable: true,
    },
    ...overrides,
  };
}

beforeEach(() => {
  jar.values.clear();
  vi.mocked(shopCall).mockReset();
  vi.mocked(shopFetch).mockReset();
});

describe('presentación', () => {
  it('baja de precio, enlace, variante y cantidad', () => {
    expect(schema.priceDropLabel(item({ priceDropCents: 1000 }))?.replace(/\s/g, ' ')).toBe(
      'Bajó S/ 10.00 desde que lo guardaste',
    );
    expect(schema.priceDropLabel(item())).toBeNull();
    expect(schema.itemHref(item())).toBe(`/productos/polo-basico?variante=${VARIANT}`);
    expect(schema.itemHref(item({ product: { ...item().product, published: false } }))).toBeNull();
    expect(schema.variantLabel(item())).toBe('Rojo / M');
    expect(schema.variantLabel(item({ product: { ...item().product, variantTitle: 'Azul / L' } }))).toBe(
      'Azul / L',
    );
    expect(schema.variantLabel(item({ product: { ...item().product, options: [] } }))).toBeNull();
    expect(schema.itemCountLabel(1)).toBe('1 producto');
    expect(schema.itemCountLabel(3)).toBe('3 productos');
    expect(schema.sharedPath(TOKEN)).toBe(`/listas/${TOKEN}`);
  });

  it('savedIn dice en qué lista está la variante', () => {
    const state = { lists: [], saved: [{ wishlistId: LIST, variantId: VARIANT }] };
    expect(schema.savedIn(state, VARIANT)).toBe(LIST);
    expect(schema.savedIn(state, OTHER)).toBeNull();
    expect(schema.savedIn(null, VARIANT)).toBeNull();
  });

  it('valida el nombre de la lista', () => {
    expect(schema.wishlistNameSchema.parse('  Regalos ')).toBe('Regalos');
    expect(schema.wishlistNameSchema.safeParse(' ').success).toBe(false);
    expect(schema.wishlistNameSchema.safeParse('x'.repeat(81)).success).toBe(false);
  });
});

describe('acciones', () => {
  it('el estado del corazón sin sesión es null y no llama al backend', async () => {
    expect(await actions.wishlistState([VARIANT])).toEqual({ ok: true, data: null });
    expect(shopCall).not.toHaveBeenCalled();
  });

  it('el estado del corazón con sesión; un 401 cuenta como sin sesión', async () => {
    jar.values.set('sf_access', 'jwt');
    const state = { lists: [{ id: LIST, name: 'Mi lista', isDefault: true }], saved: [] };
    vi.mocked(shopCall).mockResolvedValueOnce({ ok: true, value: state });
    expect(await actions.wishlistState([VARIANT, 'no-es-uuid'])).toEqual({ ok: true, data: state });
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/wishlists/saved?variantIds=${VARIANT}`);
    vi.mocked(shopCall).mockResolvedValueOnce(problem(401, 'auth'));
    expect(await actions.wishlistState([VARIANT])).toEqual({ ok: true, data: null });
    vi.mocked(shopCall).mockResolvedValueOnce(problem(503, 'x'));
    expect((await actions.wishlistState([VARIANT])).ok).toBe(false);
  });

  it('guardar pide sesión y manda la lista solo si se eligió', async () => {
    expect(await actions.addToWishlist(VARIANT)).toMatchObject({ ok: false, loginRequired: true });
    expect((await actions.addToWishlist('x')).ok).toBe(false);
    jar.values.set('sf_access', 'jwt');
    const change = { wishlistId: LIST, added: true, shareToken: null };
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: change });
    expect(await actions.addToWishlist(VARIANT)).toEqual({ ok: true, data: change });
    expect(shopCall).toHaveBeenLastCalledWith('/customers/me/wishlists/items', {
      method: 'POST',
      body: { variantId: VARIANT },
    });
    await actions.addToWishlist(VARIANT, LIST);
    expect(shopCall).toHaveBeenLastCalledWith('/customers/me/wishlists/items', {
      method: 'POST',
      body: { variantId: VARIANT, wishlistId: LIST },
    });
  });

  it('quitar, mover, renombrar, borrar y dejar de compartir', async () => {
    vi.mocked(shopCall).mockResolvedValue({ ok: true, value: undefined });
    expect(await actions.removeFromWishlist(LIST, VARIANT)).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/wishlists/${LIST}/items/${VARIANT}`, {
      method: 'DELETE',
      auth: 'required',
    });
    expect(await actions.moveWishlistItem(LIST, VARIANT, OTHER)).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/wishlists/${LIST}/items/${VARIANT}/move`, {
      method: 'POST',
      auth: 'required',
      body: { targetWishlistId: OTHER },
    });
    expect(await actions.renameWishlist(LIST, ' Navidad ')).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/wishlists/${LIST}`, {
      method: 'PATCH',
      auth: 'required',
      body: { name: 'Navidad' },
    });
    expect(await actions.deleteWishlist(LIST)).toEqual({ ok: true, data: null });
    expect(await actions.unshareWishlist(LIST)).toEqual({ ok: true, data: null });
    expect(shopCall).toHaveBeenLastCalledWith(`/customers/me/wishlists/${LIST}/share`, {
      method: 'DELETE',
      auth: 'required',
    });
  });

  it('valida los ids y los nombres antes de llamar', async () => {
    expect((await actions.removeFromWishlist('x', VARIANT)).ok).toBe(false);
    expect((await actions.moveWishlistItem(LIST, VARIANT, 'x')).ok).toBe(false);
    expect((await actions.renameWishlist(LIST, ' ')).ok).toBe(false);
    expect((await actions.renameWishlist('x', 'A')).ok).toBe(false);
    expect((await actions.deleteWishlist('x')).ok).toBe(false);
    expect((await actions.shareWishlist('x')).ok).toBe(false);
    expect((await actions.unshareWishlist('x')).ok).toBe(false);
    expect((await actions.createWishlist('')).ok).toBe(false);
    expect(shopCall).not.toHaveBeenCalled();
  });

  it('crear y compartir devuelven lo que la pantalla necesita, y los errores el mensaje', async () => {
    vi.mocked(shopCall).mockResolvedValueOnce({
      ok: true,
      value: { wishlistId: LIST, added: null, shareToken: null },
    });
    expect(await actions.createWishlist('Regalos')).toEqual({ ok: true, data: { wishlistId: LIST } });
    vi.mocked(shopCall).mockResolvedValueOnce(problem(409, 'wishlists.name_taken'));
    expect(await actions.createWishlist('Regalos')).toMatchObject({
      ok: false,
      code: 'wishlists.name_taken',
      message: 'Ya tienes una lista con ese nombre',
    });
    vi.mocked(shopCall).mockResolvedValueOnce({
      ok: true,
      value: { wishlistId: LIST, added: null, shareToken: TOKEN },
    });
    expect(await actions.shareWishlist(LIST)).toEqual({ ok: true, data: { shareToken: TOKEN } });
    vi.mocked(shopCall).mockResolvedValueOnce({
      ok: true,
      value: { wishlistId: LIST, added: null, shareToken: null },
    });
    expect((await actions.shareWishlist(LIST)).ok).toBe(false);
    vi.mocked(shopCall).mockResolvedValueOnce(problem(404, 'wishlists.not_found'));
    expect((await actions.shareWishlist(LIST)).ok).toBe(false);
  });
});

describe('lecturas', () => {
  it('mis listas y el detalle con sesión obligatoria', async () => {
    vi.mocked(shopFetch).mockResolvedValue([]);
    await reads.myWishlists();
    expect(shopFetch).toHaveBeenLastCalledWith('/customers/me/wishlists', { auth: 'required' });
    await reads.myWishlist(LIST);
    expect(shopFetch).toHaveBeenLastCalledWith(`/customers/me/wishlists/${LIST}`, { auth: 'required' });
    await expect(reads.myWishlist('x')).rejects.toEqual(notFound);
  });

  it('la compartida sin sesión; enlace inválido o 404 → no encontrada', async () => {
    vi.mocked(shopFetch).mockResolvedValueOnce({ name: 'Navidad', items: [] });
    expect(await reads.sharedWishlist(TOKEN)).toEqual({ name: 'Navidad', items: [] });
    expect(shopFetch).toHaveBeenLastCalledWith(`/store/wishlists/shared/${TOKEN}`, {
      auth: 'none',
      cartToken: null,
    });
    await expect(reads.sharedWishlist('corto')).rejects.toEqual(notFound);
    vi.mocked(shopFetch).mockRejectedValueOnce(
      new ApiError({ type: 'about:blank', title: 'x', status: 404, code: 'wishlists.shared_not_found' }),
    );
    await expect(reads.sharedWishlist(TOKEN)).rejects.toEqual(notFound);
    vi.mocked(shopFetch).mockRejectedValueOnce(new Error('caído'));
    await expect(reads.sharedWishlist(TOKEN)).rejects.toThrow('caído');
  });
});
