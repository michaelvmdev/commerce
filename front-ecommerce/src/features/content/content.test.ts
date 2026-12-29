import { describe, expect, it, vi } from 'vitest';
import { ubigeoPath } from '@/app/api/ubigeos/[...path]/route';
import { toNavItems } from '@/features/layout/nav';

vi.mock('@/lib/server/shop', () => ({ publicGet: vi.fn() }));
const { publicGet } = await import('@/lib/server/shop');
const { menuHref, storeBanners, storeMenu, storeName, storeSettings } = await import('./content');
const { ApiError } = await import('@/lib/api/problem');

describe('contenido', () => {
  it('arma los enlaces del menú', () => {
    expect(menuHref({ type: 'url', url: '/promociones' })).toBe('/promociones');
    expect(menuHref({ type: 'category', slug: 'polos' })).toBe('/categorias/polos');
    expect(menuHref({ type: 'page', slug: 'faq' })).toBe('/paginas/faq');
    expect(menuHref(null)).toBeNull();
    expect(
      toNavItems([
        {
          label: 'Ayuda',
          target: null,
          children: [{ label: 'FAQ', target: { type: 'page', slug: 'faq' }, children: [] }],
        },
      ]),
    ).toEqual([
      { label: 'Ayuda', href: null, children: [{ label: 'FAQ', href: '/paginas/faq', children: [] }] },
    ]);
  });

  it('si el backend falla, el marco se arma vacío', async () => {
    vi.mocked(publicGet).mockRejectedValue(new ApiError({ status: 502 }));
    expect(await storeSettings()).toEqual({});
    expect(await storeMenu('header')).toEqual([]);
    expect(await storeBanners('home_hero')).toEqual([]);
    expect(storeName({})).toBe('Tienda');
    vi.mocked(publicGet).mockRejectedValue(new TypeError('bug'));
    await expect(storeSettings()).rejects.toBeInstanceOf(TypeError);
  });

  it('pide el contenido con la etiqueta de caché', async () => {
    vi.mocked(publicGet).mockResolvedValue([]);
    await storeBanners('home hero');
    expect(publicGet).toHaveBeenCalledWith('/store/banners?placement=home%20hero', { tags: ['content'] });
    expect(storeName({ store_profile: { name: 'Mi tienda', tagline: null } })).toBe('Mi tienda');
  });

  it('solo reenvía las rutas válidas de Ubigeo', () => {
    expect(ubigeoPath(['departments'])).toBe('/store/ubigeos/departments');
    expect(ubigeoPath(['departments', '15', 'provinces'])).toBe('/store/ubigeos/departments/15/provinces');
    expect(ubigeoPath(['provinces', '1501', 'districts'])).toBe('/store/ubigeos/provinces/1501/districts');
    expect(ubigeoPath(['provinces', '15', 'districts'])).toBeNull();
    expect(ubigeoPath(['departments', '..', 'provinces'])).toBeNull();
    expect(ubigeoPath(['x'])).toBeNull();
  });
});
