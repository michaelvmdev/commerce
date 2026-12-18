import { type UploadFile } from '@commerce/files';
import { FixedClock, type IdGenerator, ok } from '@commerce/kernel';
import { LegalDocument, type LegalDocumentProps } from '../domain/legal-document';
import { Page, type PageProps } from '../domain/page';
import {
  type BannerRepository,
  type LegalDocumentRepository,
  type MenuRepository,
  type PageRepository,
  type StoreSettingsRepository,
} from '../domain/repositories';
import { type BannerProps, type MenuItemProps } from '../domain/site';
import {
  CreateLegalDocumentCommand,
  CreateLegalDocumentHandler,
  CreateLegalDraftCommand,
  CreateLegalDraftHandler,
  DiscardLegalDraftCommand,
  DiscardLegalDraftHandler,
  PublishLegalVersionCommand,
  PublishLegalVersionHandler,
  UpdateLegalDraftCommand,
  UpdateLegalDraftHandler,
} from './legal';
import { ChangePageCommand, ChangePageHandler, CreatePageCommand, CreatePageHandler } from './pages';
import {
  type ContentReadModel,
  GetLegalDocumentHandler,
  GetLegalDocumentQuery,
  GetMenuHandler,
  GetMenuQuery,
  GetPageHandler,
  GetPageQuery,
  GetStoreBannersHandler,
  GetStoreBannersQuery,
  GetStoreLegalHandler,
  GetStoreLegalQuery,
  GetStoreMenuHandler,
  GetStoreMenuQuery,
  GetStorePageHandler,
  GetStorePageQuery,
  GetStoreSettingsHandler,
  ListBannersHandler,
  ListBannersQuery,
  ListLegalDocumentsHandler,
  ListPagesHandler,
  type MenuItemRow,
} from './queries';
import {
  DeleteBannerCommand,
  DeleteBannerHandler,
  ReplaceMenuItemsCommand,
  ReplaceMenuItemsHandler,
  SaveBannerCommand,
  SaveBannerHandler,
  SaveStoreSettingCommand,
  SaveStoreSettingHandler,
  SetBannerStatusCommand,
  SetBannerStatusHandler,
  UploadContentImageCommand,
  UploadContentImageHandler,
} from './site';

const NOW = new Date('2026-12-13T15:00:00Z');

class CountingIds implements IdGenerator {
  private n = 0;
  next() {
    this.n += 1;
    return `id-${this.n}`;
  }
}

class FakeLegal implements LegalDocumentRepository {
  rows = new Map<string, LegalDocumentProps>();
  saves = 0;
  async findByCode(code: string) {
    const row = this.rows.get(code);
    return row ? LegalDocument.restore(row) : null;
  }
  async create(document: LegalDocument) {
    if (this.rows.has(document.code)) return false;
    this.rows.set(document.code, document.snapshot());
    return true;
  }
  async save(document: LegalDocument) {
    this.saves += 1;
    document.pullChanges();
    this.rows.set(document.code, document.snapshot());
  }
}

class FakePages implements PageRepository {
  rows = new Map<string, PageProps>();
  async findById(id: string) {
    const row = this.rows.get(id);
    return row ? Page.restore(row) : null;
  }
  async slugTaken(slug: string, exceptId?: string) {
    return [...this.rows.values()].some((r) => r.slug === slug && r.id !== exceptId);
  }
  async save(page: Page) {
    const current = this.rows.get(page.id);
    this.rows.set(page.id, { ...page.snapshot(), version: current === undefined ? 0 : page.version + 1 });
  }
}

class FakeBanners implements BannerRepository {
  rows = new Map<string, BannerProps>();
  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }
  async save(banner: BannerProps) {
    this.rows.set(banner.id, banner);
  }
  async delete(id: string) {
    this.rows.delete(id);
  }
}

function setup() {
  const clock = new FixedClock(NOW);
  const ids = new CountingIds();
  const legal = new FakeLegal();
  const pages = new FakePages();
  const banners = new FakeBanners();
  const menuItems: MenuItemProps[] = [];
  const menus: MenuRepository = {
    exists: async (code) => code === 'header',
    missingTargets: async (categoryIds, pageIds) =>
      [...categoryIds, ...pageIds].filter((id) => id.startsWith('x')),
    replaceItems: async (_code, items) => void menuItems.splice(0, menuItems.length, ...items),
  };
  const settings: Record<string, unknown> = {};
  const sync = { legalIdentityFromErp: false };
  const settingsRepo: StoreSettingsRepository = {
    save: async (key, value) => void (settings[key] = value),
    legalIdentitySyncedFromErp: async () => sync.legalIdentityFromErp,
  };
  return {
    clock,
    legal,
    pages,
    banners,
    menuItems,
    settings,
    sync,
    createLegal: new CreateLegalDocumentHandler(legal, ids),
    createDraft: new CreateLegalDraftHandler(legal, clock, ids),
    updateDraft: new UpdateLegalDraftHandler(legal, clock),
    discardDraft: new DiscardLegalDraftHandler(legal, clock),
    publishLegal: new PublishLegalVersionHandler(legal, clock),
    createPage: new CreatePageHandler(pages, ids, clock),
    changePage: new ChangePageHandler(pages, clock),
    saveBanner: new SaveBannerHandler(banners, ids),
    bannerStatus: new SetBannerStatusHandler(banners),
    deleteBanner: new DeleteBannerHandler(banners),
    replaceMenu: new ReplaceMenuItemsHandler(menus, ids),
    saveSetting: new SaveStoreSettingHandler(settingsRepo),
  };
}

describe('textos legales', () => {
  it('crea, redacta, publica y descarta versiones', async () => {
    const app = setup();
    expect(
      await app.createLegal.execute(
        new CreateLegalDocumentCommand('promo_cyber', 'promotion_terms', 'T&C Cyber'),
      ),
    ).toEqual(ok({ code: 'promo_cyber' }));
    expect(
      await app.createLegal.execute(new CreateLegalDocumentCommand('promo_cyber', 'other', 'x')),
    ).toMatchObject({
      ok: false,
      error: { code: 'content.legal_code_taken' },
    });
    expect(await app.createLegal.execute(new CreateLegalDocumentCommand('Mal', 'other', 'x'))).toMatchObject({
      ok: false,
    });

    const draft = await app.createDraft.execute(new CreateLegalDraftCommand('promo_cyber', { body: 'v1' }));
    expect(draft).toMatchObject({ ok: true, value: { versionNumber: 1 } });
    const versionId = draft.ok ? draft.value.id : '';
    expect(
      await app.updateDraft.execute(
        new UpdateLegalDraftCommand('promo_cyber', versionId, { body: 'v1 final' }),
      ),
    ).toMatchObject({ ok: true, value: { body: 'v1 final' } });
    expect(
      await app.publishLegal.execute(new PublishLegalVersionCommand('promo_cyber', versionId, 'staff')),
    ).toMatchObject({
      ok: true,
      value: { publishedAt: NOW, publishedByStaffId: 'staff' },
    });
    expect(
      await app.discardDraft.execute(new DiscardLegalDraftCommand('promo_cyber', versionId)),
    ).toMatchObject({
      ok: false,
      error: { code: 'content.legal_draft_not_found' },
    });
    expect(await app.createDraft.execute(new CreateLegalDraftCommand('nope', { body: 'x' }))).toMatchObject({
      ok: false,
      error: { code: 'content.legal_document_not_found' },
    });
    expect(app.legal.saves).toBe(3);
  });
});

describe('páginas', () => {
  it('crea, edita con versión, publica y oculta', async () => {
    const app = setup();
    const created = await app.createPage.execute(new CreatePageCommand('nosotros', 'Nosotros'));
    expect(created).toEqual(ok({ id: 'id-1', version: 0 }));
    expect(await app.createPage.execute(new CreatePageCommand('nosotros', 'Otra'))).toMatchObject({
      ok: false,
      error: { code: 'content.slug_taken' },
    });
    expect(await app.createPage.execute(new CreatePageCommand('Mal Slug', 'x'))).toMatchObject({ ok: false });

    const change = (
      version: number,
      operation: ConstructorParameters<typeof ChangePageCommand>[2],
      id = 'id-1',
    ) => app.changePage.execute(new ChangePageCommand(id, version, operation));
    expect(await change(0, { kind: 'publish' })).toMatchObject({
      ok: false,
      error: { code: 'content.page_empty' },
    });
    expect(
      await change(0, { kind: 'update', patch: { blocks: [{ type: 'text', markdown: 'Hola' }] } }),
    ).toEqual(ok({ id: 'id-1', version: 1 }));
    expect(await change(0, { kind: 'publish' })).toMatchObject({
      ok: false,
      error: { code: 'content.version_mismatch' },
    });
    expect(await change(1, { kind: 'publish' })).toEqual(ok({ id: 'id-1', version: 2 }));
    expect(await change(2, { kind: 'update', patch: {} })).toEqual(ok({ id: 'id-1', version: 2 }));
    expect(await change(2, { kind: 'hide' })).toEqual(ok({ id: 'id-1', version: 3 }));
    expect(await change(0, { kind: 'hide' }, 'nope')).toMatchObject({
      ok: false,
      error: { code: 'content.page_not_found' },
    });

    await app.createPage.execute(new CreatePageCommand('envios', 'Envíos'));
    expect(await change(3, { kind: 'update', patch: { slug: 'envios' } })).toMatchObject({
      ok: false,
      error: { code: 'content.slug_taken' },
    });
  });
});

describe('banners, menús, ajustes e imágenes', () => {
  const input = {
    placement: 'home_hero',
    title: null,
    imageUrl: '/api/v1/files/1',
    altText: 'Cyber',
    linkUrl: null,
    sortOrder: 0,
    startsAt: null,
    endsAt: null,
  };

  it('guarda banners en borrador y cambia su estado', async () => {
    const app = setup();
    const created = await app.saveBanner.execute(new SaveBannerCommand(null, input));
    expect(created).toMatchObject({ ok: true, value: { id: 'id-1', status: 'draft' } });
    await app.bannerStatus.execute(new SetBannerStatusCommand('id-1', 'published'));
    expect(
      await app.saveBanner.execute(new SaveBannerCommand('id-1', { ...input, altText: 'Cyber Wow' })),
    ).toMatchObject({
      ok: true,
      value: { status: 'published', altText: 'Cyber Wow' },
    });
    expect(
      await app.saveBanner.execute(new SaveBannerCommand('id-1', { ...input, altText: '' })),
    ).toMatchObject({ ok: false });
    expect(await app.saveBanner.execute(new SaveBannerCommand('nope', input))).toMatchObject({
      ok: false,
      error: { code: 'content.banner_not_found' },
    });
    expect(await app.bannerStatus.execute(new SetBannerStatusCommand('nope', 'hidden'))).toMatchObject({
      ok: false,
    });
    expect(await app.deleteBanner.execute(new DeleteBannerCommand('id-1'))).toEqual(ok(undefined));
    expect(await app.deleteBanner.execute(new DeleteBannerCommand('id-1'))).toMatchObject({ ok: false });
  });

  it('reemplaza menús validando que existan sus destinos', async () => {
    const app = setup();
    const items = [{ label: 'Polos', target: { type: 'category' as const, categoryId: 'c1' } }];
    expect(await app.replaceMenu.execute(new ReplaceMenuItemsCommand('header', items))).toEqual(
      ok(undefined),
    );
    expect(app.menuItems).toHaveLength(1);
    expect(
      await app.replaceMenu.execute(
        new ReplaceMenuItemsCommand('header', [
          { label: 'Nosotros', target: { type: 'page', pageId: 'x-page' } },
        ]),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'content.menu_target_not_found', details: { missing: ['x-page'] } },
    });
    expect(
      await app.replaceMenu.execute(new ReplaceMenuItemsCommand('header', [{ label: '', target: null }])),
    ).toMatchObject({
      ok: false,
    });
    expect(await app.replaceMenu.execute(new ReplaceMenuItemsCommand('nope', items))).toMatchObject({
      ok: false,
      error: { code: 'content.menu_not_found' },
    });
  });

  it('guarda datos de la tienda validados', async () => {
    const app = setup();
    expect(
      await app.saveSetting.execute(new SaveStoreSettingCommand('store_profile', { name: 'Tienda' }, 's')),
    ).toEqual(ok({ name: 'Tienda', tagline: null }));
    expect(app.settings).toEqual({ store_profile: { name: 'Tienda', tagline: null } });
    expect(
      await app.saveSetting.execute(new SaveStoreSettingCommand('store_profile', {}, 's')),
    ).toMatchObject({ ok: false });
  });

  it('la identidad legal se edita a mano solo hasta que llega del ERP', async () => {
    const app = setup();
    const identity = {
      legalName: 'Comercio Perú S.A.C.',
      ruc: '20100070970',
      fiscalAddress: 'Av. Larco 123',
    };
    expect(
      (await app.saveSetting.execute(new SaveStoreSettingCommand('legal_identity', identity, 's'))).ok,
    ).toBe(true);
    app.sync.legalIdentityFromErp = true;
    const locked = await app.saveSetting.execute(
      new SaveStoreSettingCommand('legal_identity', identity, 's'),
    );
    expect(locked.ok ? null : locked.error.code).toBe('content.legal_identity_synced');
    // Los demás datos de la tienda siguen editándose aquí.
    expect(
      (await app.saveSetting.execute(new SaveStoreSettingCommand('store_profile', { name: 'Tienda' }, 's')))
        .ok,
    ).toBe(true);
  });

  it('sube imágenes públicas y rechaza otros tipos', async () => {
    const execute = jest.fn(async () => ok<{ id: string; url: string | null }>({ id: 'f1', url: null }));
    const handler = new UploadContentImageHandler({ execute } as unknown as UploadFile);
    const upload = { originalName: 'a.png', contentType: 'image/png', content: new Uint8Array([1]) };
    expect(await handler.execute(new UploadContentImageCommand(upload, 's'))).toEqual(
      ok({ fileId: 'f1', url: '/api/v1/files/f1' }),
    );
    expect(execute).toHaveBeenCalledWith({
      ...upload,
      classification: 'public',
      uploadedBy: { type: 'user', id: 's' },
    });
    expect(
      await handler.execute(
        new UploadContentImageCommand({ ...upload, contentType: 'application/pdf' }, 's'),
      ),
    ).toMatchObject({ ok: false, error: { code: 'content.not_an_image' } });
    execute.mockResolvedValueOnce(ok({ id: 'f2', url: 'https://blob/f2.png' }));
    expect(await handler.execute(new UploadContentImageCommand(upload, 's'))).toEqual(
      ok({ fileId: 'f2', url: 'https://blob/f2.png' }),
    );
  });
});

describe('consultas', () => {
  const clock = new FixedClock(NOW);
  const row = (over: Partial<MenuItemRow>): MenuItemRow => ({
    id: 'i',
    parentId: null,
    label: 'x',
    sortOrder: 0,
    target: null,
    targetSlug: null,
    targetVisible: false,
    ...over,
  });
  const menuRows: MenuItemRow[] = [
    row({ id: 'ropa', label: 'Ropa', sortOrder: 0 }),
    row({
      id: 'polos',
      parentId: 'ropa',
      label: 'Polos',
      sortOrder: 1,
      target: { type: 'category', categoryId: 'c1' },
      targetSlug: 'polos',
      targetVisible: true,
    }),
    row({
      id: 'oculta',
      parentId: 'ropa',
      label: 'Oculta',
      sortOrder: 0,
      target: { type: 'category', categoryId: 'c2' },
      targetSlug: 'oculta',
    }),
    row({ id: 'vacio', label: 'Vacío', sortOrder: 1 }),
    row({ id: 'sin', parentId: 'vacio', label: 'Sin', target: { type: 'page', pageId: 'p2' } }),
    row({ id: 'ayuda', label: 'Ayuda', sortOrder: 2, target: { type: 'url', url: '/ayuda' } }),
  ];
  const reads: ContentReadModel = {
    listLegalDocuments: async () => [],
    legalDocument: async (code) =>
      code === 'terms' ? { code, type: 'terms', title: 'T', versions: [] } : null,
    storeLegalVersion: async (code) =>
      code === 'terms'
        ? {
            code,
            type: 'terms',
            title: 'T',
            versionId: 'v',
            versionNumber: 1,
            effectiveFrom: NOW,
            body: 'b',
            upcoming: null,
          }
        : null,
    listPages: async () => [],
    page: async () => null,
    storePage: async (slug) => (slug === 'viejo' ? { kind: 'redirect', slug: 'nuevo' } : null),
    listBanners: async () => [],
    storeBanners: async () => [],
    menu: async (code) => (code === 'header' ? { code, name: 'Menú', items: menuRows } : null),
    storeSettings: async () => ({}),
  };

  it('arma el menú del backoffice y el de la tienda sin destinos ocultos', async () => {
    const backoffice = await new GetMenuHandler(reads, clock).execute(new GetMenuQuery('header'));
    expect(
      backoffice.ok && backoffice.value.items.map((i) => [i.label, i.children.map((c) => c.label)]),
    ).toEqual([
      ['Ropa', ['Oculta', 'Polos']],
      ['Vacío', ['Sin']],
      ['Ayuda', []],
    ]);
    expect(await new GetStoreMenuHandler(reads, clock).execute(new GetStoreMenuQuery('header'))).toEqual(
      ok([
        {
          label: 'Ropa',
          target: null,
          children: [{ label: 'Polos', target: { type: 'category', slug: 'polos' }, children: [] }],
        },
        { label: 'Ayuda', target: { type: 'url', url: '/ayuda' }, children: [] },
      ]),
    );
    expect(await new GetMenuHandler(reads, clock).execute(new GetMenuQuery('nope'))).toMatchObject({
      ok: false,
    });
    expect(await new GetStoreMenuHandler(reads, clock).execute(new GetStoreMenuQuery('nope'))).toMatchObject({
      ok: false,
      error: { code: 'content.menu_not_found' },
    });
  });

  it('traduce lo inexistente a 404 y delega el resto al modelo de lectura', async () => {
    expect(
      await new GetLegalDocumentHandler(reads).execute(new GetLegalDocumentQuery('terms')),
    ).toMatchObject({ ok: true });
    expect(await new GetLegalDocumentHandler(reads).execute(new GetLegalDocumentQuery('x'))).toMatchObject({
      ok: false,
    });
    expect(
      await new GetStoreLegalHandler(reads, clock).execute(new GetStoreLegalQuery('terms', 'current')),
    ).toMatchObject({
      ok: true,
      value: { versionNumber: 1 },
    });
    expect(
      await new GetStoreLegalHandler(reads, clock).execute(new GetStoreLegalQuery('x', 2)),
    ).toMatchObject({
      ok: false,
      error: { code: 'content.legal_version_not_found' },
    });
    expect(await new GetStorePageHandler(reads, clock).execute(new GetStorePageQuery('viejo'))).toEqual(
      ok({ kind: 'redirect', slug: 'nuevo' }),
    );
    expect(await new GetStorePageHandler(reads, clock).execute(new GetStorePageQuery('x'))).toMatchObject({
      ok: false,
    });
    expect(await new GetPageHandler(reads).execute(new GetPageQuery('x'))).toMatchObject({
      ok: false,
      error: { code: 'content.page_not_found' },
    });
    expect(await new ListLegalDocumentsHandler(reads, clock).execute()).toEqual([]);
    expect(await new ListPagesHandler(reads).execute()).toEqual([]);
    expect(await new ListBannersHandler(reads).execute(new ListBannersQuery('home_hero'))).toEqual([]);
    expect(
      await new GetStoreBannersHandler(reads, clock).execute(new GetStoreBannersQuery('home_hero')),
    ).toEqual([]);
    expect(await new GetStoreSettingsHandler(reads).execute()).toEqual({});
  });
});
