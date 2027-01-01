# front-ecommerce — Tienda online

Aplicación **Next.js 16 (App Router) + React 19 + TypeScript + Tailwind CSS 4 + shadcn/ui** (`@commerce/ui`) para clientes finales en Perú. Habla solo con `back-ecommerce` a través de su **BFF** (ADR 0007). Stack, despliegue en Vercel y requisitos de Perú en `../CLAUDE.md` (se carga automáticamente).

**Estado (2026-12-29):** tienda completa sobre lo que expone `back-ecommerce`: catálogo, búsqueda, ficha con reseñas y preguntas, carrito, listas de deseos, checkout, pago con Culqi (3DS), pedidos, cuenta del cliente, devoluciones, puntos, privacidad ARCO, contenido y textos legales, promociones con sus T&C, Libro de Reclamaciones, atención al cliente, encuestas y baja de correos.

## Datos de ejecución

- Puerto local `3000` (`pnpm --filter front-ecommerce dev`) · producción en **Vercel**.
- Variables (ver `.env.example`): `API_URL` (con `/api/v1`, solo en el servidor), `SITE_URL`, `BFF_PROXY_SECRET`; opcionales `CULQI_SCRIPT_URL` y `CULQI_3DS_SCRIPT_URL` (scripts falsos en el e2e).
- `next build` necesita `API_URL` y `SITE_URL` aunque el backend no responda (el CI usa valores de relleno).
- Locale `es-PE`, moneda `S/`, zona horaria `America/Lima`.

## Arquitectura (ADR 0007)

- **Lecturas** en Server Components: `publicGet` (caché de datos con etiquetas, sin sesión) para catálogo y contenido; `shopFetch`/`shopCall` (`lib/server/shop.ts`) con `auth: 'none' | 'optional' | 'required'`, token del carrito e `Idempotency-Key`.
- **Escrituras** en Server Actions (`features/*/actions.ts`) que validan con Zod y devuelven `ActionResult` (`lib/action-result.ts`). Un archivo `'use server'` solo exporta funciones async: etiquetas y constantes en `labels.ts`/`schema.ts`.
- **Sesión** en cookies propias `sf_access`, `sf_refresh`, `sf_csrf`; carrito de invitado en `sf_cart`. **Solo `proxy.ts` renueva** (`lib/server/refresh.ts`) y protege `/cuenta/*`.
- **Pedidos de invitado** en `sf_orders`: hasta 10, por 180 días. Cada uno es `{orderId, cartToken?, accessToken?}`:
  - `cartToken`: el token del carrito, guardado al confirmar el checkout;
  - `accessToken`: el enlace firmado del pedido, guardado al buscarlo en `/seguimiento` o al abrir `/pedido/<id>?acceso=…` de un correo. `proxy.ts` guarda ese enlace y redirige a la URL limpia.
  - `orderAccess` manda los dos (`X-Cart-Token` y `X-Order-Token`); el enlace también va cuando hay sesión.
- Route handlers: `api/session` (encabezado: cliente y carrito), `api/ubigeos/[...path]` (selector), `api/baja` (baja en un clic, RFC 8058, reenviada desde `POST /baja`), `media/[id]` (imágenes locales) y `feeds/*`.
- **orval** genera solo los modelos (`src/generated/store/model`, desde `openapi/ecommerce.json`; actualizar con `pnpm --filter back-ecommerce openapi:export` y `pnpm --filter front-ecommerce api:generate`). No escribir tipos de API a mano salvo modelos mal generados (comentado en el código).
- **Culqi**: `features/payments/culqi.ts` carga Culqi Checkout y 3DS con la llave pública del backend; la tarjeta nunca pasa por nuestro código.
- Estructura por **features** en `src/features/` (`catalog`, `cart`, `checkout`, `orders`, `payments`, `promotions`, `account`, `returns`, `loyalty`, `reviews`, `content`, `complaints`, `support`, `feedback`, `marketing`, `feeds`, `wishlist`, `layout`).

## Rutas

- Catálogo: `/`, `/productos` (búsqueda, filtros, orden), `/categorias/[slug]`, `/productos/[slug]` (+ `/resenas`, `/preguntas`).
- Compra: `/carrito`, `/checkout`, `/pedido/[id]` (pago, estado, envíos con guía, comprobantes e historial; invitado por `sf_orders`; sin acceso, `not-found` que lleva a `/seguimiento`), `/seguimiento` (pedido de invitado por número y correo).
- Cuenta: `/ingresar`, `/registro`, `/recuperar-contrasena`, `/cuenta/restablecer-contrasena`, `/cuenta/verificar-correo`, y `/cuenta` con `pedidos` (detalle y `devolucion`), `listas` (y `listas/[id]`: mover, quitar, avisos, nombre y enlace para compartir), `direcciones`, `contrasena`, `preferencias`, `avisos`, `puntos`, `resenas`, `preguntas`, `consultas`, `privacidad` (descarga y eliminación ARCO).
- Listas de deseos: el corazón de la ficha guarda la variante en «Mi lista» o la quita (sin sesión lleva a `/ingresar?next=`), y `/listas/[token]` muestra una lista compartida sin datos de quien la armó (`noindex`, agrega al carrito).
- Promociones: `/promociones` (las que se anuncian, con duración y stock mínimo) y `/promociones/[id]` (condiciones y enlace a la versión de sus T&C; el carrito enlaza cada promoción aplicada).
- Contenido y servicio: `/legal/[code]` (+ `/version/[n]`), `/paginas/[slug]`, `/libro-de-reclamaciones` (+ `/consulta`), `/ayuda` (+ `/ayuda/consultas/[token]` para invitados), `/encuesta?token=`, `/baja?token=`.
- SEO: `sitemap.ts`, `robots.ts`, metadata por página y JSON-LD (producto, migas, FAQ).

## Pendiente (huecos del backend)

- Gift cards y referidos.

## Lineamientos

- **Server Components por defecto**; `"use client"` solo donde haya interactividad.
- Precios **con IGV incluido**; consentimientos de la Ley 29733 explícitos y separados (marketing aparte).
- Formularios con React Hook Form + Zod; mensajes y textos en español de Perú.
- Accesibilidad (WCAG AA) y mobile-first.

## Comandos

- `pnpm --filter front-ecommerce dev` · `build` · `lint` (`eslint src e2e`) · `typecheck` · `test` · `test:cov` (Vitest; ≥ 80 % en `src/lib`, `src/proxy.ts` y `src/features/**/*.ts`).
- `pnpm --filter front-ecommerce dev:fake` → tienda en `http://localhost:3011` contra el **backend falso** (`e2e/fake-backend.ts`, puerto 4020: catálogo, carrito, checkout, pago con Culqi falso —3DS si el correo contiene `3ds`—, cuenta de prueba `rosa@cliente.pe`, seguimiento por número y correo —el enlace firmado es el SHA-1 de `fake-order-link:<id>`— con un despacho en camino para los pedidos pagados, promociones —dos anunciadas y una de cupón con ficha—, listas de deseos con enlace para compartir, reclamos y consultas; estado en memoria).
- `pnpm --filter front-ecommerce e2e` — Playwright (Chromium) contra el backend falso en `http://localhost:3010`.
