import { defineConfig, defineTransformer } from 'orval';

/**
 * Clientes del navegador generados desde el Swagger de cada backend (`openapi/*.json`, que se
 * actualizan con `pnpm openapi:export` en back-erp y back-ecommerce). Las llamadas van al BFF
 * (`/api/erp/…`, `/api/store/…`), nunca directo a los backends.
 */
/** Quita el prefijo global `/api/v1`: el BFF lo agrega al reenviar (`ERP_API_URL` ya lo incluye). */
const withoutApiPrefix = defineTransformer((document) => {
  const paths = Object.fromEntries(
    Object.entries(document.paths ?? {}).map(([path, item]) => [path.replace(/^\/api\/v1(?=\/)/, ''), item]),
  );
  return { ...document, paths };
});

const shared = {
  client: 'react-query',
  httpClient: 'fetch',
  mode: 'tags-split',
  clean: true,
  prettier: false,
  override: {
    fetch: { includeHttpResponseReturnType: false },
    query: { signal: true },
  },
} as const;

export default defineConfig({
  erp: {
    input: { target: './openapi/erp.json', override: { transformer: withoutApiPrefix } },
    output: {
      ...shared,
      target: 'src/generated/erp/endpoints.ts',
      schemas: 'src/generated/erp/model',
      baseUrl: '/api/erp',
      override: { ...shared.override, mutator: { path: './src/lib/api/bff-fetch.ts', name: 'bffFetch' } },
    },
  },
  store: {
    input: { target: './openapi/ecommerce.json', override: { transformer: withoutApiPrefix } },
    output: {
      ...shared,
      target: 'src/generated/store/endpoints.ts',
      schemas: 'src/generated/store/model',
      baseUrl: '/api/store',
      override: { ...shared.override, mutator: { path: './src/lib/api/bff-fetch.ts', name: 'bffFetch' } },
    },
  },
});
