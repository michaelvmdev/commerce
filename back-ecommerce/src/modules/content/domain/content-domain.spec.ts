import { unwrap } from '@commerce/kernel';
import { inWindow, optionalLink, validLink } from './common';
import { LegalDocument } from './legal-document';
import { Page, parsePageBlocks } from './page';
import { flattenMenu, isBannerVisible, validBanner, validStoreSetting } from './site';

const NOW = new Date('2026-12-13T15:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

describe('enlaces y ventanas', () => {
  it('acepta rutas relativas y https; rechaza el resto', () => {
    expect(validLink(' /categoria/polos ', 'x')).toEqual({ ok: true, value: '/categoria/polos' });
    expect(validLink('https://tienda.pe/a b'.replace(' ', '%20'), 'x').ok).toBe(true);
    for (const bad of [
      '',
      '//evil.com',
      'http://tienda.pe',
      'javascript:alert(1)',
      '/con espacio',
      'x'.repeat(501),
    ]) {
      expect(validLink(bad, 'x')).toMatchObject({ ok: false, error: { code: 'content.invalid_link' } });
    }
    expect(optionalLink(' ', 'x')).toEqual({ ok: true, value: null });
  });

  it('las ventanas son [desde, hasta)', () => {
    expect(inWindow(NOW, null, null)).toBe(true);
    expect(inWindow(NOW, NOW, at(1))).toBe(true);
    expect(inWindow(NOW, at(-1), NOW)).toBe(false);
    expect(inWindow(NOW, at(1), null)).toBe(false);
  });
});

describe('LegalDocument', () => {
  const doc = () =>
    unwrap(LegalDocument.create({ id: 'd1', code: 'terms', type: 'terms', title: ' Términos ' }));

  it('valida código y título', () => {
    expect(doc().snapshot()).toMatchObject({ code: 'terms', title: 'Términos', versions: [] });
    expect(LegalDocument.create({ id: 'd', code: 'Promo-1', type: 'other', title: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'content.invalid_code' },
    });
    expect(LegalDocument.create({ id: 'd', code: 'promo_1', type: 'other', title: ' ' }).ok).toBe(false);
  });

  it('un solo borrador; se edita, se descarta y se publica sin efecto retroactivo', () => {
    const legal = doc();
    const draft = unwrap(legal.createDraft('v1', { body: ' Texto v1 ', effectiveFrom: at(-3) }, NOW));
    expect(draft).toMatchObject({
      versionNumber: 1,
      body: 'Texto v1',
      summaryOfChanges: null,
      publishedAt: null,
    });
    expect(legal.createDraft('v2', { body: 'otro' }, NOW)).toMatchObject({
      ok: false,
      error: { code: 'content.legal_draft_exists' },
    });
    expect(legal.updateDraft('v1', { body: 'Texto v1 final', summaryOfChanges: 'Ajustes' }, NOW).ok).toBe(
      true,
    );
    expect(legal.draft).toMatchObject({
      body: 'Texto v1 final',
      summaryOfChanges: 'Ajustes',
      effectiveFrom: at(-3),
    });
    expect(legal.updateDraft('v1', { body: '' }, NOW).ok).toBe(false);
    expect(legal.updateDraft('nope', { body: 'x' }, NOW)).toMatchObject({
      ok: false,
      error: { code: 'content.legal_draft_not_found' },
    });
    expect(legal.currentVersion(NOW)).toBeNull();

    const published = unwrap(legal.publish('v1', 'staff-1', NOW));
    expect(published).toMatchObject({ effectiveFrom: NOW, publishedAt: NOW, publishedByStaffId: 'staff-1' });
    expect(legal.currentVersion(NOW)?.id).toBe('v1');
    expect(legal.publish('v1', 'staff-1', NOW).ok).toBe(false);
    expect(legal.updateDraft('v1', { body: 'x' }, NOW).ok).toBe(false);
    // Creado y publicado en la misma operación: se inserta ya publicado.
    expect(legal.pullChanges()).toEqual({
      created: [published],
      updatedDrafts: [],
      published: [],
      discarded: [],
    });
  });

  it('programa versiones futuras y no permite que rijan antes que la anterior', () => {
    const legal = doc();
    unwrap(legal.createDraft('v1', { body: 'v1' }, NOW));
    unwrap(legal.publish('v1', 's', NOW));
    unwrap(legal.createDraft('v2', { body: 'v2', effectiveFrom: at(10) }, NOW));
    unwrap(legal.publish('v2', 's', NOW));
    expect(legal.currentVersion(at(5))?.id).toBe('v1');
    expect(legal.currentVersion(at(10))?.id).toBe('v2');
    expect(legal.latestPublished?.id).toBe('v2');

    unwrap(legal.createDraft('v3', { body: 'v3', effectiveFrom: at(2) }, NOW));
    expect(legal.publish('v3', 's', NOW)).toMatchObject({
      ok: false,
      error: { code: 'content.legal_effective_before_previous' },
    });
    unwrap(legal.updateDraft('v3', { body: 'v3', effectiveFrom: null }, NOW));
    expect(legal.draft?.effectiveFrom).toEqual(NOW);
  });

  it('registra los cambios para guardar versiones existentes', () => {
    const legal = LegalDocument.restore({
      ...doc().snapshot(),
      versions: [
        {
          id: 'v1',
          versionNumber: 1,
          body: 'b',
          summaryOfChanges: null,
          effectiveFrom: NOW,
          publishedAt: null,
          publishedByStaffId: null,
          createdAt: NOW,
        },
      ],
    });
    expect(legal).toMatchObject({ id: 'd1', code: 'terms' });
    unwrap(legal.updateDraft('v1', { body: 'b2' }, NOW));
    expect(legal.pullChanges().updatedDrafts.map((v) => v.body)).toEqual(['b2']);
    unwrap(legal.publish('v1', 's', NOW));
    expect(legal.pullChanges()).toMatchObject({ created: [], updatedDrafts: [], published: [{ id: 'v1' }] });

    const other = LegalDocument.restore({
      ...legal.snapshot(),
      versions: [{ ...legal.snapshot().versions[0]!, publishedAt: null }],
    });
    unwrap(other.discardDraft('v1'));
    expect(other.discardDraft('v1').ok).toBe(false);
    expect(other.pullChanges()).toEqual({ created: [], updatedDrafts: [], published: [], discarded: ['v1'] });

    const fresh = doc();
    unwrap(fresh.createDraft('v9', { body: 'x' }, NOW));
    unwrap(fresh.discardDraft('v9'));
    expect(fresh.pullChanges()).toEqual({ created: [], updatedDrafts: [], published: [], discarded: [] });
  });
});

describe('Page', () => {
  const page = () =>
    unwrap(Page.create({ id: 'p1', slug: 'quienes-somos', title: 'Quiénes somos', now: NOW }));

  it('valida bloques', () => {
    expect(
      unwrap(
        parsePageBlocks([
          { type: 'text', markdown: ' # Hola ' },
          {
            type: 'image',
            url: '/api/v1/files/1',
            alt: 'Tienda',
            caption: '',
            linkUrl: 'https://tienda.pe/x',
          },
          { type: 'faq', items: [{ question: '¿Envíos?', answer: 'Sí' }] },
        ]),
      ),
    ).toEqual([
      { type: 'text', markdown: '# Hola' },
      { type: 'image', url: '/api/v1/files/1', alt: 'Tienda', caption: null, linkUrl: 'https://tienda.pe/x' },
      { type: 'faq', items: [{ question: '¿Envíos?', answer: 'Sí' }] },
    ]);
    for (const bad of [
      'x',
      [{ type: 'video' }],
      [null],
      [{ type: 'text', markdown: '' }],
      [{ type: 'image', url: 'javascript:x', alt: 'a' }],
      [{ type: 'image', url: '/a', alt: '' }],
      [{ type: 'faq', items: [] }],
      [{ type: 'faq', items: [{ question: '', answer: 'a' }] }],
      [{ type: 'faq', items: [{ question: 'q', answer: '' }] }],
      [{ type: 'faq', items: ['x'] }],
      Array.from({ length: 51 }, () => ({ type: 'text', markdown: 'x' })),
    ]) {
      expect(parsePageBlocks(bad)).toMatchObject({ ok: false, error: { code: 'content.invalid_block' } });
    }
  });

  it('nace en borrador; publicar exige bloques; respeta la programación', () => {
    const p = page();
    expect(p.snapshot()).toMatchObject({ status: 'draft', slug: 'quienes-somos', version: 0 });
    expect(p.publish(NOW)).toMatchObject({ ok: false, error: { code: 'content.page_empty' } });
    unwrap(
      p.update({ blocks: [{ type: 'text', markdown: 'Hola' }], seoTitle: ' SEO ', publishAt: at(1) }, NOW),
    );
    unwrap(p.publish(NOW));
    expect(p.snapshot()).toMatchObject({ status: 'published', publishedAt: NOW, seoTitle: 'SEO' });
    expect(p.isVisible(NOW)).toBe(false);
    expect(p.isVisible(at(1))).toBe(true);
    expect(p.update({ blocks: [] }, NOW)).toMatchObject({ ok: false, error: { code: 'content.page_empty' } });
    expect(p.update({ unpublishAt: at(1) }, NOW)).toMatchObject({
      ok: false,
      error: { code: 'content.invalid_window' },
    });
    p.hide(NOW);
    p.hide(NOW);
    expect(p.isVisible(at(2))).toBe(false);
    expect(p.pullDomainEvents()).toHaveLength(4);
  });

  it('guarda el slug anterior solo si la página llegó a publicarse', () => {
    const p = page();
    unwrap(p.update({ slug: 'nosotros' }, NOW));
    expect(p.slugToRedirect).toBeNull();
    unwrap(p.update({ blocks: [{ type: 'text', markdown: 'x' }] }, NOW));
    unwrap(p.publish(NOW));
    const restored = Page.restore(p.snapshot());
    unwrap(restored.update({ slug: 'la-empresa' }, NOW));
    unwrap(restored.update({ slug: 'empresa' }, NOW));
    expect(restored.slugToRedirect).toBe('nosotros');
    expect(restored).toMatchObject({ slug: 'empresa', version: 0 });
    expect(restored.update({ slug: 'Con Espacios' }, NOW)).toMatchObject({
      ok: false,
      error: { code: 'content.invalid_slug' },
    });
    expect(restored.update({ title: '' }, NOW).ok).toBe(false);
    expect(restored.update({ seoDescription: 'x'.repeat(321) }, NOW).ok).toBe(false);
    expect(restored.update({ blocks: 'x' }, NOW).ok).toBe(false);
    expect(Page.create({ id: 'p', slug: '-', title: 'x', now: NOW }).ok).toBe(false);
  });
});

describe('banners, menús y ajustes', () => {
  const banner = {
    placement: 'home_hero',
    title: ' Cyber ',
    imageUrl: '/api/v1/files/1',
    altText: 'Cyber Wow',
    linkUrl: '/categoria/polos',
    sortOrder: 1.7,
    startsAt: at(-1),
    endsAt: at(1),
  };

  it('valida banners y su vigencia', () => {
    const valid = unwrap(validBanner('b1', banner, 'published'));
    expect(valid).toMatchObject({ title: 'Cyber', sortOrder: 1 });
    expect(isBannerVisible(valid, NOW)).toBe(true);
    expect(isBannerVisible(valid, at(1))).toBe(false);
    expect(isBannerVisible({ ...valid, status: 'draft' }, NOW)).toBe(false);
    for (const bad of [
      { placement: 'Home' },
      { title: 'x'.repeat(161) },
      { imageUrl: 'ftp://x' },
      { altText: '' },
      { linkUrl: '//x' },
      { endsAt: at(-2) },
    ]) {
      expect(validBanner('b', { ...banner, ...bad }, 'draft').ok).toBe(false);
    }
  });

  it('aplana el menú validando niveles, destinos y tamaño', () => {
    let n = 0;
    const ids = () => `i${++n}`;
    const rows = unwrap(
      flattenMenu(
        [
          {
            label: 'Ropa',
            target: null,
            children: [{ label: 'Polos', target: { type: 'category', categoryId: 'c1' } }],
          },
          { label: 'Ayuda', target: { type: 'url', url: ' /ayuda ' } },
          { label: 'Nosotros', target: { type: 'page', pageId: 'p1' } },
        ],
        ids,
      ),
    );
    expect(rows).toEqual([
      { id: 'i1', parentId: null, label: 'Ropa', target: null, sortOrder: 0 },
      {
        id: 'i2',
        parentId: 'i1',
        label: 'Polos',
        target: { type: 'category', categoryId: 'c1' },
        sortOrder: 0,
      },
      { id: 'i3', parentId: null, label: 'Ayuda', target: { type: 'url', url: '/ayuda' }, sortOrder: 1 },
      { id: 'i4', parentId: null, label: 'Nosotros', target: { type: 'page', pageId: 'p1' }, sortOrder: 2 },
    ]);
    const leaf = { label: 'x', target: { type: 'url' as const, url: '/x' } };
    expect(flattenMenu([{ ...leaf, children: [{ ...leaf, children: [leaf] }] }], ids)).toMatchObject({
      ok: false,
      error: { code: 'content.menu_too_deep' },
    });
    expect(flattenMenu([{ label: 'Solo', target: null }], ids)).toMatchObject({
      ok: false,
      error: { code: 'content.menu_item_without_target' },
    });
    expect(flattenMenu([{ label: '', target: null }], ids).ok).toBe(false);
    expect(flattenMenu([{ label: 'x', target: { type: 'url', url: 'http://x' } }], ids).ok).toBe(false);
    expect(
      flattenMenu([{ ...leaf, children: [{ label: 'y', target: { type: 'url', url: 'bad' } }] }], ids).ok,
    ).toBe(false);
    expect(
      flattenMenu(
        Array.from({ length: 81 }, () => leaf),
        ids,
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'content.menu_too_large' },
    });
  });

  it('valida cada clave de los datos de la tienda', () => {
    expect(validStoreSetting('store_profile', { name: ' Mi Tienda ', extra: 1 })).toEqual({
      ok: true,
      value: { name: 'Mi Tienda', tagline: null },
    });
    expect(validStoreSetting('contact', { email: 'hola@tienda.pe', phone: '01 234 5678' })).toEqual({
      ok: true,
      value: { email: 'hola@tienda.pe', phone: '01 234 5678', whatsapp: null, hours: null },
    });
    expect(validStoreSetting('contact', { email: 'no-es-correo' }).ok).toBe(false);
    expect(validStoreSetting('social', { instagram: 'https://instagram.com/tienda' })).toMatchObject({
      ok: true,
      value: { instagram: 'https://instagram.com/tienda', facebook: null },
    });
    expect(validStoreSetting('social', { tiktok: '/tienda' }).ok).toBe(false);
    expect(
      validStoreSetting('legal_identity', {
        legalName: 'Tienda SAC',
        ruc: '20131312955',
        fiscalAddress: 'Av. Lima 123',
      }),
    ).toMatchObject({ ok: true, value: { ruc: '20131312955' } });
    expect(
      validStoreSetting('legal_identity', { legalName: 'x', ruc: '20131312956', fiscalAddress: 'y' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'ruc.invalid_check_digit' },
    });
    expect(validStoreSetting('store_profile', null).ok).toBe(false);
  });
});
