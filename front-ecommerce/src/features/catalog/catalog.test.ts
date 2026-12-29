import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/problem';
import { RedirectError } from '@/test/next-mocks';

vi.mock('@/lib/server/shop', async (original) => ({ ...(await original<object>()), publicGet: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new RedirectError('404');
  },
  permanentRedirect: (location: string) => {
    throw new RedirectError(location);
  },
}));
vi.mock('react', async (original) => ({ ...(await original<typeof React>()), cache: <T>(fn: T) => fn }));

const { publicGet } = await import('@/lib/server/shop');
const catalog = await import('./catalog');
const { parseCatalogFilters } = await import('./query');

beforeEach(() => {
  vi.mocked(publicGet).mockReset();
});

describe('catálogo', () => {
  it('busca con los filtros y la categoría', async () => {
    vi.mocked(publicGet).mockResolvedValue({ items: [] });
    await catalog.searchProducts(parseCatalogFilters({ q: 'polo', marca: ['a', 'b'] }), 'polos');
    expect(publicGet).toHaveBeenCalledWith(
      '/store/products?page=1&pageSize=24&q=polo&category=polos&brand=a%2Cb',
      { tags: ['catalog'] },
    );
    await catalog.latestProducts(4);
    expect(publicGet).toHaveBeenLastCalledWith('/store/products?pageSize=4&sort=newest', {
      tags: ['catalog'],
    });
  });

  it('ficha: 301 → slug nuevo, 404 → no encontrada', async () => {
    vi.mocked(publicGet).mockRejectedValueOnce(new ApiError({ status: 301, slug: 'nuevo' }));
    await expect(catalog.productBySlug('viejo', '?variante=1')).rejects.toMatchObject({
      location: '/productos/nuevo?variante=1',
    });
    vi.mocked(publicGet).mockRejectedValueOnce(new ApiError({ status: 404 }));
    await expect(catalog.productBySlug('x')).rejects.toMatchObject({ location: '404' });
    vi.mocked(publicGet).mockRejectedValueOnce(new ApiError({ status: 502 }));
    await expect(catalog.productBySlug('x')).rejects.toBeInstanceOf(ApiError);
    vi.mocked(publicGet).mockResolvedValueOnce({ slug: 'polo' });
    expect(await catalog.productBySlug('polo')).toEqual({ slug: 'polo' });
    expect(publicGet).toHaveBeenLastCalledWith('/store/products/polo', { tags: ['catalog'] });
  });

  it('categorías vacías si el backend falla; reseñas y preguntas con su consulta', async () => {
    vi.mocked(publicGet).mockRejectedValueOnce(new ApiError({ status: 502 }));
    expect(await catalog.storeCategories()).toEqual([]);
    vi.mocked(publicGet).mockRejectedValueOnce(new TypeError('bug'));
    await expect(catalog.storeCategories()).rejects.toBeInstanceOf(TypeError);
    vi.mocked(publicGet).mockResolvedValue({});
    await catalog.productReviews('polo', { sort: 'recent', rating: 5 });
    expect(publicGet).toHaveBeenLastCalledWith('/store/products/polo/reviews?sort=recent&rating=5', {
      tags: ['reviews'],
    });
    await catalog.productQuestions('polo', { page: 2 });
    expect(publicGet).toHaveBeenLastCalledWith('/store/products/polo/questions?page=2', {
      tags: ['reviews'],
    });
  });
});
