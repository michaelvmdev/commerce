import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '@/lib/server/backend';
import { promotionFormOptions, targetNames } from './options';

vi.mock('@/lib/server/backend', () => ({ apiFetch: vi.fn() }));

const fetchMock = vi.mocked(apiFetch);

const RESPONSES: Record<string, unknown> = {
  '/backoffice/content/legal-documents': [
    {
      code: 'tyc',
      title: 'Términos',
      current: { id: 'v1', versionNumber: 1 },
      scheduled: { id: 'v2', versionNumber: 2 },
    },
    { code: 'faq', title: 'Preguntas', current: null, scheduled: null },
  ],
  '/backoffice/catalog/categories': [{ id: 'c1', name: 'Polos', parentId: null }],
  '/backoffice/catalog/brands': [{ id: 'b1', name: 'Andina' }],
  '/backoffice/segments': { items: [{ id: 'g1', name: 'Frecuentes', isActive: true }] },
  '/backoffice/shipping/methods': [{ code: 'express', name: 'Express' }],
};

describe('promotionFormOptions', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_api: string, path: string) => {
      const key = Object.keys(RESPONSES).find((prefix) => path.startsWith(prefix));
      return RESPONSES[key ?? ''] as never;
    });
  });

  it('loads each list with its permission', async () => {
    const options = await promotionFormOptions([
      'ecommerce:content.write',
      'ecommerce:catalog.write',
      'ecommerce:customers.read',
      'ecommerce:shipping_rates.write',
    ]);
    expect(options.terms.map((option) => option.label)).toEqual([
      'Términos (versión 1)',
      'Términos (versión 2)',
    ]);
    expect(options.targets.map((option) => option.label)).toEqual(['Categoría: Polos', 'Marca: Andina']);
    expect(options.segments).toEqual([{ value: 'g1', label: 'Frecuentes' }]);
    expect(options.shippingMethods).toEqual([{ value: 'express', label: 'Express' }]);
    expect(targetNames(options).get('b1')).toBe('Marca: Andina');
  });

  it('leaves the lists empty without permissions or when they fail', async () => {
    expect(await promotionFormOptions([])).toEqual({
      terms: [],
      targets: [],
      segments: [],
      shippingMethods: [],
    });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRejectedValue(new Error('down'));
    expect(await promotionFormOptions(['ecommerce:customers.read', 'ecommerce:catalog.write'])).toEqual({
      terms: [],
      targets: [],
      segments: [],
      shippingMethods: [],
    });
  });
});
