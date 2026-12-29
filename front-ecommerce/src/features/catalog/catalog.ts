import { notFound, permanentRedirect } from 'next/navigation';
import { cache } from 'react';
import { ApiError } from '@/lib/api/problem';
import { publicGet, withQuery } from '@/lib/server/shop';
import { type ProductQuestionsDto, type ProductReviewsDto } from '@/generated/store/model';
import { type CatalogFilters, searchQuery } from './query';
import { type CategoryView, type ProductView, type SearchResult } from './types';

/** Lecturas públicas del catálogo (caché de 60 s con la etiqueta `catalog`). */
const TAGS = ['catalog'];

export function searchProducts(filters: CatalogFilters, category?: string): Promise<SearchResult> {
  return publicGet<SearchResult>(withQuery('/store/products', searchQuery(filters, category)), {
    tags: TAGS,
  });
}

export function latestProducts(pageSize = 8): Promise<SearchResult> {
  return publicGet<SearchResult>(withQuery('/store/products', { pageSize, sort: 'newest' }), { tags: TAGS });
}

export const storeCategories = cache(async (): Promise<readonly CategoryView[]> => {
  try {
    return await publicGet<CategoryView[]>('/store/categories', { tags: TAGS });
  } catch (error) {
    if (error instanceof ApiError) return [];
    throw error;
  }
});

/** Ficha por slug: 404 si no existe; 308 al slug nuevo si cambió (el backend responde 301). */
export const productBySlug = cache(async (slug: string, suffix = ''): Promise<ProductView> => {
  try {
    return await publicGet<ProductView>(`/store/products/${encodeURIComponent(slug)}`, { tags: TAGS });
  } catch (error) {
    if (error instanceof ApiError && error.status === 301 && typeof error.problem.slug === 'string') {
      permanentRedirect(`/productos/${error.problem.slug}${suffix}`);
    }
    if (error instanceof ApiError && (error.status === 404 || error.status === 301)) notFound();
    throw error;
  }
});

export const REVIEW_SORTS = ['helpful', 'recent', 'rating_desc', 'rating_asc'] as const;
export type ReviewSort = (typeof REVIEW_SORTS)[number];

export const REVIEW_SORT_LABELS: Readonly<Record<ReviewSort, string>> = {
  helpful: 'Más útiles',
  recent: 'Más recientes',
  rating_desc: 'Mejor calificación',
  rating_asc: 'Peor calificación',
};

export function productReviews(
  slug: string,
  query: { page?: number; pageSize?: number; sort?: ReviewSort; rating?: number } = {},
): Promise<ProductReviewsDto> {
  return publicGet<ProductReviewsDto>(
    withQuery(`/store/products/${encodeURIComponent(slug)}/reviews`, query),
    {
      tags: ['reviews'],
    },
  );
}

export function productQuestions(
  slug: string,
  query: { page?: number; pageSize?: number; sort?: 'recent' | 'answered' } = {},
): Promise<ProductQuestionsDto> {
  return publicGet<ProductQuestionsDto>(
    withQuery(`/store/products/${encodeURIComponent(slug)}/questions`, query),
    {
      tags: ['reviews'],
    },
  );
}
