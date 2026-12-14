# back-ecommerce — API de la tienda online

API REST en **NestJS + TypeScript** que da servicio a `front-ecommerce` (a través de su BFF). Arquitectura **hexagonal + DDD**. Stack, reglas comunes, despliegue en Vercel y requisitos de Perú en `../CLAUDE.md` (se carga automáticamente).

**Estado:** capa de base de datos (`prisma/`: 119 tablas, migraciones, semillas, verificación) y **aplicación NestJS base** (fase 0): módulos `health` (`GET /api/v1/health`, público), `files` (casos de uso cableados; `GET /api/v1/files/:id` público solo para archivos `public`) y `backoffice` (`GET /api/v1/backoffice/me`). **Fase 1:** verificación de los JWT del personal lista (ver «Auth»), recepción de eventos del ERP y proyección del catálogo (ver «Integración con el ERP»), ficha editable, publicación y catálogo de la tienda (ver «Catálogo: ficha y tienda»), cuentas de clientes con sesión, perfil y consentimientos (ver «Clientes: cuenta y sesión») y contenido de la tienda (ver «Contenido»). **Fase 2 en curso:** carrito (ver «Carrito»). Guía de BD en `../docs/database.md`.

## Datos de ejecución

- Puerto local: `3001` · Swagger en `/api/docs` · prefijo global `/api/v1`
- Base de datos: PostgreSQL `ecommerce_db` (propia) vía **Prisma** · producción en **Neon** (URL con pooling)
- Producción: **Vercel Functions**, región `gru1`
- Pasarela de pago: **Culqi**, detrás del puerto `PaymentGateway` (adaptador `CulqiPaymentGateway`)

## Bounded contexts / módulos previstos

| Módulo          | Responsabilidad | Doc |
|-----------------|-----------------|-----|
| `customers`     | Identidad del cliente (registro, login, JWT + refresh token, verificación de correo, recuperación de contraseña), perfil (DNI/RUC opcional para factura), direcciones con Ubigeo, consentimientos (Ley 29733), ARCO, segmentos, métricas | 08 |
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

## Clientes: cuenta y sesión

- Módulo `customers` (identidad y perfil juntos: un solo bounded context). Agregado `Customer` (`customers/domain/customer.ts`) con su credencial 1:1 (`customer_credentials`); value objects `EmailAddress` (minúsculas; `normalized` quita `+alias` y los puntos de Gmail para detectar duplicados) y `PhoneNumber` (`9XXXXXXXX` → `+51…`, E.164). Contraseña: 8–128 caracteres, sin contraseñas comunes ni datos personales (nombre, parte local del correo).
- **Sesión** (mismo diseño que el `iam` del ERP): JWT de acceso **HS256** de 15 min (`iss=commerce-ecommerce`, `aud=customer`, `role=customer`, secreto `CUSTOMER_TOKEN_SECRET` que solo vive aquí) + refresh token opaco de 30 días (solo su SHA-256 en BD) **rotado en cada uso**; reusar uno rotado revoca toda la familia (`customers.session_reused`). Cookies `shop_refresh` (`httpOnly`, `SameSite=Strict`, path `/api/v1/customers/auth`) y `shop_csrf` (doble envío con `X-CSRF-Token` en refresh y logout). `CUSTOMER_COOKIE_SECURE=false` solo en local. **Sin `CUSTOMER_TOKEN_SECRET` todo `/customers/*` responde 503.**
- Login: argon2id, no revela si el correo existe (hash ficticio para igualar tiempos), bloqueo 15 min tras 5 fallos, cada intento en `customer_login_attempts`.
- **Endpoints** `/api/v1/customers/auth/*` (`@Public()` + 503 sin secreto): `POST register` (201 + sesión; 409 `customers.email_taken`), `login`, `refresh`, `logout` (idempotente), `verify-email` (`{token}`, un solo uso, 24 h), `password/forgot` (**siempre 202**), `password/reset` (`{token,newPassword}`, 1 h; cierra todas las sesiones, levanta el bloqueo y da el correo por verificado). `/api/v1/customers/me*` con `@CustomerAuth()` + `@CurrentCustomer()`: `GET`/`PATCH` (con `version`; nombres, teléfono, documento DNI/CE/RUC/pasaporte validado con `@commerce/peru`; RUC ⇒ `customer_type=company`), `POST password` (con la actual; cierra las demás sesiones), `POST email-verification` (reenvío, espera mínima 60 s), `GET consents`, `PUT consents/:purpose` (`{granted}`; solo finalidades opcionales).
- **Consentimientos** (Ley 29733): hechos solo-inserción en `consents`; estado = último hecho por finalidad. Al registrarse, términos y privacidad son obligatorios y el marketing (`marketingEmail`) va aparte y no premarcado; cada hecho guarda canal, IP, user agent y la **versión publicada y vigente** del texto legal (`legal_document_versions`; null mientras no haya una publicada — publicarla es tarea del módulo `content`).
- **Correo**: puerto `EMAIL_SENDER` (`src/shared/application/email.ts`, global en `SharedModule`); `EMAIL_TRANSPORT` = `mailpit` (local, `MAILPIT_URL`), `resend` (`RESEND_API_KEY`) o `log`. Los enlaces apuntan a `STOREFRONT_URL` (`/cuenta/verificar-correo?token=`, `/cuenta/restablecer-contrasena?token=`). Si el envío falla se registra y la operación sigue (se puede reenviar). Plantillas mínimas en `application/account-emails.ts` hasta el módulo `notifications`.
- Pendiente: **rate limiting por IP** en login/registro/forgot (requiere Redis/Upstash + `@nestjs/throttler`), direcciones con Ubigeo, cambio de correo, vincular pedidos de invitado, ARCO y anonimización, evento `CustomerRegistered` al outbox.

## Contenido

- Módulo `content` (doc 17 §3.3). Permiso general `ecommerce:content.write` (roles `marketing` y `merchandising`); **publicar textos legales y cambiar la identidad legal** exige además `ecommerce:legal.publish` (solo `admin` en la semilla del ERP).
- **Textos legales** (agregado `LegalDocument`, `content/domain/legal-document.ts`): documentos por código (`terms`, `privacy`, `returns_policy`, `shipping_policy`, `cookies`, `complaints_book_info` en la semilla; se pueden crear otros, p. ej. T&C de una promoción) con versiones numeradas. Un solo **borrador** a la vez (409 `content.legal_draft_exists`); publicarlo lo vuelve **inmutable** (además lo impide un trigger de la BD). `effectiveFrom` nunca es retroactivo: si ya pasó, rige desde la publicación; una versión puede **programarse** a futuro y no puede regir antes que la última publicada. Vigente = la última publicada con `effectiveFrom ≤ ahora`; es la que `customers` guarda en cada consentimiento.
- **Páginas** (agregado `Page`): slug único, título, SEO, bloques validados en el dominio (`text` en Markdown, `image` con alt, `faq`; máx. 50), estado `draft`/`published`/`hidden` y programación `publishAt`/`unpublishAt`. Publicar exige bloques (422 `content.page_empty`). Concurrencia optimista con `version` (409 `content.version_mismatch`). Cambiar el slug de una página ya publicada guarda una redirección (`slug_redirects`, tipo `page`) y la tienda responde **301**.
- **Banners** por ubicación (`placement`, p. ej. `home_hero`), orden y vigencia; nacen en borrador. **Menús** (`header`, `footer` en la semilla): árbol de hasta 2 niveles y 80 ítems que se reemplaza entero; destino URL (relativa o `https`), categoría o página (422 `content.menu_target_not_found` si no existen). Los enlaces solo aceptan `/…` o `https://` (422 `content.invalid_link`).
- **Datos de la tienda** (`store_settings`, validados en el dominio): `store_profile`, `contact`, `social` y `legal_identity` (razón social, RUC validado, domicilio fiscal). ⚠️ **Deuda:** la fuente de verdad de la empresa es `company` del ERP, pero ningún evento la trae aún; `legal_identity` es una copia editable que deberá sincronizarse por evento.
- **Backoffice** `/api/v1/backoffice/content/*`: `GET|POST legal-documents`, `GET legal-documents/:code`, `POST legal-documents/:code/versions` (borrador), `PATCH|DELETE legal-documents/:code/versions/:versionId`, `POST …/:versionId/publish` (legal.publish); `GET|POST pages`, `GET|PATCH pages/:id`, `POST pages/:id/publish|hide` (con `version`); `GET|POST banners`, `PUT|DELETE banners/:id`, `POST banners/:id/publish|hide`; `GET menus/:code`, `PUT menus/:code/items`; `GET settings`, `PUT settings/:key`; `POST images` (multipart `file`, solo imágenes, 10 MB; devuelve la `url` para banners y bloques).
- **Tienda** `/api/v1/store/*` (`@Public()`, `s-maxage=60`): `GET legal/:code` (vigente + `upcoming` si hay una programada), `GET legal/:code/versions/:n` (la que el cliente aceptó; caché inmutable), `GET pages/:slug` (301 si cambió), `GET banners?placement=` (publicados y vigentes), `GET menus/:code` (destinos por slug; omite categorías ocultas —también por ancestro— y páginas no visibles, y grupos vacíos), `GET settings`.
- Pendiente: segmentar banners (`segment_id`, con `customers`), invalidar la caché del front al publicar (revalidación ISR) y la sincronización de `legal_identity` desde el ERP.

## Carrito

- Módulo `cart` (doc 02). Agregado `Cart` (`cart/domain/cart.ts`) con sus líneas: solo variante, cantidad, el precio que el cliente vio al agregar (`unit_price_snapshot_cents`), «guardado para después» y regalo (`is_gift`, lo gestionará `promotions`; el cliente no lo edita). Límites: 50 líneas en el carrito y 50 guardadas, 99 unidades por línea salvo que la variante tenga un `max_per_order` menor; `min_per_order` y `quantity_step` (múltiplos) se validan al agregar y al cambiar.
- **Identidad**: invitado con token opaco de 32 bytes en la cabecera `X-Cart-Token` (el BFF lo guarda en una cookie `httpOnly`; en la BD solo su SHA-256). Cliente con su JWT (`@OptionalCustomerAuth()` en `customers/infrastructure/http/customer-auth.ts`: sin `Authorization` sigue como invitado; con uno inválido, 401), que tiene prioridad sobre el token. La primera escritura sin carrito válido lo crea y devuelve `cartToken` (una sola vez; nunca se adopta un token enviado por el cliente). Un carrito de invitado sin actividad por **30 días** vence (deja de verse) y la purga lo borra.
- **Recálculo** en cada respuesta (`cart-pricing.ts`, puro): oferta vigente por variante desde la proyección del catálogo (`PrismaCartCatalog`: ficha publicada, producto y variante activos y vendibles en el ERP, precio vigente de la lista `DEFAULT`, reglas de cantidad y stock de `variant_availability` si existe), avisos por línea (`unavailable`, `price_changed`, `quantity_below_min`/`above_max`/`step`, `insufficient_stock`; todos bloquean el checkout salvo el cambio de precio), totales y **desglose del IGV por línea** (base imponible + IGV de lo gravado, exonerado e inafecto aparte). La tasa sale de `synced_parameters.igv_rate` vigente en la fecha de Lima (semilla 0.18 hasta que el ERP la envíe con `SettingsChanged`). Descuentos (0) y envío (null) quedan para `promotions` y `shipping`.
- **Fusión al iniciar sesión** (`POST /store/cart/merge` con JWT + `X-Cart-Token`): suma cantidades **con tope** (máximo y múltiplos de la variante), agrega lo nuevo si hay espacio e informa `cappedVariantIds` / `skippedVariantIds`; el invitado queda `merged`. Si el cliente no tenía carrito, adopta el del invitado. Repetir la llamada no duplica nada.
- Concurrencia optimista con `carts.version` (409 `concurrency.conflict`; dos pestañas creando el carrito del cliente a la vez chocan con el índice único parcial y también dan 409).
- **Endpoints** `/api/v1/store/cart` (`Cache-Control: no-store`): `GET` (vacío con `id: null` si no hay), `POST items` (`{variantId, quantity}`; 422 `cart.variant_unavailable`, `cart.insufficient_stock`, `cart.quantity_*`), `PATCH lines/:lineId` (`{quantity}`, 0 quita; subir exige que se siga vendiendo), `DELETE lines/:lineId`, `POST lines/:lineId/save-for-later`, `POST lines/:lineId/move-to-cart`, `DELETE` (vacía, conserva lo guardado), `POST merge`. Las escrituras responden `{cartToken, cart}`.
- **Purga** para Vercel Cron: `GET /api/v1/internal/carts/purge` con `Authorization: Bearer $CRON_SECRET` (`vercel.json`, diario 03:00 de Lima; sin `CRON_SECRET`, 401): borra hasta 1 000 carritos de invitados sin actividad hace más de 30 días (no los convertidos en pedido).
- Pendiente: cupones (`cart_coupons`, con `promotions`), lista de deseos, carrito abandonado (requiere `notifications` y consentimiento), volver a comprar, enlace de carrito compartido, reserva de stock (fase 3) y vincular el correo capturado en el checkout.

## Auth

- Access token JWT corto (~15 min). Refresh token en cookie `httpOnly`, rotado en cada uso, hasheado, con CSRF.
- Las cookies las gestiona el BFF de `front-ecommerce` en su dominio.
- **Clientes**: identidad propia de este back, rol `customer` (detalle en «Clientes: cuenta y sesión»). Sus endpoints usan `@CustomerAuth()` (que ya incluye `@Public()` para saltar el guard del personal); un token de cliente no sirve en el backoffice ni al revés.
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
