# back-ecommerce — API de la tienda online

API REST en **NestJS + TypeScript** que da servicio a `front-ecommerce` (a través de su BFF). Arquitectura **hexagonal + DDD**. Stack, reglas comunes, despliegue en Vercel y requisitos de Perú en `../CLAUDE.md` (se carga automáticamente).

**Estado:** capa de base de datos (`prisma/`: 119 tablas, migraciones, semillas, verificación) y **aplicación NestJS base** (fase 0): módulos `health` (`GET /api/v1/health`, público), `files` (casos de uso cableados; `GET /api/v1/files/:id` público solo para archivos `public`) y `backoffice` (`GET /api/v1/backoffice/me`). **Fase 1:** verificación de los JWT del personal lista (ver «Auth»), recepción de eventos del ERP y proyección del catálogo (ver «Integración con el ERP»), ficha editable, publicación y catálogo de la tienda (ver «Catálogo: ficha y tienda»); falta la identidad de clientes. Guía de BD en `../docs/database.md`.

## Datos de ejecución

- Puerto local: `3001` · Swagger en `/api/docs` · prefijo global `/api/v1`
- Base de datos: PostgreSQL `ecommerce_db` (propia) vía **Prisma** · producción en **Neon** (URL con pooling)
- Producción: **Vercel Functions**, región `gru1`
- Pasarela de pago: **Culqi**, detrás del puerto `PaymentGateway` (adaptador `CulqiPaymentGateway`)

## Bounded contexts / módulos previstos

| Módulo          | Responsabilidad | Doc |
|-----------------|-----------------|-----|
| `identity`      | Registro y login de clientes, JWT + refresh token, recuperación de contraseña | — |
| `customers`     | Perfil (DNI/RUC opcional para factura), direcciones con Ubigeo, consentimientos (Ley 29733), ARCO, segmentos, métricas | 08 |
| `catalog`       | Presentación de productos (descripciones, imágenes en Vercel Blob, SEO), categorías, colecciones, búsqueda. Precio y stock son **proyecciones** del ERP | 01 |
| `cart`          | Carrito (invitado y autenticado), fusión, recálculo, wishlist, carrito abandonado | 02 |
| `promotions`    | Motor de promociones, cupones, regalos, combinabilidad, prorrateo, canjes | 03 |
| `shipping`      | **Cotización** de envío: zonas por Ubigeo, métodos, tarifas, fechas estimadas | 05 |
| `orders`        | Checkout (Idempotency-Key), pedido con snapshots y **3 estados** (pedido, pago, preparación), elección boleta/factura | 04, 05 |
| `payments`      | Adaptador Culqi (token → cargo), reembolsos, webhooks idempotentes, contracargos. Nunca recibe ni guarda datos de tarjeta | 04 |
| `returns`       | Solicitudes de devolución/cambio (RMA) del cliente | 06 |
| `complaints`    | **Libro de Reclamaciones virtual**: registro, correlativo, constancia por email | 06 |
| `reviews`       | Reseñas, valoraciones, Q&A, moderación | 07 |
| `feedback`      | Encuestas NPS/CSAT/CES y cierre del ciclo | 07 |
| `loyalty`       | Puntos, gift cards, saldo a favor, referidos (ledger de cuentas de valor) | 08 |
| `notifications` | Correos/WhatsApp transaccionales y de marketing, flujos, preferencias, supresión | 09 |
| `content`       | Páginas, banners, menús, **textos legales versionados** (fuente única de T&C, privacidad, devoluciones y T&C de promociones), `store_settings` | 17 §3.3 |
| `files`         | Metadatos de archivos (imágenes, fotos de devoluciones/reseñas) en Vercel Blob, con clasificación y retención | 17 §3.8 |

Publicación de productos: la ficha nace en `draft` al recibir `ProductCreated` del ERP y solo pasa a `published` si cumple las condiciones mínimas (SKU vendible, precio, imagen, descripción, categoría) — doc 17 §3.5. Detalle en «Catálogo: ficha y tienda».

Reserva de stock: **llamada síncrona** a la API del ERP (`POST /reservations`) antes de cobrar con Culqi; si falla, no se cobra (doc 17 §3.4).

Agregados clave: `Customer`, `Product`, `Cart`, `Promotion`, `Order`, `Payment`, `ReturnRequest`, `Complaint`, `Review`, `ValueAccount`. Value objects: `Money` (PEN, céntimos, IGV incluido), `Email`, `Sku`, `Quantity`, `Address`, `Ubigeo`, `Dni`, `Ruc`.

## Integración con el ERP

- **Publica:** `OrderPlaced`, `OrderPaid` (con datos del cargo Culqi), `OrderCancelled`, `ReturnRequested`, `RefundCompleted`, `ChargeDisputed`/`DisputeResolved`, `ComplaintFiled` (Outbox → POST firmado al ERP, ADR 0003; esquemas en `packages/contracts`). Lista completa en `../docs/domain/12-modelo-de-datos-conceptual.md` §4.
- **Consume:** `ProductUpdated`, `PriceChanged`, `StockUpdated`, `ShipmentDispatched`/`ShipmentDelivered`, `InvoiceIssued` (para enviar el comprobante al cliente), `ReturnInspected`/`RefundApproved`.
- El ERP se trata como un sistema externo: solo a través de un puerto + adaptador, nunca su BD.
- **Recepción** (módulo `integration`, ADR 0003): `POST /api/v1/integration/erp-events` (`@Public()`, fuera de Swagger) verifica la firma HMAC sobre el cuerpo crudo (`rawBody: true` en `main.ts` y en los e2e) con `INTEGRATION_EVENTS_SECRET` (+ `INTEGRATION_EVENTS_PREVIOUS_SECRET` al rotar), valida el contrato y reparte a cada `ErpEventHandler` (`src/shared/application/erp-events.ts`). Respuestas: 200 `applied`/`duplicate`/`stale`, 401 firma, 409 reintentar, 422 inválido o sin consumidor, 503 sin secreto. Nuevo consumidor = implementar `ErpEventHandler` y sumarlo en `IntegrationModule`.
- **Catálogo** (`catalog`): `ProductCreated`/`ProductUpdated` (foto completa) crean o actualizan producto, variantes (SKU solo al crear), opciones y vendibilidad; la ficha nace en `draft` con título = nombre del ERP y slug único, y **después el título no se sobrescribe** (es de merchandising). Si el ERP archiva, lo publicado pasa a `hidden`. `PriceChanged` actualiza `variant_prices`. Se ignoran versiones ≤ `source_version` y eventos repetidos (`processed_events`, consumidor `catalog`).

## Catálogo: ficha y tienda

- **Agregado `ProductListing`** (`catalog/domain/product-listing.ts`): la ficha comercial sobre la fila `products`. Merchandising edita título, subtítulo, descripción, slug, marca, etiquetas, SEO y garantía; categoría principal + hasta 10 secundarias (`product_categories`); imágenes (`product_media`) con orden (la primera es la principal), texto alternativo obligatorio y variante opcional (p. ej. el color). Lo del ERP (SKU, variantes, precio, `erp_status`, vendibilidad) solo se lee.
- **Publicar** (`draft`/`hidden` → `published`) exige: producto activo y vendible en el ERP, alguna variante activa y vendible con precio vigente en la lista `DEFAULT`, ≥ 1 imagen, descripción y categoría principal **publicada**. Si falta algo: 422 `catalog.publish_requirements` con `details.missing`. Una ficha publicada **no puede quedar incompleta** (422 `catalog.published_listing_incomplete`): primero se oculta. `published_at` guarda la primera publicación.
- **Concurrencia optimista**: toda edición envía la `version` que el usuario vio (409 `catalog.version_mismatch` si cambió, también por un evento del ERP). Las ediciones sin cambios no suben la versión.
- **Slug**: único; cambiarlo en una ficha que llegó a publicarse guarda el anterior en `slug_redirects` y la tienda responde **301** con `Location` al slug actual.
- **Imágenes**: `POST …/media` (multipart, campo `file`) sube con `@commerce/files` como archivo `public` con dueño `product`; si la ficha rechaza la imagen o falla el guardado, el archivo se borra (compensación). Quitar una imagen borra su archivo. Sin URL de almacenamiento (disco local) se sirven en `GET /api/v1/files/:id` (caché inmutable, `Cross-Origin-Resource-Policy: cross-origin`). ⚠️ En Vercel el cuerpo de una función admite ~4,5 MB: con Vercel Blob, pasar a **subida directa desde el navegador** (token de cliente) antes de producción.
- **Backoffice** `/api/v1/backoffice/catalog/*` (`ecommerce:catalog.write`): `GET products` (texto/SKU, estado, categoría, paginado), `GET products/:id` (ficha + `missingRequirements`), `PATCH products/:id`, `PUT products/:id/categories`, `POST|PATCH|DELETE products/:id/media[/:mediaId]` (`DELETE` con `?version=`), `PUT products/:id/media/order`, `GET|POST categories`, `PATCH categories/:id`, `GET|POST brands`. **Publicar/ocultar** (`POST products/:id/publish|hide`) con `ecommerce:catalog.publish` (rol `merchandising` en la semilla del ERP).
- **Tienda** `/api/v1/store/*` (`@Public()`, `Cache-Control: s-maxage=60`): `GET products?category=<slug>` (solo publicados; la categoría incluye subcategorías y asignaciones secundarias), `GET products/:slug` (variantes activas, `purchasable` = vendible + precio vigente, opciones usadas, imágenes, migas de pan, SEO con respaldo, garantía; 301 si el slug cambió), `GET categories` (publicadas y sin ancestros ocultos). Precios en céntimos **con IGV incluido**. Pendiente: búsqueda por texto, filtros por atributo, colecciones, disponibilidad por stock (fase 3) y mover categorías de padre.
- Lecturas por el puerto `CatalogReadModel` (`PrismaCatalogReadModel`); escrituras por `ProductListingRepository` y `TaxonomyRepository`.

## Auth

- Access token JWT corto (~15 min). Refresh token en cookie `httpOnly`, rotado en cada uso, hasheado, con CSRF.
- Las cookies las gestiona el BFF de `front-ecommerce` en su dominio.
- **Clientes**: identidad propia de este back, rol `customer`.
- **Personal** (desde el backoffice `front-erp`): no tiene usuarios aquí. Se aceptan JWT emitidos por el `iam` del ERP, **verificados con su JWKS** (clave pública, sin secretos compartidos), con `aud` de este back y permisos con prefijo `ecommerce:` (ej. `ecommerce:promotions.write`). Roles típicos: `marketing`, `customer_service`, `merchandising`, `admin`.
  - Implementado: **guard global** `StaffAuthGuard` (copia del de back-erp, en `src/shared/infrastructure/auth/staff-auth.ts`): todo endpoint exige el JWT del personal salvo `@Public()`; permisos con `@RequirePermissions('ecommerce:…')`, actor con `@CurrentStaff()`. **Los endpoints de la tienda y de clientes deben marcarse `@Public()`** (o usar el guard de clientes cuando exista).
  - `RemoteJwksStaffTokenVerifier` descarga el JWKS de `ERP_JWKS_URL` (caché 5 min, recarga por `kid` desconocido cada 30 s como máximo) y exige `iss = STAFF_TOKEN_ISSUER` y `aud = ecommerce`. Si el JWKS no responde → **503** (no 401, para no cerrar la sesión del backoffice).
  - `GET /backoffice/me`: identidad y permisos `ecommerce:` del token, para que el BFF compruebe la sesión.
- Promociones sobre el umbral de descuento se aprueban vía el módulo `approvals` del ERP.

## Comandos

Base de datos (desde esta carpeta):
- `pnpm db:validate` · `pnpm db:format` · `pnpm db:generate` (cliente en `src/generated/prisma`)
- `pnpm db:migrate` (crea migración; requiere Docker) · `pnpm db:deploy` · `pnpm db:seed`
- `pnpm db:verify` — aplica migraciones y semillas en PostgreSQL WASM (PGlite) y prueba las reglas de integridad, **sin Docker**
- Campos nuevos en camelCase → `node ../scripts/prisma-snake-case.mjs prisma/schema`; reglas CHECK/trigger en una **nueva** migración SQL

Aplicación (desde esta carpeta, o `pnpm --filter ./<app> <script>` desde la raíz):
- `pnpm start:dev` (puerto 3001, Swagger en `/api/docs`, JSON en `/api/docs-json`) · `pnpm build` (`nest build` → `dist/`) · `pnpm start`
- `pnpm typecheck` · `pnpm lint` (`eslint src test prisma`)
- `pnpm test` — unitarias (`src/**/*.spec.ts`), sin Docker
- `pnpm test:e2e` — `test/**/*.e2e-spec.ts` con **Testcontainers** (`postgres:17-alpine`, aplica migraciones y semillas); requiere Docker
- `pnpm test:cov` — unitarias + e2e con umbrales de cobertura (`jest.cov.config.cjs`)
- Jest se lanza con `--experimental-vm-modules` porque NestJS 12 es solo ESM (ver `../docs/adr/0001-typescript-6-jest-swc-nestjs-esm.md`).
- Configuración: variables validadas con Zod en `src/config/app-config.ts` (copiar `.env.example` a `.env`).
