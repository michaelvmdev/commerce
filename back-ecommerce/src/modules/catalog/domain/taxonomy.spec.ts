import { newBrand, newCategory, updateCategory } from './taxonomy';

describe('categorías', () => {
  it('crea una raíz con slug derivado del nombre', () => {
    expect(newCategory({ id: 'c1', name: ' Ropa de Niños ', parent: null })).toEqual({
      ok: true,
      value: {
        id: 'c1',
        parentId: null,
        name: 'Ropa de Niños',
        slug: 'ropa-de-ninos',
        path: 'ropa-de-ninos',
        depth: 0,
        sortOrder: 0,
        description: null,
        seoTitle: null,
        seoDescription: null,
        status: 'published',
      },
    });
  });

  it('crea hijas con ruta materializada hasta 4 niveles', () => {
    const child = newCategory({
      id: 'c2',
      name: 'Polos',
      slug: 'polos',
      parent: { id: 'c1', path: 'ropa/hombre', depth: 1 },
      sortOrder: 5,
      description: ' Polos de algodón ',
      seoTitle: 'Polos',
      seoDescription: null,
    });
    expect(child).toMatchObject({
      ok: true,
      value: {
        parentId: 'c1',
        path: 'ropa/hombre/polos',
        depth: 2,
        sortOrder: 5,
        description: 'Polos de algodón',
      },
    });
    expect(
      newCategory({ id: 'c3', name: 'Muy profunda', parent: { id: 'c2', path: 'a/b/c/d', depth: 3 } }),
    ).toMatchObject({
      ok: false,
      error: { code: 'catalog.category_too_deep' },
    });
  });

  it('valida nombre, slug y textos', () => {
    expect(newCategory({ id: 'c', name: ' ', parent: null })).toMatchObject({
      ok: false,
      error: { code: 'catalog.invalid_category_name' },
    });
    expect(newCategory({ id: 'c', name: 'Ropa', slug: 'Ropa Hombre', parent: null })).toMatchObject({
      ok: false,
      error: { code: 'catalog.invalid_slug' },
    });
    expect(newCategory({ id: 'c', name: 'Ropa', parent: null, seoTitle: 'x'.repeat(201) })).toMatchObject({
      ok: false,
      error: { code: 'catalog.text_too_long', details: { field: 'seoTitle' } },
    });
  });

  it('edita nombre, textos, orden y estado sin tocar slug ni ruta', () => {
    const created = newCategory({ id: 'c1', name: 'Ropa', parent: null });
    if (!created.ok) throw created.error;
    const updated = updateCategory(created.value, {
      name: 'Ropa y moda',
      description: 'Todo en ropa',
      seoDescription: '  ',
      sortOrder: 2,
      status: 'hidden',
    });
    expect(updated).toMatchObject({
      ok: true,
      value: {
        name: 'Ropa y moda',
        slug: 'ropa',
        path: 'ropa',
        description: 'Todo en ropa',
        seoDescription: null,
        sortOrder: 2,
        status: 'hidden',
      },
    });
    expect(updateCategory(created.value, {})).toEqual({ ok: true, value: created.value });
    expect(updateCategory(created.value, { name: '' })).toMatchObject({ ok: false });
    expect(updateCategory(created.value, { description: 'x'.repeat(5001) })).toMatchObject({ ok: false });
  });
});

describe('marcas', () => {
  it('crea marcas con slug y valida el nombre', () => {
    expect(newBrand({ id: 'b1', name: 'Pima Perú' })).toEqual({
      ok: true,
      value: { id: 'b1', name: 'Pima Perú', slug: 'pima-peru' },
    });
    expect(newBrand({ id: 'b1', name: 'Pima', slug: 'mal slug' })).toMatchObject({ ok: false });
    expect(newBrand({ id: 'b1', name: 'x'.repeat(121) })).toMatchObject({
      ok: false,
      error: { code: 'catalog.invalid_brand_name' },
    });
  });
});
