import { unwrap } from '@commerce/kernel';
import {
  GetPriceHistoryHandler,
  GetPriceHistoryQuery,
  GetProductHandler,
  GetProductQuery,
  ListBrandsHandler,
  ListCategoriesHandler,
  type ProductReadModel,
  type ProductView,
  SearchProductsHandler,
  SearchProductsQuery,
} from './queries';

const PRODUCT = { id: 'p-1', name: 'Polo' } as ProductView;

function readModel(overrides: Partial<ProductReadModel> = {}): ProductReadModel {
  return {
    search: jest.fn(async (criteria) => ({
      items: [PRODUCT],
      page: criteria.page,
      pageSize: criteria.pageSize,
      total: 1,
    })),
    findById: jest.fn(async (id) => (id === 'p-1' ? PRODUCT : null)),
    priceHistory: jest.fn(async (id) => (id === 'v-1' ? [] : null)),
    categories: jest.fn(async () => [
      { id: 'c', code: 'ROPA', name: 'Ropa', parentId: null, isActive: true },
    ]),
    brands: jest.fn(async () => [{ id: 'b', name: 'Marca', isActive: true }]),
    ...overrides,
  };
}

describe('consultas de products', () => {
  it('busca normalizando el texto vacío', async () => {
    const model = readModel();
    await new SearchProductsHandler(model).execute(
      new SearchProductsQuery({ text: '  ', page: 1, pageSize: 20 }),
    );
    await new SearchProductsHandler(model).execute(
      new SearchProductsQuery({ text: ' polo ', page: 2, pageSize: 10 }),
    );
    expect(model.search).toHaveBeenNthCalledWith(1, { text: undefined, page: 1, pageSize: 20 });
    expect(model.search).toHaveBeenNthCalledWith(2, { text: 'polo', page: 2, pageSize: 10 });
  });

  it('devuelve el producto o not_found', async () => {
    const handler = new GetProductHandler(readModel());
    expect(unwrap(await handler.execute(new GetProductQuery('p-1')))).toBe(PRODUCT);
    expect(await handler.execute(new GetProductQuery('nope'))).toMatchObject({
      error: { code: 'products.not_found' },
    });
  });

  it('devuelve el historial de precios o not_found', async () => {
    const handler = new GetPriceHistoryHandler(readModel());
    expect(unwrap(await handler.execute(new GetPriceHistoryQuery('v-1')))).toEqual([]);
    expect(await handler.execute(new GetPriceHistoryQuery('nope'))).toMatchObject({
      error: { code: 'products.variant_not_found' },
    });
  });

  it('lista categorías y marcas', async () => {
    const model = readModel();
    expect(await new ListCategoriesHandler(model).execute()).toHaveLength(1);
    expect(await new ListBrandsHandler(model).execute()).toHaveLength(1);
  });
});
