import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';
import { CLOCK } from '../../../shared/application/tokens';
import { type PublicationStatus } from '../domain/common';
import { type LegalDocumentType, type LegalVersionProps } from '../domain/legal-document';
import { type PageBlock, type PageProps } from '../domain/page';
import { type BannerProps, type MenuTarget, type StoreSettings } from '../domain/site';

// ─── Vistas ───────────────────────────────────────────────────────────────────

export interface LegalVersionRef {
  readonly id: string;
  readonly versionNumber: number;
  readonly effectiveFrom: Date;
}

export interface LegalDocumentSummary {
  readonly code: string;
  readonly type: LegalDocumentType;
  readonly title: string;
  readonly current: LegalVersionRef | null;
  /** Publicada con vigencia futura. */
  readonly scheduled: LegalVersionRef | null;
  readonly draft: LegalVersionRef | null;
}

export interface LegalDocumentDetail {
  readonly code: string;
  readonly type: LegalDocumentType;
  readonly title: string;
  /** Todas, la más reciente primero. */
  readonly versions: readonly LegalVersionProps[];
}

export interface StoreLegalVersion {
  readonly code: string;
  readonly type: LegalDocumentType;
  readonly title: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly effectiveFrom: Date;
  readonly body: string;
  /** Versión ya publicada que regirá después (aviso de cambios). */
  readonly upcoming: { readonly versionNumber: number; readonly effectiveFrom: Date } | null;
}

export interface PageSummary {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly status: PublicationStatus;
  readonly publishAt: Date | null;
  readonly unpublishAt: Date | null;
  readonly publishedAt: Date | null;
  readonly updatedAt: Date;
  readonly version: number;
}

export type PageDetail = PageProps & { readonly updatedAt: Date };

export interface StorePage {
  readonly slug: string;
  readonly title: string;
  readonly blocks: readonly PageBlock[];
  readonly seo: { readonly title: string; readonly description: string | null };
  readonly updatedAt: Date;
}

export type StorePageLookup =
  { readonly kind: 'page'; readonly page: StorePage } | { readonly kind: 'redirect'; readonly slug: string };

/** Ítem tal como está guardado, con el estado de su destino. */
export interface MenuItemRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly label: string;
  readonly sortOrder: number;
  readonly target: MenuTarget | null;
  /** Slug y visibilidad en la tienda de la categoría o página destino. */
  readonly targetSlug: string | null;
  readonly targetVisible: boolean;
}

export interface MenuItemView {
  readonly id: string;
  readonly label: string;
  readonly target: MenuTarget | null;
  readonly children: readonly MenuItemView[];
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

export type StoreBanner = Pick<BannerProps, 'id' | 'title' | 'imageUrl' | 'altText' | 'linkUrl'>;

/** Lecturas del contenido (adaptador Prisma). `now` decide vigencias y programación. */
export interface ContentReadModel {
  listLegalDocuments(now: Date): Promise<LegalDocumentSummary[]>;
  legalDocument(code: string): Promise<LegalDocumentDetail | null>;
  storeLegalVersion(
    code: string,
    versionNumber: number | 'current',
    now: Date,
  ): Promise<StoreLegalVersion | null>;
  listPages(): Promise<PageSummary[]>;
  page(id: string): Promise<PageDetail | null>;
  storePage(slug: string, now: Date): Promise<StorePageLookup | null>;
  listBanners(placement?: string): Promise<BannerProps[]>;
  storeBanners(placement: string, now: Date): Promise<StoreBanner[]>;
  menu(code: string, now: Date): Promise<{ code: string; name: string; items: MenuItemRow[] } | null>;
  storeSettings(): Promise<Partial<StoreSettings>>;
}

export const CONTENT_READ_MODEL = Symbol('ContentReadModel');

const notFound = (code: string, message: string) => err(DomainError.notFound(code, message));

// ─── Backoffice ───────────────────────────────────────────────────────────────

export class ListLegalDocumentsQuery {}

@QueryHandler(ListLegalDocumentsQuery)
export class ListLegalDocumentsHandler implements IQueryHandler<
  ListLegalDocumentsQuery,
  LegalDocumentSummary[]
> {
  constructor(
    @Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(): Promise<LegalDocumentSummary[]> {
    return this.reads.listLegalDocuments(this.clock.now());
  }
}

export class GetLegalDocumentQuery {
  constructor(readonly code: string) {}
}

@QueryHandler(GetLegalDocumentQuery)
export class GetLegalDocumentHandler implements IQueryHandler<
  GetLegalDocumentQuery,
  Result<LegalDocumentDetail, DomainError>
> {
  constructor(@Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel) {}

  async execute({ code }: GetLegalDocumentQuery): Promise<Result<LegalDocumentDetail, DomainError>> {
    const document = await this.reads.legalDocument(code);
    return document === null
      ? notFound('content.legal_document_not_found', `No existe "${code}"`)
      : ok(document);
  }
}

export class ListPagesQuery {}

@QueryHandler(ListPagesQuery)
export class ListPagesHandler implements IQueryHandler<ListPagesQuery, PageSummary[]> {
  constructor(@Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel) {}

  execute(): Promise<PageSummary[]> {
    return this.reads.listPages();
  }
}

export class GetPageQuery {
  constructor(readonly pageId: string) {}
}

@QueryHandler(GetPageQuery)
export class GetPageHandler implements IQueryHandler<GetPageQuery, Result<PageDetail, DomainError>> {
  constructor(@Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel) {}

  async execute({ pageId }: GetPageQuery): Promise<Result<PageDetail, DomainError>> {
    const page = await this.reads.page(pageId);
    return page === null ? notFound('content.page_not_found', 'La página no existe') : ok(page);
  }
}

export class ListBannersQuery {
  constructor(readonly placement?: string) {}
}

@QueryHandler(ListBannersQuery)
export class ListBannersHandler implements IQueryHandler<ListBannersQuery, BannerProps[]> {
  constructor(@Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel) {}

  execute({ placement }: ListBannersQuery): Promise<BannerProps[]> {
    return this.reads.listBanners(placement);
  }
}

export class GetMenuQuery {
  constructor(readonly code: string) {}
}

/** Árbol del menú tal como se edita (con destinos por id). */
@QueryHandler(GetMenuQuery)
export class GetMenuHandler implements IQueryHandler<
  GetMenuQuery,
  Result<{ code: string; name: string; items: MenuItemView[] }, DomainError>
> {
  constructor(
    @Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ code }: GetMenuQuery) {
    const menu = await this.reads.menu(code, this.clock.now());
    if (menu === null) return notFound('content.menu_not_found', `No existe el menú "${code}"`);
    const build = (parentId: string | null): MenuItemView[] =>
      childrenOf(menu.items, parentId).map((row) => ({
        id: row.id,
        label: row.label,
        target: row.target,
        children: build(row.id),
      }));
    return ok({ code: menu.code, name: menu.name, items: build(null) });
  }
}

export class GetStoreSettingsQuery {}

/** Datos de la tienda (públicos: la tienda los muestra; el backoffice los edita). */
@QueryHandler(GetStoreSettingsQuery)
export class GetStoreSettingsHandler implements IQueryHandler<GetStoreSettingsQuery, Partial<StoreSettings>> {
  constructor(@Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel) {}

  execute(): Promise<Partial<StoreSettings>> {
    return this.reads.storeSettings();
  }
}

// ─── Tienda ───────────────────────────────────────────────────────────────────

export class GetStoreLegalQuery {
  constructor(
    readonly code: string,
    readonly versionNumber: number | 'current',
  ) {}
}

/** Texto legal vigente (o una versión publicada concreta, para ver lo que se aceptó). */
@QueryHandler(GetStoreLegalQuery)
export class GetStoreLegalHandler implements IQueryHandler<
  GetStoreLegalQuery,
  Result<StoreLegalVersion, DomainError>
> {
  constructor(
    @Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    code,
    versionNumber,
  }: GetStoreLegalQuery): Promise<Result<StoreLegalVersion, DomainError>> {
    const version = await this.reads.storeLegalVersion(code, versionNumber, this.clock.now());
    return version === null
      ? notFound('content.legal_version_not_found', 'Ese texto legal no está publicado')
      : ok(version);
  }
}

export class GetStorePageQuery {
  constructor(readonly slug: string) {}
}

@QueryHandler(GetStorePageQuery)
export class GetStorePageHandler implements IQueryHandler<
  GetStorePageQuery,
  Result<StorePageLookup, DomainError>
> {
  constructor(
    @Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ slug }: GetStorePageQuery): Promise<Result<StorePageLookup, DomainError>> {
    const lookup = await this.reads.storePage(slug, this.clock.now());
    return lookup === null ? notFound('content.page_not_found', 'La página no existe') : ok(lookup);
  }
}

export class GetStoreBannersQuery {
  constructor(readonly placement: string) {}
}

@QueryHandler(GetStoreBannersQuery)
export class GetStoreBannersHandler implements IQueryHandler<GetStoreBannersQuery, StoreBanner[]> {
  constructor(
    @Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute({ placement }: GetStoreBannersQuery): Promise<StoreBanner[]> {
    return this.reads.storeBanners(placement, this.clock.now());
  }
}

export class GetStoreMenuQuery {
  constructor(readonly code: string) {}
}

/**
 * Menú para la tienda: destinos por slug y SIN los que apuntan a categorías o páginas no
 * visibles; un grupo que queda sin hijos ni destino también se omite.
 */
@QueryHandler(GetStoreMenuQuery)
export class GetStoreMenuHandler implements IQueryHandler<
  GetStoreMenuQuery,
  Result<StoreMenuItem[], DomainError>
> {
  constructor(
    @Inject(CONTENT_READ_MODEL) private readonly reads: ContentReadModel,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ code }: GetStoreMenuQuery): Promise<Result<StoreMenuItem[], DomainError>> {
    const menu = await this.reads.menu(code, this.clock.now());
    if (menu === null) return notFound('content.menu_not_found', `No existe el menú "${code}"`);
    const build = (parentId: string | null): StoreMenuItem[] =>
      childrenOf(menu.items, parentId).flatMap((row) => {
        const target = storeTarget(row);
        if (target === undefined) return [];
        const children = build(row.id);
        return target === null && children.length === 0 ? [] : [{ label: row.label, target, children }];
      });
    return ok(build(null));
  }
}

/** `undefined` = destino no visible (se omite el ítem). */
function storeTarget(row: MenuItemRow): StoreMenuTarget | null | undefined {
  const { target } = row;
  if (target === null) return null;
  if (target.type === 'url') return target;
  return row.targetVisible && row.targetSlug !== null
    ? { type: target.type, slug: row.targetSlug }
    : undefined;
}

function childrenOf(items: readonly MenuItemRow[], parentId: string | null): MenuItemRow[] {
  return items.filter((row) => row.parentId === parentId).sort((a, b) => a.sortOrder - b.sortOrder);
}
