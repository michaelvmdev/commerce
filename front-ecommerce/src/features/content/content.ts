import { ApiError } from '@/lib/api/problem';
import { publicGet } from '@/lib/server/shop';
import { type StoreBanner, type StoreMenuItem, type StoreMenuTarget, type StoreSettings } from './types';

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
