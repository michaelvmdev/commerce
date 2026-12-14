import { LISTING_LIMITS, type ProductListingProps, ProductListing } from './product-listing';

const NOW = new Date('2026-12-13T15:00:00Z');
const V1 = '0193a1b2-c3d4-7e5f-8a6b-00000000b001';
const V2 = '0193a1b2-c3d4-7e5f-8a6b-00000000b002';
const CATEGORY = '0193a1b2-c3d4-7e5f-8a6b-00000000c001';

function props(overrides: Partial<ProductListingProps> = {}): ProductListingProps {
  return {
    id: '0193a1b2-c3d4-7e5f-8a6b-00000000a001',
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
    variants: [
      { id: V1, erpStatus: 'active', isSellable: true, hasPrice: true },
      { id: V2, erpStatus: 'active', isSellable: true, hasPrice: false },
    ],
    media: [],
    version: 3,
    ...overrides,
  };
}

const image = (id: string, variantId: string | null = null) => ({
  id,
  fileId: `f-${id}`,
  url: `/api/v1/files/f-${id}`,
  altText: `Foto ${id}`,
  variantId,
});

/** Ficha completa lista para publicar. */
function ready(overrides: Partial<ProductListingProps> = {}): ProductListing {
  return ProductListing.restore(
    props({
      description: 'Polo de algodón peruano.',
      primaryCategoryId: CATEGORY,
      media: [{ ...image('m1'), position: 0 }],
      ...overrides,
    }),
  );
}

describe('ProductListing — publicación', () => {
  it('lista todo lo que falta para publicar', () => {
    const listing = ProductListing.restore(
      props({
        erpStatus: 'inactive',
        isSellable: false,
        variants: [{ id: V1, erpStatus: 'active', isSellable: true, hasPrice: false }],
      }),
    );
    expect(listing.missingRequirements(true)).toEqual([
      'sellable_in_erp',
      'price',
      'image',
      'description',
      'primary_category',
    ]);
    const result = listing.publish(NOW, true);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'catalog.publish_requirements',
        details: { missing: expect.arrayContaining(['image']) },
      },
    });
    expect(listing.publicationStatus).toBe('draft');
  });

  it('exige que la categoría principal esté publicada y que haya precio en una variante vendible', () => {
    expect(ready().missingRequirements(false)).toEqual(['primary_category']);
    const priceOnlyOnInactive = ready({
      variants: [
        { id: V1, erpStatus: 'inactive', isSellable: true, hasPrice: true },
        { id: V2, erpStatus: 'active', isSellable: true, hasPrice: false },
      ],
    });
    expect(priceOnlyOnInactive.missingRequirements(true)).toEqual(['price']);
  });

  it('publica, conserva la primera fecha de publicación y registra eventos', () => {
    const listing = ready();
    expect(listing.publish(NOW, true)).toEqual({ ok: true, value: undefined });
    expect(listing.snapshot()).toMatchObject({ publicationStatus: 'published', publishedAt: NOW });
    expect(listing.publish(new Date('2027-01-01'), true)).toEqual({ ok: true, value: undefined });

    expect(listing.hide(NOW)).toEqual({ ok: true, value: undefined });
    expect(listing.hide(NOW)).toEqual({ ok: true, value: undefined });
    expect(listing.publish(new Date('2027-02-01'), true).ok).toBe(true);
    expect(listing.snapshot().publishedAt).toEqual(NOW);
    expect(listing.pullDomainEvents().map((event) => event.eventType)).toEqual([
      'ListingPublished',
      'ListingHidden',
      'ListingPublished',
    ]);
  });

  it('no oculta borradores ni publica fichas archivadas', () => {
    expect(ready().hide(NOW)).toMatchObject({ ok: false, error: { code: 'catalog.not_published' } });
    expect(ready({ publicationStatus: 'archived' }).publish(NOW, true)).toMatchObject({
      ok: false,
      error: { code: 'catalog.listing_archived' },
    });
  });

  it('una ficha publicada no puede quedar incompleta', () => {
    const listing = ready({ publicationStatus: 'published', publishedAt: NOW });
    expect(listing.updateDetails({ description: '  ' }, NOW)).toMatchObject({
      ok: false,
      error: { code: 'catalog.published_listing_incomplete', details: { missing: ['description'] } },
    });
    expect(listing.removeMedia('m1', NOW)).toMatchObject({
      ok: false,
      error: { details: { missing: ['image'] } },
    });
    expect(listing.setCategories(null, [], NOW)).toMatchObject({
      ok: false,
      error: { details: { missing: ['primary_category'] } },
    });
    expect(listing.snapshot().description).toBe('Polo de algodón peruano.');
  });
});

describe('ProductListing — edición de la ficha', () => {
  it('normaliza textos, etiquetas y garantía', () => {
    const listing = ProductListing.restore(props());
    const result = listing.updateDetails(
      {
        title: '  Polo para niño ',
        subtitle: '  ',
        description: ' Algodón pima ',
        seoTitle: 'Polo niño | Tienda',
        seoDescription: null,
        tags: ['Verano', 'verano ', '', 'Niños'],
        warrantyMonths: 6,
        warrantyTerms: 'Defectos de fábrica',
        brandId: 'brand-1',
      },
      NOW,
    );
    expect(result.ok).toBe(true);
    expect(listing.snapshot()).toMatchObject({
      title: 'Polo para niño',
      subtitle: null,
      description: 'Algodón pima',
      seoTitle: 'Polo niño | Tienda',
      seoDescription: null,
      tags: ['verano', 'niños'],
      warrantyMonths: 6,
      warrantyTerms: 'Defectos de fábrica',
      brandId: 'brand-1',
    });
    expect(listing.pullDomainEvents()).toHaveLength(1);
  });

  it.each([
    [{ title: ' ' }, 'catalog.invalid_title'],
    [{ title: 'x'.repeat(201) }, 'catalog.invalid_title'],
    [{ seoDescription: 'x'.repeat(321) }, 'catalog.text_too_long'],
    [{ slug: 'Polo Niño' }, 'catalog.invalid_slug'],
    [{ slug: 'polo--nino' }, 'catalog.invalid_slug'],
    [{ slug: 'a'.repeat(221) }, 'catalog.invalid_slug'],
    [{ tags: Array.from({ length: 31 }, (_, i) => `t${i}`) }, 'catalog.invalid_tags'],
    [{ tags: ['x'.repeat(41)] }, 'catalog.invalid_tags'],
    [{ warrantyMonths: 121 }, 'catalog.invalid_warranty'],
    [{ warrantyMonths: 1.5 }, 'catalog.invalid_warranty'],
    [{ warrantyMonths: -1 }, 'catalog.invalid_warranty'],
  ])('rechaza %j', (patch, code) => {
    const listing = ProductListing.restore(props());
    expect(listing.updateDetails(patch, NOW)).toMatchObject({ ok: false, error: { code } });
    expect(listing.snapshot()).toEqual(props());
  });

  it('acepta quitar la garantía y vaciar campos opcionales', () => {
    const listing = ProductListing.restore(props({ warrantyMonths: 12 }));
    expect(listing.updateDetails({ warrantyMonths: null, brandId: null }, NOW).ok).toBe(true);
    expect(listing.snapshot()).toMatchObject({ warrantyMonths: null, brandId: null });
  });

  it('guarda el slug anterior como redirección solo si la ficha llegó a publicarse', () => {
    const draft = ProductListing.restore(props());
    draft.updateDetails({ slug: 'polo-nino-v2' }, NOW);
    expect(draft.slugRedirects).toEqual([]);

    const once = ready({ publicationStatus: 'hidden', publishedAt: NOW });
    once.updateDetails({ slug: 'polo-nino-v2' }, NOW);
    once.updateDetails({ slug: 'polo-nino-v3' }, NOW);
    once.updateDetails({ slug: 'polo-nino-v3', title: 'Otro' }, NOW);
    expect(once.slug).toBe('polo-nino-v3');
    expect(once.slugRedirects).toEqual(['polo-nino', 'polo-nino-v2']);
  });

  it('asigna categoría principal y secundarias sin repetir', () => {
    const listing = ProductListing.restore(props());
    expect(listing.setCategories(CATEGORY, ['c2', CATEGORY, 'c2', 'c3'], NOW).ok).toBe(true);
    expect(listing.snapshot()).toMatchObject({
      primaryCategoryId: CATEGORY,
      secondaryCategoryIds: ['c2', 'c3'],
    });
    expect(listing.primaryCategoryId).toBe(CATEGORY);
    expect(listing.setCategories(null, ['c2'], NOW)).toMatchObject({
      ok: false,
      error: { code: 'catalog.primary_category_required' },
    });
    const many = Array.from({ length: LISTING_LIMITS.maxSecondaryCategories + 1 }, (_, i) => `c${i + 10}`);
    expect(listing.setCategories(CATEGORY, many, NOW)).toMatchObject({
      ok: false,
      error: { code: 'catalog.too_many_categories' },
    });
  });
});

describe('ProductListing — imágenes', () => {
  it('agrega, edita, reordena y quita imágenes manteniendo posiciones consecutivas', () => {
    const listing = ProductListing.restore(props());
    expect(listing.addMedia(image('m1'), NOW).ok).toBe(true);
    expect(listing.addMedia({ ...image('m2', V1), altText: '  Polo rojo  ' }, NOW).ok).toBe(true);
    expect(listing.addMedia(image('m3'), NOW).ok).toBe(true);
    expect(listing.findMedia('m2')).toMatchObject({ altText: 'Polo rojo', variantId: V1, position: 1 });

    expect(listing.updateMedia('m2', { altText: 'Polo rojo de frente', variantId: null }, NOW).ok).toBe(true);
    expect(listing.findMedia('m2')).toMatchObject({ altText: 'Polo rojo de frente', variantId: null });
    expect(listing.updateMedia('m2', {}, NOW).ok).toBe(true);

    expect(listing.reorderMedia(['m3', 'm1', 'm2'], NOW).ok).toBe(true);
    expect(listing.snapshot().media.map((media) => [media.id, media.position])).toEqual([
      ['m3', 0],
      ['m1', 1],
      ['m2', 2],
    ]);

    const removed = listing.removeMedia('m1', NOW);
    expect(removed).toMatchObject({ ok: true, value: { id: 'm1', fileId: 'f-m1' } });
    expect(listing.snapshot().media.map((media) => [media.id, media.position])).toEqual([
      ['m3', 0],
      ['m2', 1],
    ]);
  });

  it('valida texto alternativo, variante, existencia, orden y límite', () => {
    const listing = ProductListing.restore(props({ media: [{ ...image('m1'), position: 0 }] }));
    expect(listing.addMedia({ ...image('m2'), altText: ' ' }, NOW)).toMatchObject({
      ok: false,
      error: { code: 'catalog.invalid_alt_text' },
    });
    expect(listing.addMedia(image('m2', 'otra-variante'), NOW)).toMatchObject({
      ok: false,
      error: { code: 'catalog.variant_not_in_product' },
    });
    expect(listing.updateMedia('m1', { altText: 'x'.repeat(201) }, NOW)).toMatchObject({
      ok: false,
      error: { code: 'catalog.invalid_alt_text' },
    });
    expect(listing.updateMedia('m1', { variantId: 'otra' }, NOW)).toMatchObject({
      ok: false,
      error: { code: 'catalog.variant_not_in_product' },
    });
    expect(listing.updateMedia('nope', {}, NOW)).toMatchObject({
      ok: false,
      error: { code: 'catalog.media_not_found' },
    });
    expect(listing.removeMedia('nope', NOW)).toMatchObject({
      ok: false,
      error: { code: 'catalog.media_not_found' },
    });
    for (const order of [['m1', 'm1'], ['nope'], []]) {
      expect(listing.reorderMedia(order, NOW)).toMatchObject({
        ok: false,
        error: { code: 'catalog.invalid_media_order' },
      });
    }

    const full = ProductListing.restore(
      props({
        media: Array.from({ length: LISTING_LIMITS.maxMedia }, (_, i) => ({
          ...image(`x${i}`),
          position: i,
        })),
      }),
    );
    expect(full.addMedia(image('extra'), NOW)).toMatchObject({
      ok: false,
      error: { code: 'catalog.too_many_media' },
    });
  });
});
