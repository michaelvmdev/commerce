import { notFound } from 'next/navigation';
import { ApiError } from '@/lib/api/problem';
import { publicGet } from '@/lib/server/shop';
import {
  type StoreBanner,
  type StoreLegalVersion,
  type PageBlock,
  type StoreMenuItem,
  type StoreMenuTarget,
  type StorePage,
  type StoreSettings,
} from './types';

/**
 * Lecturas del contenido para el marco y las páginas. Si el backend no responde, el marco se arma
 * igual (sin menús ni datos), para que la tienda no caiga por un error del contenido.
 */
async function orEmpty<T>(load: () => Promise<T>, empty: T): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof ApiError) return empty;
    throw error;
  }
}

export function storeSettings(): Promise<StoreSettings> {
  return orEmpty(() => publicGet<StoreSettings>('/store/settings', { tags: ['content'] }), {});
}

export function storeMenu(code: 'header' | 'footer'): Promise<readonly StoreMenuItem[]> {
  return orEmpty(() => publicGet<StoreMenuItem[]>(`/store/menus/${code}`, { tags: ['content'] }), []);
}

export function storeBanners(placement: string): Promise<readonly StoreBanner[]> {
  return orEmpty(
    () =>
      publicGet<StoreBanner[]>(`/store/banners?placement=${encodeURIComponent(placement)}`, {
        tags: ['content'],
      }),
    [],
  );
}

/** Enlace de un ítem de menú: URL tal cual, categoría o página de la tienda. */
export function menuHref(target: StoreMenuTarget | null): string | null {
  if (target === null) return null;
  switch (target.type) {
    case 'url':
      return target.url;
    case 'category':
      return `/categorias/${target.slug}`;
    case 'page':
      return `/paginas/${target.slug}`;
  }
}

export function storeName(settings: StoreSettings): string {
  return settings.store_profile?.name ?? 'Tienda';
}

/** Códigos de los textos legales de la semilla y su ruta en la tienda. */
export const LEGAL_LINKS = [
  { code: 'terms', label: 'Términos y condiciones' },
  { code: 'privacy', label: 'Política de privacidad' },
  { code: 'returns_policy', label: 'Cambios y devoluciones' },
  { code: 'shipping_policy', label: 'Envíos' },
  { code: 'cookies', label: 'Cookies' },
] as const;

const CODE = /^[a-z][a-z0-9_-]{0,60}$/;

/** 404 de la tienda si el backend no tiene el contenido (o la ruta trae algo inválido). */
async function orNotFound<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }
}

/** Texto legal vigente o una versión anterior (los textos publicados son inmutables). */
export async function legalText(code: string, versionNumber?: number): Promise<StoreLegalVersion> {
  if (!CODE.test(code)) notFound();
  if (versionNumber !== undefined && (!Number.isInteger(versionNumber) || versionNumber < 1)) notFound();
  const path =
    versionNumber === undefined ? `/store/legal/${code}` : `/store/legal/${code}/versions/${versionNumber}`;
  return orNotFound(() => publicGet<StoreLegalVersion>(path, { tags: ['content', `legal:${code}`] }));
}

/** Página por bloques publicada desde el backoffice. */
export async function storePage(slug: string): Promise<StorePage> {
  if (!CODE.test(slug)) notFound();
  return orNotFound(() =>
    publicGet<StorePage>(`/store/pages/${slug}`, { tags: ['content', `page:${slug}`] }),
  );
}

/** JSON-LD `FAQPage` con las preguntas de la página (si las tiene). */
export function faqJsonLd(blocks: readonly PageBlock[]): Record<string, unknown> | null {
  const items = blocks.flatMap((block) => (block.type === 'faq' ? block.items : []));
  if (items.length === 0) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
}
