import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { Ruc } from '@commerce/peru';
import {
  CODE_PATTERN,
  inWindow,
  optionalLink,
  optionalText,
  type PublicationStatus,
  requiredText,
  validLink,
  validWindow,
} from './common';

// ─── Banners ──────────────────────────────────────────────────────────────────

export interface BannerProps {
  readonly id: string;
  /** Dónde se muestra (`home_hero`, `home_secondary`…): lo define el front. */
  readonly placement: string;
  readonly title: string | null;
  readonly imageUrl: string;
  readonly altText: string;
  readonly linkUrl: string | null;
  readonly sortOrder: number;
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
  readonly status: PublicationStatus;
}

export type BannerInput = Omit<BannerProps, 'id' | 'status'>;

/** Banner de la tienda; visible si está publicado y dentro de su vigencia. */
export function validBanner(
  id: string,
  input: BannerInput,
  status: PublicationStatus,
): Result<BannerProps, DomainError> {
  const placement = input.placement.trim();
  if (placement.length > 60 || !CODE_PATTERN.test(placement)) {
    return err(
      DomainError.validation(
        'content.invalid_code',
        'La ubicación solo admite minúsculas, números y "_" (ej. "home_hero")',
      ),
    );
  }
  const title = optionalText(input.title, 160, 'title');
  if (!title.ok) return title;
  const imageUrl = validLink(input.imageUrl, 'imageUrl');
  if (!imageUrl.ok) return imageUrl;
  const altText = requiredText(input.altText, 200, 'altText');
  if (!altText.ok) return altText;
  const linkUrl = optionalLink(input.linkUrl, 'linkUrl');
  if (!linkUrl.ok) return linkUrl;
  const window = validWindow(input.startsAt, input.endsAt, 'startsAt/endsAt');
  if (!window.ok) return window;
  return ok({
    id,
    placement,
    title: title.value,
    imageUrl: imageUrl.value,
    altText: altText.value,
    linkUrl: linkUrl.value,
    sortOrder: Math.trunc(input.sortOrder),
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    status,
  });
}

export function isBannerVisible(banner: BannerProps, now: Date): boolean {
  return banner.status === 'published' && inWindow(now, banner.startsAt, banner.endsAt);
}

// ─── Menús ────────────────────────────────────────────────────────────────────

export const MENU_LIMITS = { items: 80, depth: 2, label: 120 } as const;

/** Destino de un ítem: exactamente uno. */
export type MenuTarget =
  | { readonly type: 'url'; readonly url: string }
  | { readonly type: 'category'; readonly categoryId: string }
  | { readonly type: 'page'; readonly pageId: string };

export interface MenuItemInput {
  readonly label: string;
  readonly target: MenuTarget | null;
  readonly children?: readonly MenuItemInput[];
}

export interface MenuItemProps {
  readonly id: string;
  readonly parentId: string | null;
  readonly label: string;
  readonly target: MenuTarget | null;
  readonly sortOrder: number;
}

/**
 * Árbol de un menú (hasta 2 niveles). Un ítem sin destino solo agrupa hijos. Devuelve las
 * filas planas, padres antes que hijos, para reemplazar el menú completo.
 */
export function flattenMenu(
  items: readonly MenuItemInput[],
  nextId: () => string,
): Result<MenuItemProps[], DomainError> {
  const rows: MenuItemProps[] = [];
  const walk = (
    level: readonly MenuItemInput[],
    parentId: string | null,
    depth: number,
  ): Result<void, DomainError> => {
    if (depth > MENU_LIMITS.depth && level.length > 0) {
      return err(
        DomainError.validation('content.menu_too_deep', `El menú admite hasta ${MENU_LIMITS.depth} niveles`),
      );
    }
    for (const [index, item] of level.entries()) {
      const label = requiredText(item.label, MENU_LIMITS.label, 'label');
      if (!label.ok) return label;
      const children = item.children ?? [];
      if (item.target === null && children.length === 0) {
        return err(
          DomainError.validation(
            'content.menu_item_without_target',
            `"${label.value}" necesita un destino o subítems`,
          ),
        );
      }
      let target = item.target;
      if (target?.type === 'url') {
        const url = validLink(target.url, 'url');
        if (!url.ok) return url;
        target = { type: 'url', url: url.value };
      }
      const id = nextId();
      rows.push({ id, parentId, label: label.value, target, sortOrder: index });
      if (rows.length > MENU_LIMITS.items) {
        return err(
          DomainError.validation('content.menu_too_large', `El menú admite hasta ${MENU_LIMITS.items} ítems`),
        );
      }
      const nested = walk(children, id, depth + 1);
      if (!nested.ok) return nested;
    }
    return ok(undefined);
  };
  const result = walk(items, null, 1);
  return result.ok ? ok(rows) : result;
}

// ─── Datos de la tienda (store_settings) ──────────────────────────────────────

/**
 * Claves conocidas de `store_settings`, todas públicas (la tienda las muestra).
 * `legal_identity` es obligatoria de mostrar (Código del Consumidor): razón social, RUC y
 * dirección. Es una COPIA de la empresa del ERP mientras no llegue por evento.
 */
export const STORE_SETTING_KEYS = ['store_profile', 'contact', 'social', 'legal_identity'] as const;
export type StoreSettingKey = (typeof STORE_SETTING_KEYS)[number];

export interface StoreSettings {
  store_profile: { name: string; tagline: string | null };
  contact: { email: string | null; phone: string | null; whatsapp: string | null; hours: string | null };
  social: {
    facebook: string | null;
    instagram: string | null;
    tiktok: string | null;
    youtube: string | null;
  };
  legal_identity: { legalName: string; ruc: string; fiscalAddress: string };
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Valida el valor de una clave (JSON tal como llega). */
export function validStoreSetting<K extends StoreSettingKey>(
  key: K,
  raw: unknown,
): Result<StoreSettings[K], DomainError> {
  const value =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const text = (field: string) => (typeof value[field] === 'string' ? (value[field] as string) : '');
  const nullable = (field: string) => (typeof value[field] === 'string' ? (value[field] as string) : null);
  const results: Record<string, Result<unknown, DomainError>> = {};

  switch (key) {
    case 'store_profile':
      results.name = requiredText(text('name'), 120, 'name');
      results.tagline = optionalText(nullable('tagline'), 200, 'tagline');
      break;
    case 'contact': {
      const email = optionalText(nullable('email'), 254, 'email');
      results.email =
        email.ok && email.value !== null && !EMAIL_PATTERN.test(email.value)
          ? err(DomainError.validation('content.invalid_text', 'email: correo inválido', { field: 'email' }))
          : email;
      results.phone = optionalText(nullable('phone'), 30, 'phone');
      results.whatsapp = optionalText(nullable('whatsapp'), 30, 'whatsapp');
      results.hours = optionalText(nullable('hours'), 200, 'hours');
      break;
    }
    case 'social':
      for (const network of ['facebook', 'instagram', 'tiktok', 'youtube']) {
        const link = optionalLink(nullable(network), network);
        results[network] =
          link.ok && link.value?.startsWith('/')
            ? err(
                DomainError.validation('content.invalid_link', `${network}: usa la URL https:// del perfil`),
              )
            : link;
      }
      break;
    case 'legal_identity': {
      results.legalName = requiredText(text('legalName'), 200, 'legalName');
      const ruc = Ruc.create(text('ruc'));
      results.ruc = ruc.ok ? ok(ruc.value.value) : ruc;
      results.fiscalAddress = requiredText(text('fiscalAddress'), 250, 'fiscalAddress');
      break;
    }
  }
  const parsed: Record<string, unknown> = {};
  for (const [field, result] of Object.entries(results)) {
    if (!result.ok) return result;
    parsed[field] = result.value;
  }
  return ok(parsed as StoreSettings[K]);
}
