import { defineConfig } from 'orval';

/**
 * Tipos de la API de la tienda generados desde su Swagger (`openapi/ecommerce.json`, que se
 * actualiza con `pnpm openapi:export` en back-ecommerce). La tienda llama al backend solo desde el
 * servidor (Server Components y Server Actions), así que se usan los **modelos**; las funciones
 * generadas no se importan.
 */
export default defineConfig({
  store: {
    input: { target: './openapi/ecommerce.json' },
    output: {
      client: 'fetch',
      mode: 'single',
      target: 'src/generated/store/endpoints.ts',
      schemas: 'src/generated/store/model',
      clean: true,
    },
  },
});
