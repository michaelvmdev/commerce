import { describe, expect, it } from 'vitest';
import { type StoreCategory, categoryOptions } from './catalog';

const category = (id: string, name: string, parentId: string | null): StoreCategory => ({
  id,
  parentId,
  name,
  slug: name.toLowerCase(),
  path: name.toLowerCase(),
  depth: parentId ? 1 : 0,
  sortOrder: 0,
  description: null,
  seoTitle: null,
  seoDescription: null,
  status: 'published',
});

describe('categoryOptions', () => {
  it('labels each category with the names of its parents', () => {
    const options = categoryOptions([
      category('a', 'Ropa', null),
      category('b', 'Polos', 'a'),
      category('c', 'Lisos', 'b'),
    ]);
    expect(options.map((option) => option.label)).toEqual(['Ropa', 'Ropa › Polos', 'Ropa › Polos › Lisos']);
  });

  it('stops at an unknown parent', () => {
    expect(categoryOptions([category('b', 'Polos', 'missing')])[0]?.label).toBe('Polos');
  });
});
