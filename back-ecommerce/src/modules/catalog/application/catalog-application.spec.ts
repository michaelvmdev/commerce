import { DeleteFile, InMemoryFileRepository, InMemoryFileStorage, UploadFile } from '@commerce/files';
import { ConcurrencyConflictError, FixedClock, type IdGenerator } from '@commerce/kernel';
import { type ProductListingProps, ProductListing } from '../domain/product-listing';
import { type ProductListingRepository, type TaxonomyRepository } from '../domain/repositories';
import { type BrandProps, type CategoryProps } from '../domain/taxonomy';
import {
  AddListingMediaCommand,
  AddListingMediaHandler,
  HideListingCommand,
  HideListingHandler,
  PublishListingCommand,
  PublishListingHandler,
  publicFileUrl,
  RemoveListingMediaCommand,
  RemoveListingMediaHandler,
  ReorderListingMediaCommand,
  ReorderListingMediaHandler,
  SetListingCategoriesCommand,
  SetListingCategoriesHandler,
  UpdateListingCommand,
  UpdateListingHandler,
  UpdateListingMediaCommand,
  UpdateListingMediaHandler,
} from './listing-commands';
import {
  type CatalogReadModel,
  GetListingHandler,
  GetListingQuery,
  GetStoreProductHandler,
  GetStoreProductQuery,
  ListBrandsHandler,
  ListCategoriesHandler,
  ListCategoriesQuery,
  type ListingView,
  SearchListingsHandler,
  SearchListingsQuery,
  SearchStoreProductsHandler,
  SearchStoreProductsQuery,
} from './queries';
import {
  CreateBrandCommand,
  CreateBrandHandler,
  CreateCategoryCommand,
  CreateCategoryHandler,
  UpdateCategoryCommand,
  UpdateCategoryHandler,
} from './taxonomy-commands';

const NOW = new Date('2026-12-13T15:00:00Z');
const PRODUCT = '0193a1b2-c3d4-7e5f-8a6b-00000000a001';
const VARIANT = '0193a1b2-c3d4-7e5f-8a6b-00000000b001';
const STAFF = '0193a1b2-c3d4-7e5f-8a6b-00000000e001';
const PNG = new Uint8Array([137, 80, 78, 71]);

class FakeListings implements ProductListingRepository {
  rows = new Map<string, ProductListingProps>();
  redirects: string[] = [];
  failSave = false;

  async findById(id: string) {
    const row = this.rows.get(id);
    return row ? ProductListing.restore(row) : null;
  }

  async slugTaken(slug: string, exceptProductId: string) {
    return [...this.rows.values()].some((row) => row.slug === slug && row.id !== exceptProductId);
  }

  async save(listing: ProductListing) {
    if (this.failSave) throw new ConcurrencyConflictError('Product', listing.id);
    const snapshot = listing.snapshot();
    this.rows.set(listing.id, { ...snapshot, version: snapshot.version + 1 });
    this.redirects.push(...listing.slugRedirects);
  }
}

class FakeTaxonomy implements TaxonomyRepository {
  categories = new Map<string, CategoryProps>();
  brands = new Map<string, BrandProps>();

  async findCategory(id: string) {
    return this.categories.get(id) ?? null;
  }
  async missingCategories(ids: readonly string[]) {
    return ids.filter((id) => !this.categories.has(id));
  }
  async categorySlugTaken(slug: string) {
    return [...this.categories.values()].some((category) => category.slug === slug);
  }
  async createCategory(category: CategoryProps) {
    this.categories.set(category.id, category);
  }
  async updateCategory(category: CategoryProps) {
    this.categories.set(category.id, category);
  }
  async brandExists(id: string) {
    return this.brands.has(id);
  }
  async brandSlugTaken(slug: string) {
    return [...this.brands.values()].some((brand) => brand.slug === slug);
  }
  async createBrand(brand: BrandProps) {
    this.brands.set(brand.id, brand);
  }
}

class CountingIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `0193a1b2-c3d4-7e5f-8a6b-${String(this.n).padStart(12, '0')}`;
  }
}

function listingProps(overrides: Partial<ProductListingProps> = {}): ProductListingProps {
  return {
    id: PRODUCT,
    title: 'Polo Niño',
    slug: 'polo-nino',
    subtitle: null,
    description: null,
    brandId: null,
    primaryCategoryId: null,
    secondaryCategoryIds: [],
    tags: [],
    seoTitle: null,
    seoDescription: null,
    warrantyMonths: null,
    warrantyTerms: null,
    publicationStatus: 'draft',
    publishedAt: null,
    erpStatus: 'active',
    isSellable: true,
    variants: [{ id: VARIANT, erpStatus: 'active', isSellable: true, hasPrice: true }],
    media: [],
    version: 1,
    ...overrides,
  };
}

function setup() {
  const listings = new FakeListings();
  const taxonomy = new FakeTaxonomy();
  const clock = new FixedClock(NOW);
  const ids = new CountingIds();
  const storage = new InMemoryFileStorage();
  const files = new InMemoryFileRepository();
  const upload = new UploadFile({ storage, repository: files, ids, clock });
  const remove = new DeleteFile({ storage, repository: files, clock });
  listings.rows.set(PRODUCT, listingProps());
  taxonomy.categories.set('cat-ropa', {
    id: 'cat-ropa',
    parentId: null,
    name: 'Ropa',
    slug: 'ropa',
    path: 'ropa',
    depth: 0,
    sortOrder: 0,
    description: null,
    seoTitle: null,
    seoDescription: null,
    status: 'published',
  });
  return {
    listings,
    taxonomy,
    storage,
    files,
    ids,
    update: new UpdateListingHandler(listings, taxonomy, clock),
    categories: new SetListingCategoriesHandler(listings, taxonomy, clock),
    publish: new PublishListingHandler(listings, taxonomy, clock),
    hide: new HideListingHandler(listings, taxonomy, clock),
    addMedia: new AddListingMediaHandler(listings, taxonomy, clock, ids, upload, remove),
    updateMedia: new UpdateListingMediaHandler(listings, taxonomy, clock),
    reorderMedia: new ReorderListingMediaHandler(listings, taxonomy, clock),
    removeMedia: new RemoveListingMediaHandler(listings, taxonomy, clock, remove),
    createCategory: new CreateCategoryHandler(taxonomy, ids),
    updateCategory: new UpdateCategoryHandler(taxonomy),
    createBrand: new CreateBrandHandler(taxonomy, ids),
  };
}

const upload = { originalName: 'polo.png', contentType: 'image/png', content: PNG };

describe('edición de la ficha', () => {
  it('actualiza la ficha y devuelve la versión nueva; sin cambios no guarda', async () => {
    const app = setup();
    app.taxonomy.brands.set('brand-1', { id: 'brand-1', name: 'Pima', slug: 'pima' });
    const result = await app.update.execute(
      new UpdateListingCommand(PRODUCT, 1, { description: 'Algodón', brandId: 'brand-1' }),
    );
    expect(result).toEqual({ ok: true, value: { id: PRODUCT, version: 2 } });
    expect(app.listings.rows.get(PRODUCT)).toMatchObject({ description: 'Algodón', brandId: 'brand-1' });

    expect(await app.update.execute(new UpdateListingCommand(PRODUCT, 2, {}))).toEqual({
      ok: true,
      value: { id: PRODUCT, version: 2 },
    });
  });

  it('rechaza producto inexistente, versión vieja, marca desconocida, datos inválidos y slug ocupado', async () => {
    const app = setup();
    app.listings.rows.set('otro', listingProps({ id: 'otro', slug: 'ocupado' }));
    const cases: [UpdateListingCommand, string][] = [
      [new UpdateListingCommand('nope', 1, {}), 'catalog.product_not_found'],
      [new UpdateListingCommand(PRODUCT, 0, {}), 'catalog.version_mismatch'],
      [new UpdateListingCommand(PRODUCT, 1, { brandId: 'nope' }), 'catalog.unknown_brand'],
      [new UpdateListingCommand(PRODUCT, 1, { title: '' }), 'catalog.invalid_title'],
      [new UpdateListingCommand(PRODUCT, 1, { slug: 'ocupado' }), 'catalog.slug_taken'],
    ];
    for (const [command, code] of cases) {
      expect(await app.update.execute(command)).toMatchObject({ ok: false, error: { code } });
    }
    expect(app.listings.rows.get(PRODUCT)?.version).toBe(1);
  });

  it('guarda el slug anterior como redirección cuando la ficha ya se publicó', async () => {
    const app = setup();
    app.listings.rows.set(PRODUCT, listingProps({ publicationStatus: 'hidden', publishedAt: NOW }));
    await app.update.execute(new UpdateListingCommand(PRODUCT, 1, { slug: 'polo-nino-pima' }));
    expect(app.listings.redirects).toEqual(['polo-nino']);
  });

  it('asigna categorías existentes', async () => {
    const app = setup();
    expect(
      await app.categories.execute(new SetListingCategoriesCommand(PRODUCT, 1, 'cat-ropa', [])),
    ).toMatchObject({ ok: true, value: { version: 2 } });
    expect(
      await app.categories.execute(new SetListingCategoriesCommand(PRODUCT, 2, 'cat-ropa', ['nope'])),
    ).toMatchObject({
      ok: false,
      error: { code: 'catalog.unknown_category', details: { categoryIds: ['nope'] } },
    });
    expect(
      await app.categories.execute(new SetListingCategoriesCommand(PRODUCT, 2, null, ['cat-ropa'])),
    ).toMatchObject({ ok: false, error: { code: 'catalog.primary_category_required' } });
    expect(await app.categories.execute(new SetListingCategoriesCommand(PRODUCT, 9, null, []))).toMatchObject(
      {
        ok: false,
        error: { code: 'catalog.version_mismatch' },
      },
    );
  });
});

describe('publicación', () => {
  it('publica solo con la ficha completa y la categoría principal publicada', async () => {
    const app = setup();
    expect(await app.publish.execute(new PublishListingCommand(PRODUCT, 1))).toMatchObject({
      ok: false,
      error: {
        code: 'catalog.publish_requirements',
        details: { missing: ['image', 'description', 'primary_category'] },
      },
    });

    app.listings.rows.set(
      PRODUCT,
      listingProps({
        description: 'Algodón',
        primaryCategoryId: 'cat-ropa',
        media: [{ id: 'm1', fileId: null, url: '/x.png', altText: 'Polo', variantId: null, position: 0 }],
      }),
    );
    app.taxonomy.categories.set('cat-ropa', {
      ...app.taxonomy.categories.get('cat-ropa')!,
      status: 'hidden',
    });
    expect(await app.publish.execute(new PublishListingCommand(PRODUCT, 1))).toMatchObject({
      ok: false,
      error: { details: { missing: ['primary_category'] } },
    });

    app.taxonomy.categories.set('cat-ropa', {
      ...app.taxonomy.categories.get('cat-ropa')!,
      status: 'published',
    });
    expect(await app.publish.execute(new PublishListingCommand(PRODUCT, 1))).toEqual({
      ok: true,
      value: { id: PRODUCT, version: 2 },
    });
    expect(app.listings.rows.get(PRODUCT)).toMatchObject({
      publicationStatus: 'published',
      publishedAt: NOW,
    });

    expect(await app.hide.execute(new HideListingCommand(PRODUCT, 2))).toMatchObject({
      ok: true,
      value: { version: 3 },
    });
    expect(await app.hide.execute(new HideListingCommand(PRODUCT, 2))).toMatchObject({ ok: false });
    expect(await app.hide.execute(new HideListingCommand(PRODUCT, 3))).toMatchObject({
      ok: true,
      value: { version: 3 },
    });
  });

  it('no publica sin categoría ni oculta un borrador', async () => {
    const app = setup();
    app.listings.rows.set(
      PRODUCT,
      listingProps({
        description: 'Algodón',
        media: [{ id: 'm1', fileId: null, url: '/x.png', altText: 'Polo', variantId: null, position: 0 }],
      }),
    );
    expect(await app.publish.execute(new PublishListingCommand(PRODUCT, 1))).toMatchObject({
      ok: false,
      error: { details: { missing: ['primary_category'] } },
    });
    expect(await app.publish.execute(new PublishListingCommand(PRODUCT, 7))).toMatchObject({ ok: false });
    expect(await app.hide.execute(new HideListingCommand(PRODUCT, 1))).toMatchObject({
      ok: false,
      error: { code: 'catalog.not_published' },
    });
    expect(await app.hide.execute(new HideListingCommand(PRODUCT, 7))).toMatchObject({ ok: false });
  });
});

describe('imágenes', () => {
  it('sube la imagen como archivo público del producto y la agrega a la ficha', async () => {
    const app = setup();
    const result = await app.addMedia.execute(
      new AddListingMediaCommand(PRODUCT, 1, upload, 'Polo rojo', VARIANT, STAFF),
    );
    if (!result.ok) throw result.error;
    const [file] = [...app.files.rows.values()];
    expect(file).toMatchObject({
      classification: 'public',
      owner: { type: 'product', id: PRODUCT },
      uploadedBy: { type: 'user', id: STAFF },
    });
    expect(result.value).toEqual({
      id: PRODUCT,
      version: 2,
      mediaId: result.value.mediaId,
      url: `/api/v1/files/${file!.id}`,
    });
    expect(app.listings.rows.get(PRODUCT)?.media).toEqual([
      {
        id: result.value.mediaId,
        fileId: file!.id,
        url: `/api/v1/files/${file!.id}`,
        altText: 'Polo rojo',
        variantId: VARIANT,
        position: 0,
      },
    ]);
  });

  it('no deja archivos huérfanos si la ficha rechaza la imagen o falla el guardado', async () => {
    const app = setup();
    expect(
      await app.addMedia.execute(new AddListingMediaCommand(PRODUCT, 1, upload, ' ', null, STAFF)),
    ).toMatchObject({ ok: false, error: { code: 'catalog.invalid_alt_text' } });
    expect(app.storage.objects.size).toBe(0);
    expect([...app.files.rows.values()].every((file) => file.deletedAt !== null)).toBe(true);

    app.listings.failSave = true;
    await expect(
      app.addMedia.execute(new AddListingMediaCommand(PRODUCT, 1, upload, 'Polo', null, STAFF)),
    ).rejects.toBeInstanceOf(ConcurrencyConflictError);
    expect(app.storage.objects.size).toBe(0);
  });

  it('rechaza tipo de archivo no permitido y versión vieja sin subir nada', async () => {
    const app = setup();
    expect(
      await app.addMedia.execute(
        new AddListingMediaCommand(
          PRODUCT,
          1,
          { ...upload, contentType: 'application/pdf' },
          'Doc',
          null,
          STAFF,
        ),
      ),
    ).toMatchObject({ ok: false, error: { code: 'file.type_not_allowed' } });
    expect(
      await app.addMedia.execute(new AddListingMediaCommand(PRODUCT, 5, upload, 'Polo', null, STAFF)),
    ).toMatchObject({ ok: false, error: { code: 'catalog.version_mismatch' } });
    expect(app.files.rows.size).toBe(0);
  });

  it('edita, reordena y quita imágenes; al quitar borra el archivo', async () => {
    const app = setup();
    const first = await app.addMedia.execute(
      new AddListingMediaCommand(PRODUCT, 1, upload, 'Uno', null, STAFF),
    );
    const second = await app.addMedia.execute(
      new AddListingMediaCommand(PRODUCT, 2, upload, 'Dos', null, STAFF),
    );
    if (!first.ok || !second.ok) throw new Error('setup');
    const [m1, m2] = [first.value.mediaId, second.value.mediaId];

    expect(
      await app.updateMedia.execute(new UpdateListingMediaCommand(PRODUCT, 3, m1, { altText: 'Frente' })),
    ).toMatchObject({ ok: true, value: { version: 4 } });
    expect(
      await app.updateMedia.execute(new UpdateListingMediaCommand(PRODUCT, 4, 'nope', {})),
    ).toMatchObject({
      ok: false,
      error: { code: 'catalog.media_not_found' },
    });
    expect(await app.updateMedia.execute(new UpdateListingMediaCommand(PRODUCT, 1, m1, {}))).toMatchObject({
      ok: false,
    });

    expect(
      await app.reorderMedia.execute(new ReorderListingMediaCommand(PRODUCT, 4, [m2, m1])),
    ).toMatchObject({
      ok: true,
      value: { version: 5 },
    });
    expect(await app.reorderMedia.execute(new ReorderListingMediaCommand(PRODUCT, 5, [m2]))).toMatchObject({
      ok: false,
      error: { code: 'catalog.invalid_media_order' },
    });
    expect(await app.reorderMedia.execute(new ReorderListingMediaCommand(PRODUCT, 1, []))).toMatchObject({
      ok: false,
    });

    expect(await app.removeMedia.execute(new RemoveListingMediaCommand(PRODUCT, 5, m2))).toMatchObject({
      ok: true,
      value: { version: 6 },
    });
    expect(app.storage.objects.size).toBe(1);
    expect(app.listings.rows.get(PRODUCT)?.media.map((media) => media.id)).toEqual([m1]);
    expect(await app.removeMedia.execute(new RemoveListingMediaCommand(PRODUCT, 6, 'nope'))).toMatchObject({
      ok: false,
      error: { code: 'catalog.media_not_found' },
    });
    expect(await app.removeMedia.execute(new RemoveListingMediaCommand(PRODUCT, 1, m1))).toMatchObject({
      ok: false,
    });
  });

  it('quitar una imagen importada sin archivo no intenta borrar nada', async () => {
    const app = setup();
    app.listings.rows.set(
      PRODUCT,
      listingProps({
        media: [
          { id: 'm1', fileId: null, url: 'https://cdn/x.png', altText: 'x', variantId: null, position: 0 },
        ],
      }),
    );
    expect(await app.removeMedia.execute(new RemoveListingMediaCommand(PRODUCT, 1, 'm1'))).toMatchObject({
      ok: true,
    });
  });

  it('usa la URL del almacenamiento cuando existe', () => {
    expect(publicFileUrl({ id: 'f1', url: 'https://blob/x.png' })).toBe('https://blob/x.png');
    expect(publicFileUrl({ id: 'f1', url: null })).toBe('/api/v1/files/f1');
  });
});

describe('categorías y marcas', () => {
  it('crea categorías raíz e hijas, y valida padre y slug', async () => {
    const app = setup();
    const child = await app.createCategory.execute(
      new CreateCategoryCommand({ name: 'Polos', parentId: 'cat-ropa' }),
    );
    if (!child.ok) throw child.error;
    expect(app.taxonomy.categories.get(child.value.id)).toMatchObject({ path: 'ropa/polos', depth: 1 });

    expect(
      await app.createCategory.execute(new CreateCategoryCommand({ name: 'X', parentId: 'nope' })),
    ).toMatchObject({
      ok: false,
      error: { code: 'catalog.unknown_category' },
    });
    expect(await app.createCategory.execute(new CreateCategoryCommand({ name: 'Ropa' }))).toMatchObject({
      ok: false,
      error: { code: 'catalog.slug_taken' },
    });
    expect(await app.createCategory.execute(new CreateCategoryCommand({ name: ' ' }))).toMatchObject({
      ok: false,
    });
  });

  it('edita categorías existentes', async () => {
    const app = setup();
    expect(
      await app.updateCategory.execute(new UpdateCategoryCommand('cat-ropa', { status: 'hidden' })),
    ).toEqual({
      ok: true,
      value: undefined,
    });
    expect(app.taxonomy.categories.get('cat-ropa')?.status).toBe('hidden');
    expect(await app.updateCategory.execute(new UpdateCategoryCommand('nope', {}))).toMatchObject({
      ok: false,
      error: { code: 'catalog.category_not_found' },
    });
    expect(
      await app.updateCategory.execute(new UpdateCategoryCommand('cat-ropa', { name: '' })),
    ).toMatchObject({
      ok: false,
    });
  });

  it('crea marcas con slug único', async () => {
    const app = setup();
    expect(await app.createBrand.execute(new CreateBrandCommand('Pima Perú'))).toMatchObject({ ok: true });
    expect(await app.createBrand.execute(new CreateBrandCommand('Otra', 'pima-peru'))).toMatchObject({
      ok: false,
      error: { code: 'catalog.slug_taken' },
    });
    expect(await app.createBrand.execute(new CreateBrandCommand(''))).toMatchObject({ ok: false });
  });
});

describe('consultas', () => {
  const view = { id: PRODUCT, title: 'Polo' } as unknown as ListingView;
  const readModel = {
    searchListings: jest.fn(async (criteria) => ({
      items: [],
      page: criteria.page,
      pageSize: criteria.pageSize,
      total: 0,
    })),
    listing: jest.fn(async (id) => (id === PRODUCT ? view : null)),
    categories: jest.fn(async () => []),
    brands: jest.fn(async () => []),
    storeSearch: jest.fn(async (criteria) =>
      criteria.categorySlug === 'nope'
        ? null
        : {
            items: [],
            page: criteria.page,
            pageSize: criteria.pageSize,
            total: 0,
            sort: criteria.sort,
            facets: { brands: [], price: null, inStockCount: 0, onSaleCount: 0 },
          },
    ),
    storeProduct: jest.fn(async (slug) =>
      slug === 'viejo' ? { kind: 'moved' as const, slug: 'nuevo' } : null,
    ),
  } satisfies CatalogReadModel;
  const clock = new FixedClock(NOW);

  it('detalle del backoffice con lo que falta para publicar', async () => {
    const app = setup();
    const handler = new GetListingHandler(readModel, app.listings, app.taxonomy, clock);
    expect(await handler.execute(new GetListingQuery(PRODUCT))).toEqual({
      ok: true,
      value: { ...view, missingRequirements: ['image', 'description', 'primary_category'] },
    });
    app.listings.rows.set(PRODUCT, listingProps({ primaryCategoryId: 'cat-ropa' }));
    expect(await handler.execute(new GetListingQuery(PRODUCT))).toMatchObject({
      ok: true,
      value: { missingRequirements: ['image', 'description'] },
    });
    expect(await handler.execute(new GetListingQuery('nope'))).toMatchObject({
      ok: false,
      error: { code: 'catalog.product_not_found' },
    });
  });

  it('delegan en el modelo de lectura', async () => {
    await new SearchListingsHandler(readModel).execute(new SearchListingsQuery({ page: 2, pageSize: 10 }));
    expect(readModel.searchListings).toHaveBeenCalledWith({ page: 2, pageSize: 10 });
    await new ListCategoriesHandler(readModel).execute(new ListCategoriesQuery(true));
    expect(readModel.categories).toHaveBeenCalledWith(true);
    expect(await new ListBrandsHandler(readModel).execute()).toEqual([]);
  });

  it('tienda: listado por categoría y detalle por slug', async () => {
    const search = new SearchStoreProductsHandler(readModel, clock);
    expect(await search.execute(new SearchStoreProductsQuery({ page: 1, pageSize: 20 }))).toMatchObject({
      ok: true,
    });
    expect(
      await search.execute(new SearchStoreProductsQuery({ categorySlug: 'nope', page: 1, pageSize: 20 })),
    ).toMatchObject({ ok: false, error: { code: 'catalog.category_not_found' } });

    expect(readModel.storeSearch).toHaveBeenLastCalledWith(
      {
        text: null,
        categorySlug: 'nope',
        brandSlugs: [],
        inStock: false,
        onSale: false,
        sort: 'newest',
        page: 1,
        pageSize: 20,
      },
      NOW,
    );

    const detail = new GetStoreProductHandler(readModel, clock);
    expect(await detail.execute(new GetStoreProductQuery('viejo'))).toEqual({
      ok: true,
      value: { kind: 'moved', slug: 'nuevo' },
    });
    expect(await detail.execute(new GetStoreProductQuery('otro'))).toMatchObject({
      ok: false,
      error: { code: 'catalog.product_not_found' },
    });
    expect(readModel.storeProduct).toHaveBeenCalledWith('otro', NOW);
  });

  it('tienda: normaliza la búsqueda, los filtros y el orden antes de consultar', async () => {
    const search = new SearchStoreProductsHandler(readModel, clock);
    await search.execute(
      new SearchStoreProductsQuery({
        text: '  Polo de Algodón ',
        brandSlugs: ['acme', 'acme', 'nova'],
        minPriceCents: 1000,
        maxPriceCents: 5000,
        inStock: true,
        onSale: true,
        page: 2,
        pageSize: 12,
      }),
    );
    expect(readModel.storeSearch).toHaveBeenLastCalledWith(
      {
        text: { raw: 'Polo de Algodón', tsquery: 'polo:* & de:* & algodon:*' },
        brandSlugs: ['acme', 'nova'],
        minPriceCents: 1000,
        maxPriceCents: 5000,
        inStock: true,
        onSale: true,
        sort: 'relevance',
        page: 2,
        pageSize: 12,
      },
      NOW,
    );

    // Sin letras ni dígitos no hay texto que buscar, ni relevancia que medir.
    await search.execute(
      new SearchStoreProductsQuery({ text: '¡¡!!', sort: 'relevance', page: 1, pageSize: 20 }),
    );
    expect(readModel.storeSearch).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: null, sort: 'newest' }),
      NOW,
    );
    await search.execute(new SearchStoreProductsQuery({ sort: 'price_asc', page: 1, pageSize: 20 }));
    expect(readModel.storeSearch).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: 'price_asc' }),
      NOW,
    );

    const calls = readModel.storeSearch.mock.calls.length;
    expect(
      await search.execute(
        new SearchStoreProductsQuery({ minPriceCents: 5000, maxPriceCents: 1000, page: 1, pageSize: 20 }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'catalog.invalid_price_range' } });
    expect(readModel.storeSearch.mock.calls).toHaveLength(calls);
  });
});
