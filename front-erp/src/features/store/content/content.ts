import type { FieldSpec } from '@/components/action/fields';
import type { Tab } from '@/components/filters';
import type { LabelMap } from '@/lib/labels';

// ─── Textos legales ────────────────────────────────────────────────────────────

export interface LegalVersionRef {
  readonly id: string;
  readonly versionNumber: number;
  readonly effectiveFrom: string;
}

export interface LegalDocumentRow {
  readonly code: string;
  readonly type: string;
  readonly title: string;
  readonly current: LegalVersionRef | null;
  readonly scheduled: LegalVersionRef | null;
  readonly draft: LegalVersionRef | null;
}

export interface LegalVersion {
  readonly id: string;
  readonly versionNumber: number;
  readonly body: string;
  readonly summaryOfChanges: string | null;
  readonly effectiveFrom: string;
  readonly publishedAt: string | null;
  readonly publishedByStaffId: string | null;
  readonly createdAt: string;
}

export interface LegalDocument {
  readonly code: string;
  readonly type: string;
  readonly title: string;
  /** La más reciente primero. */
  readonly versions: readonly LegalVersion[];
}

export const LEGAL_TYPE: LabelMap = {
  terms: ['Términos y condiciones'],
  privacy: ['Privacidad'],
  returns_policy: ['Cambios y devoluciones'],
  shipping_policy: ['Envíos'],
  cookies: ['Cookies'],
  promotion_terms: ['T&C de promoción', 'secondary'],
  complaints_book_info: ['Libro de Reclamaciones'],
  other: ['Otro', 'outline'],
};

export const VERSION_STATE: LabelMap = {
  draft: ['Borrador', 'outline'],
  scheduled: ['Programada', 'warning'],
  current: ['Vigente', 'success'],
  past: ['Reemplazada', 'outline'],
};

/**
 * Estado de cada versión: borrador sin publicar, programada (publicada con vigencia futura),
 * vigente (la última publicada que ya rige) o reemplazada.
 */
export function legalVersionState(versions: readonly LegalVersion[], now: Date): Map<string, string> {
  const states = new Map<string, string>();
  let currentFound = false;
  for (const version of versions) {
    if (version.publishedAt === null) states.set(version.id, 'draft');
    else if (new Date(version.effectiveFrom) > now) states.set(version.id, 'scheduled');
    else if (!currentFound) {
      states.set(version.id, 'current');
      currentFound = true;
    } else states.set(version.id, 'past');
  }
  return states;
}

export const NEW_LEGAL_FIELDS: FieldSpec[] = [
  {
    name: 'code',
    label: 'Código',
    required: true,
    maxLength: 60,
    placeholder: 'promo_cyber',
    help: 'Minúsculas, números y "_"; no cambia',
  },
  {
    name: 'type',
    label: 'Tipo',
    kind: 'select',
    required: true,
    options: Object.entries(LEGAL_TYPE).map(([value, [label]]) => ({ value, label })),
    defaultValue: 'promotion_terms',
  },
  { name: 'title', label: 'Título', required: true, maxLength: 160 },
];

export function legalDraftFields(draft?: LegalVersion, base?: LegalVersion): FieldSpec[] {
  return [
    {
      name: 'body',
      label: 'Texto (Markdown)',
      kind: 'textarea',
      required: true,
      wide: true,
      defaultValue: draft?.body ?? base?.body,
      help: 'Al publicarse queda inmutable',
    },
    {
      name: 'summaryOfChanges',
      label: 'Resumen de cambios',
      kind: 'textarea',
      maxLength: 1000,
      emptyAs: 'null',
      defaultValue: draft?.summaryOfChanges,
      help: 'Lo que cambió respecto de la versión anterior',
    },
    {
      name: 'effectiveFrom',
      label: 'Rige desde',
      kind: 'datetime',
      emptyAs: 'null',
      defaultValue: draft?.effectiveFrom,
      help: 'Vacío o en el pasado: desde que se publique. Nunca antes que la última publicada.',
    },
  ];
}

// ─── Páginas ───────────────────────────────────────────────────────────────────

export type PageBlock =
  | { readonly type: 'text'; readonly markdown: string }
  | {
      readonly type: 'image';
      readonly url: string;
      readonly alt: string;
      readonly caption: string | null;
      readonly linkUrl: string | null;
    }
  | {
      readonly type: 'faq';
      readonly items: readonly { readonly question: string; readonly answer: string }[];
    };

export interface PageRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly status: string;
  readonly publishAt: string | null;
  readonly unpublishAt: string | null;
  readonly publishedAt: string | null;
  readonly updatedAt: string;
  readonly version: number;
}

export interface StorePage extends PageRow {
  readonly blocks: readonly PageBlock[];
  readonly seoTitle: string | null;
  readonly seoDescription: string | null;
}

export const PUBLICATION_STATUS: LabelMap = {
  draft: ['Borrador', 'outline'],
  published: ['Publicada', 'success'],
  hidden: ['Oculta', 'warning'],
};

export const BANNER_STATUS: LabelMap = {
  draft: ['Borrador', 'outline'],
  published: ['Publicado', 'success'],
  hidden: ['Oculto', 'warning'],
};

export const NEW_PAGE_FIELDS: FieldSpec[] = [
  { name: 'title', label: 'Título', required: true, maxLength: 160 },
  {
    name: 'slug',
    label: 'Dirección',
    required: true,
    maxLength: 120,
    placeholder: 'preguntas-frecuentes',
    help: 'Minúsculas y guiones: /paginas/<dirección>',
  },
];

const BLOCKS_EXAMPLE = [
  { type: 'text', markdown: '## Título\n\nTexto en **Markdown**.' },
  { type: 'image', url: '/api/v1/files/<id>', alt: 'Descripción de la imagen', caption: null, linkUrl: null },
  { type: 'faq', items: [{ question: '¿Pregunta?', answer: 'Respuesta.' }] },
];

export function pageFields(page: StorePage): FieldSpec[] {
  return [
    { name: 'title', label: 'Título', required: true, maxLength: 160, defaultValue: page.title },
    {
      name: 'slug',
      label: 'Dirección',
      required: true,
      maxLength: 120,
      defaultValue: page.slug,
      help: 'Si ya se publicó, la anterior redirige a la nueva',
    },
    { name: 'seoTitle', label: 'Título SEO', maxLength: 70, emptyAs: 'null', defaultValue: page.seoTitle },
    {
      name: 'seoDescription',
      label: 'Descripción SEO',
      kind: 'textarea',
      maxLength: 160,
      emptyAs: 'null',
      defaultValue: page.seoDescription,
    },
    {
      name: 'publishAt',
      label: 'Publicar desde',
      kind: 'datetime',
      emptyAs: 'null',
      defaultValue: page.publishAt,
    },
    {
      name: 'unpublishAt',
      label: 'Retirar el',
      kind: 'datetime',
      emptyAs: 'null',
      defaultValue: page.unpublishAt,
    },
    {
      name: 'blocks',
      label: 'Bloques (JSON)',
      kind: 'json',
      wide: true,
      defaultValue: page.blocks.length > 0 ? page.blocks : BLOCKS_EXAMPLE,
      help: 'Lista de bloques `text` (Markdown), `image` (con alt) y `faq`, hasta 50. Las imágenes se suben en Banners → Subir imagen.',
    },
  ];
}

// ─── Banners ───────────────────────────────────────────────────────────────────

export interface Banner {
  readonly id: string;
  readonly placement: string;
  readonly title: string | null;
  readonly imageUrl: string;
  readonly altText: string;
  readonly linkUrl: string | null;
  readonly sortOrder: number;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly status: string;
}

export const PLACEMENTS = [
  { value: 'home_hero', label: 'Inicio: principal' },
  { value: 'home_secondary', label: 'Inicio: secundario' },
] as const;

export function bannerFields(banner?: Banner): FieldSpec[] {
  return [
    {
      name: 'placement',
      label: 'Ubicación',
      required: true,
      maxLength: 60,
      defaultValue: banner?.placement ?? 'home_hero',
      suggestions: PLACEMENTS,
      help: 'La define el front de la tienda',
    },
    { name: 'title', label: 'Título', maxLength: 160, emptyAs: 'null', defaultValue: banner?.title },
    {
      name: 'imageUrl',
      label: 'Imagen (URL)',
      required: true,
      defaultValue: banner?.imageUrl,
      help: 'La que da «Subir imagen», o una https://',
    },
    {
      name: 'altText',
      label: 'Texto alternativo',
      required: true,
      maxLength: 200,
      defaultValue: banner?.altText,
    },
    {
      name: 'linkUrl',
      label: 'Enlace',
      emptyAs: 'null',
      defaultValue: banner?.linkUrl,
      placeholder: '/categorias/polos',
      help: 'Relativo (/…) o https://',
    },
    { name: 'sortOrder', label: 'Orden', kind: 'integer', min: 0, defaultValue: banner?.sortOrder ?? 0 },
    { name: 'startsAt', label: 'Desde', kind: 'datetime', emptyAs: 'null', defaultValue: banner?.startsAt },
    { name: 'endsAt', label: 'Hasta', kind: 'datetime', emptyAs: 'null', defaultValue: banner?.endsAt },
  ];
}

export const IMAGE_UPLOAD_FIELDS: FieldSpec[] = [
  { name: 'file', label: 'Imagen', kind: 'file', required: true, accept: 'image/*', help: 'Hasta 10 MB' },
];

// ─── Menús ─────────────────────────────────────────────────────────────────────

export type MenuTarget =
  | { readonly type: 'url'; readonly url: string }
  | { readonly type: 'category'; readonly categoryId: string }
  | { readonly type: 'page'; readonly pageId: string };

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly target: MenuTarget | null;
  readonly children: readonly MenuItem[];
}

export interface Menu {
  readonly code: string;
  readonly name: string;
  readonly items: readonly MenuItem[];
}

export const MENU_CODES = ['header', 'footer'] as const;

interface MenuItemInput {
  readonly label: string;
  readonly target: MenuTarget | null;
  readonly children?: readonly MenuItemInput[];
}

/** El árbol tal como se envía (sin ids), para editarlo en JSON. */
export function menuInput(items: readonly MenuItem[]): MenuItemInput[] {
  return items.map((item) => ({
    label: item.label,
    target: item.target,
    ...(item.children.length > 0 ? { children: menuInput(item.children) } : {}),
  }));
}

const MENU_EXAMPLE: MenuItemInput[] = [
  { label: 'Novedades', target: { type: 'url', url: '/productos?orden=newest' } },
  {
    label: 'Ayuda',
    target: null,
    children: [{ label: 'Preguntas frecuentes', target: { type: 'page', pageId: '<id de la página>' } }],
  },
];

export function menuFields(menu: Menu): FieldSpec[] {
  return [
    {
      name: 'items',
      label: 'Ítems (JSON)',
      kind: 'json',
      required: true,
      wide: true,
      defaultValue: (menu.items.length > 0
        ? menuInput(menu.items)
        : MENU_EXAMPLE) as unknown as readonly Readonly<Record<string, unknown>>[],
      help: 'Hasta 2 niveles y 80 ítems. Destino `url` (/… o https://), `category` (categoryId) o `page` (pageId); null para un grupo.',
    },
  ];
}

export function describeTarget(
  target: MenuTarget | null,
  names: { readonly categories: ReadonlyMap<string, string>; readonly pages: ReadonlyMap<string, string> },
): string {
  if (target === null) return 'Grupo';
  if (target.type === 'url') return target.url;
  if (target.type === 'category')
    return `Categoría: ${names.categories.get(target.categoryId) ?? target.categoryId}`;
  return `Página: ${names.pages.get(target.pageId) ?? target.pageId}`;
}

// ─── Datos de la tienda ────────────────────────────────────────────────────────

export interface StoreSettings {
  readonly store_profile?: { readonly name: string; readonly tagline: string | null };
  readonly contact?: {
    readonly email: string | null;
    readonly phone: string | null;
    readonly whatsapp: string | null;
    readonly hours: string | null;
  };
  readonly social?: {
    readonly facebook: string | null;
    readonly instagram: string | null;
    readonly tiktok: string | null;
    readonly youtube: string | null;
  };
  readonly legal_identity?: {
    readonly legalName: string;
    readonly ruc: string;
    readonly fiscalAddress: string;
  };
}

const optional = (
  name: string,
  label: string,
  value: string | null | undefined,
  extra: Partial<FieldSpec> = {},
) =>
  ({
    name: `value.${name}`,
    label,
    emptyAs: 'null',
    defaultValue: value ?? null,
    ...extra,
  }) satisfies FieldSpec;

export function storeProfileFields(settings: StoreSettings): FieldSpec[] {
  return [
    {
      name: 'value.name',
      label: 'Nombre de la tienda',
      required: true,
      maxLength: 80,
      defaultValue: settings.store_profile?.name,
    },
    optional('tagline', 'Lema', settings.store_profile?.tagline, { maxLength: 160 }),
  ];
}

export function contactFields(settings: StoreSettings): FieldSpec[] {
  const contact = settings.contact;
  return [
    optional('email', 'Correo', contact?.email, { kind: 'email' }),
    optional('phone', 'Teléfono', contact?.phone),
    optional('whatsapp', 'WhatsApp', contact?.whatsapp),
    optional('hours', 'Horario de atención', contact?.hours, { placeholder: 'Lun a vie de 9:00 a 18:00' }),
  ];
}

export function socialFields(settings: StoreSettings): FieldSpec[] {
  const social = settings.social;
  return [
    optional('facebook', 'Facebook', social?.facebook, { placeholder: 'https://' }),
    optional('instagram', 'Instagram', social?.instagram, { placeholder: 'https://' }),
    optional('tiktok', 'TikTok', social?.tiktok, { placeholder: 'https://' }),
    optional('youtube', 'YouTube', social?.youtube, { placeholder: 'https://' }),
  ];
}

export function contentTabs(active: 'legal' | 'pages' | 'banners' | 'menus' | 'settings'): Tab[] {
  return [
    { href: '/tienda/contenido', label: 'Textos legales', active: active === 'legal' },
    { href: '/tienda/contenido/paginas', label: 'Páginas', active: active === 'pages' },
    { href: '/tienda/contenido/banners', label: 'Banners', active: active === 'banners' },
    { href: '/tienda/contenido/menus', label: 'Menús', active: active === 'menus' },
    { href: '/tienda/contenido/datos', label: 'Datos de la tienda', active: active === 'settings' },
  ];
}
