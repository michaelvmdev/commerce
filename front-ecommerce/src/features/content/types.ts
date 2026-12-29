/**
 * Respuestas públicas de contenido de back-ecommerce (`/store/legal`, `/store/pages`,
 * `/store/banners`, `/store/menus`, `/store/settings`). Su Swagger no trae esquema (devuelven las
 * vistas del módulo `content`), así que se describen aquí; ver «Contenido» en back-ecommerce/CLAUDE.md.
 */
export interface StoreLegalVersion {
  readonly code: string;
  readonly type: string;
  readonly title: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly effectiveFrom: string;
  /** Markdown. */
  readonly body: string;
  readonly upcoming: { readonly versionNumber: number; readonly effectiveFrom: string } | null;
}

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

export interface StorePage {
  readonly slug: string;
  readonly title: string;
  readonly blocks: readonly PageBlock[];
  readonly seo: { readonly title: string; readonly description: string | null };
  readonly updatedAt: string;
}

export interface StoreBanner {
  readonly id: string;
  readonly title: string | null;
  readonly imageUrl: string;
  readonly altText: string;
  readonly linkUrl: string | null;
}

export type StoreMenuTarget =
  | { readonly type: 'url'; readonly url: string }
  | { readonly type: 'category'; readonly slug: string }
  | { readonly type: 'page'; readonly slug: string };

export interface StoreMenuItem {
  readonly label: string;
  readonly target: StoreMenuTarget | null;
  readonly children: readonly StoreMenuItem[];
}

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
