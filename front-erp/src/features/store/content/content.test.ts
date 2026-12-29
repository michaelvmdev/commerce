import { describe, expect, it } from 'vitest';
import {
  type LegalVersion,
  type MenuItem,
  bannerFields,
  contactFields,
  contentTabs,
  describeTarget,
  legalDraftFields,
  legalVersionState,
  menuFields,
  menuInput,
} from './content';

const version = (id: string, patch: Partial<LegalVersion>): LegalVersion => ({
  id,
  versionNumber: 1,
  body: `Texto ${id}`,
  summaryOfChanges: null,
  effectiveFrom: '2026-01-01T05:00:00.000Z',
  publishedAt: '2026-01-01T05:00:00.000Z',
  publishedByStaffId: 's1',
  createdAt: '2026-01-01T05:00:00.000Z',
  ...patch,
});

describe('textos legales', () => {
  it('marca borrador, programada, vigente y reemplazadas', () => {
    const now = new Date('2026-12-28T12:00:00Z');
    const states = legalVersionState(
      [
        version('v4', { publishedAt: null }),
        version('v3', { effectiveFrom: '2027-02-01T05:00:00.000Z' }),
        version('v2', { effectiveFrom: '2026-06-01T05:00:00.000Z' }),
        version('v1', {}),
      ],
      now,
    );
    expect(Object.fromEntries(states)).toEqual({ v4: 'draft', v3: 'scheduled', v2: 'current', v1: 'past' });
  });

  it('el borrador nuevo parte del texto publicado', () => {
    expect(legalDraftFields(undefined, version('v1', {}))[0]?.defaultValue).toBe('Texto v1');
    expect(legalDraftFields(version('v2', { body: 'Propio', publishedAt: null }))[0]?.defaultValue).toBe(
      'Propio',
    );
  });
});

describe('menús', () => {
  const items: MenuItem[] = [
    {
      id: 'a',
      label: 'Ayuda',
      target: null,
      children: [{ id: 'b', label: 'FAQ', target: { type: 'page', pageId: 'p1' }, children: [] }],
    },
    { id: 'c', label: 'Polos', target: { type: 'category', categoryId: 'c1' }, children: [] },
  ];

  it('quita los ids para editar el árbol', () => {
    expect(menuInput(items)).toEqual([
      { label: 'Ayuda', target: null, children: [{ label: 'FAQ', target: { type: 'page', pageId: 'p1' } }] },
      { label: 'Polos', target: { type: 'category', categoryId: 'c1' } },
    ]);
  });

  it('propone un ejemplo cuando el menú está vacío', () => {
    const [field] = menuFields({ code: 'footer', name: 'Pie', items: [] });
    expect(Array.isArray(field?.defaultValue) && field.defaultValue.length).toBe(2);
  });

  it('describe el destino con los nombres conocidos', () => {
    const names = { categories: new Map([['c1', 'Polos']]), pages: new Map<string, string>() };
    expect(describeTarget(null, names)).toBe('Grupo');
    expect(describeTarget({ type: 'url', url: '/x' }, names)).toBe('/x');
    expect(describeTarget({ type: 'category', categoryId: 'c1' }, names)).toBe('Categoría: Polos');
    expect(describeTarget({ type: 'page', pageId: 'p9' }, names)).toBe('Página: p9');
  });
});

describe('banners y datos de la tienda', () => {
  it('precarga el banner y anula lo opcional vacío', () => {
    const fields = bannerFields();
    expect(fields[0]?.defaultValue).toBe('home_hero');
    expect(fields.find((field) => field.name === 'linkUrl')?.emptyAs).toBe('null');
  });

  it('anida los datos de contacto en value', () => {
    const fields = contactFields({ contact: { email: 'a@b.pe', phone: null, whatsapp: null, hours: null } });
    expect(fields.map((field) => field.name)).toEqual([
      'value.email',
      'value.phone',
      'value.whatsapp',
      'value.hours',
    ]);
    expect(fields[0]?.defaultValue).toBe('a@b.pe');
  });

  it('marca la pestaña activa', () => {
    expect(
      contentTabs('menus')
        .filter((tab) => tab.active)
        .map((tab) => tab.label),
    ).toEqual(['Menús']);
  });
});
