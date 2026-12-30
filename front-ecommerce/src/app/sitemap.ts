import type { MetadataRoute } from 'next';
import { storeCategories } from '@/features/catalog/catalog';
import { type SearchResult } from '@/features/catalog/types';
import { LEGAL_LINKS } from '@/features/content/content';
import { ApiError } from '@/lib/api/problem';
import { absoluteUrl } from '@/lib/media';
import { publicGet, withQuery } from '@/lib/server/shop';
import { serverEnv } from '@/lib/server/env';

export const revalidate = 3600;

const PAGE = 100;
const MAX_PAGES = 100;

/** Todas las fichas publicadas (de 100 en 100, hasta 10 000). */
async function allProducts(): Promise<string[]> {
  const slugs: string[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await publicGet<SearchResult>(
      withQuery('/store/products', { page, pageSize: PAGE, sort: 'newest' }),
      {
        revalidate: 3600,
        tags: ['catalog'],
      },
    );
    slugs.push(...result.items.map((item) => item.slug));
    if (page * PAGE >= result.total) break;
  }
  return slugs;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const site = serverEnv().SITE_URL;
  const url = (path: string) => absoluteUrl(path, site);
  const [products, categories] = await Promise.all([
    allProducts().catch((error: unknown) => {
      if (error instanceof ApiError) return [];
      throw error;
    }),
    storeCategories(),
  ]);
  return [
    { url: url('/'), changeFrequency: 'daily', priority: 1 },
    { url: url('/productos'), changeFrequency: 'daily', priority: 0.8 },
    ...categories.map((category) => ({
      url: url(`/categorias/${category.slug}`),
      changeFrequency: 'weekly' as const,
      priority: 0.7,
    })),
    ...products.map((slug) => ({
      url: url(`/productos/${slug}`),
      changeFrequency: 'weekly' as const,
      priority: 0.6,
    })),
    ...LEGAL_LINKS.map((link) => ({
      url: url(`/legal/${link.code}`),
      changeFrequency: 'monthly' as const,
      priority: 0.2,
    })),
    { url: url('/libro-de-reclamaciones'), changeFrequency: 'yearly', priority: 0.2 },
    { url: url('/ayuda'), changeFrequency: 'monthly', priority: 0.3 },
    { url: url('/seguimiento'), changeFrequency: 'yearly', priority: 0.3 },
    { url: url('/promociones'), changeFrequency: 'daily', priority: 0.6 },
  ];
}
