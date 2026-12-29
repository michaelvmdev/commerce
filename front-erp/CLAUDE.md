# front-erp — Backoffice (ERP + administración del e-commerce)

Aplicación **Next.js (App Router) + React + TypeScript + Tailwind CSS + shadcn/ui** para el personal interno. Es el **único panel de administración** de la plataforma: su **BFF** llama a `back-erp` o a `back-ecommerce` según la sección (doc 17 §3.1). Un solo login de personal, emitido por el `iam` del ERP; el mismo token sirve para ambos backs (permisos `erp:` / `ecommerce:`). Stack, despliegue en Vercel y requisitos de Perú en `../CLAUDE.md` (se carga automáticamente).

**Estado (2026-12-28):** base lista: BFF con la sesión en cookies, login con 2FA, cambio de contraseña y activación del 2FA como pasos pendientes, marco con menú por permisos, **inicio** con los avisos de los dos sistemas (ADR 0005), **aprobaciones** (bandejas, detalle, aprobar, rechazar y retirar), **productos** del ERP (alta con variantes, edición, estados, precio con historial, categorías y marcas), el **catálogo de la tienda** (fichas con textos, SEO, categorías, imágenes y publicación con lo que falta; categorías y marcas de la tienda), **ventas y despachos** (pedidos de la tienda con su historial, comprobantes y envíos, y cancelación de los impagos; pedidos de venta de todos los canales con asignación de almacén, despacho con courier y entrega; bandeja de despachos y couriers; venta directa con clientes B2B, contactos, solicitud y suspensión de crédito, bloqueo y cotizaciones que se envían, aceptan con la dirección de entrega o rechazan), **facturación** (boletas, facturas y notas de crédito con filtros, detalle con líneas, totales, respuesta del PSE, notas que lo modifican e historial, y reintento del envío a SUNAT), **inventario** (stock valorizado con lo que se ofrece en línea, detalle por almacén, ubicación y estado con sus reservas, kardex con saldo y promedio, documentos con saldo inicial, ajustes que piden aprobación y cambios de estado, almacenes con ubicaciones y reservas), **compras y cuentas por pagar** (proveedores con contactos, estados y cuentas bancarias que verifica otra persona; órdenes de compra con líneas, envío a aprobación, envío al proveedor, cierre con faltante y anulación; recepciones contra la OC con rechazos y su documento de inventario; facturas de proveedor por XML o del exterior a mano con el match por línea, la cuenta por pagar con sus cuotas, disconformidad, nueva aprobación y anulación; antigüedad de saldos y detracciones con su depósito), **tesorería** (cuentas bancarias de la empresa; lotes de pago desde las cuotas libres con envío a aprobación, anulación y registro de cada pago hecho o fallido; pagos a proveedores; extractos importados con su cruce automático, conciliación por línea con los documentos posibles o conceptos sin documento, deshacer y partidas en tránsito), **cobranzas** (cartera B2B con antigüedad, cuotas, cobros aplicados y gestiones con promesa; cobros de clientes que se identifican y aplican a cuotas elegidas o a las más antiguas; cuentas por cobrar a Culqi y marketplaces con reembolsos y liquidaciones; liquidaciones registradas fila por fila, nuevo cruce y depósito; cierre diario de ventas con sus excepciones y cierre con notas), **contabilidad** (asientos con filtros, detalle con sus líneas y extorno, contabilización a pedido, pendientes con su motivo, asientos manuales en borrador —por formulario o con la plantilla CSV— que se envían a aprobación y se contabilizan, periodos con la lista de verificación del cierre, diferencia de cambio, cierre y reapertura; balance de comprobación, libro mayor, análisis de cuenta por tercero y comprobante, estados financieros con su mapeo editable en JSON, libro diario en CSV y PLE; plan de cuentas con subcuentas, reglas de contabilización y determinación de cuentas), **reportes** (ventas y margen por día, mes, producto o categoría; valorización actual o a una fecha; inventario sin movimiento; IGV del periodo y mermas del año contra 10 UIT), **devoluciones y pagos** (devoluciones de la tienda que se aprueban, rechazan y reembolsan; recepción e inspección en el almacén del ERP; cobros del pedido con sus intentos, devoluciones de dinero y contracargos con su defensa y resultado; bandeja de contracargos y conciliación diaria con Culqi con sus diferencias y revisión), la **administración de la tienda** (envíos con zonas, métodos y tarifas; promociones con condiciones, cupones, activación, pausa y aprobación; contenido con textos legales versionados, páginas por bloques, banners, menús y datos de la tienda; reseñas y preguntas con moderación, respuesta y valoración bayesiana por categoría; encuestas NPS/CSAT/CES con métricas, respuestas, temas y seguimiento de detractores; clientes con solicitudes ARCO, segmentos estáticos y dinámicos, RFM y programa de puntos con cuentas y ajustes; marketing con flujos, campañas programadas y su audiencia, tope semanal, plantillas versionadas con vista previa, registro de envíos con reenvío y supresiones; atención al cliente con la bandeja de tickets por estado, prioridad, responsable y plazo, la conversación con notas internas y cambios, respuesta que deja el ticket abierto, en espera o resuelto, mensajes del cliente por WhatsApp o teléfono, tickets registrados a mano, asignación, clasificación, resolución y reapertura, y métricas del mes), los **marketplaces** (cuentas con colchón y plazo de liquidación, publicaciones por SKU con lo ofrecido y su envío, sincronización a pedido, pedidos importados o registrados a mano con su pedido `MKT-`, comprobantes y cuenta por cobrar, reintento y cancelación), el **punto de venta** (cajas, turnos con informe Z, ingresos y retiros, cierre con arqueo ciego y su diferencia; caja de venta con búsqueda por SKU o código de barras, total en vivo con el mismo redondeo del ERP, descuento por línea con el tope de la política, boleta o factura, cobro mixto en efectivo con vuelto, tarjeta o Yape/Plin; ventas y devoluciones con su nota de crédito, anulación en el turno y reintento), las **importaciones** (expedientes con las OC del exterior, DAM con sus tributos, pago con la cuenta de cargo y si ya se concilió, gastos tomados de facturas de proveedor con su reparto por valor, peso o cantidad, liquidación con el reparto por SKU y su documento de inventario, edición y anulación), el **Libro de Reclamaciones** (hojas de la tienda con respuesta, cierre y reenvíos; gestión interna del ERP con responsable e historial) y la **configuración** (empresa emisora con el reenvío a la tienda, parámetros y políticas vigentes a una fecha con su historial y versiones programadas, políticas de aprobación con condiciones y niveles; usuarios con búsqueda, alta, roles, suspensión, reactivación y contraseña temporal que se muestra una sola vez, y roles con sus permisos). Decisiones en `docs/adr/0006-front-erp-bff-con-sesion-en-cookies-y-vitest.md`. Están todas las secciones de los dos backends; quedan las mejoras de «Secciones previstas» que el back todavía no expone (dashboard de indicadores, conteos y transferencias de inventario, devoluciones a proveedor, activos fijos).

## Datos de ejecución

- Puerto local: `3003` · producción en **Vercel** · Next 16.5.3 (App Router, Turbopack, `proxy.ts`), React 19.3
- Variables (solo del servidor, validadas con Zod al primer uso en `src/lib/server/env.ts`; ver `.env.example`):
  - `ERP_API_URL=http://localhost:3002/api/v1` · `ECOMMERCE_API_URL=http://localhost:3001/api/v1`;
  - `BFF_PROXY_SECRET`: el mismo de los backends, ≥ 32 caracteres. Con él, los backends confían en `X-Client-IP` y el límite por IP ve al cliente real.
- Locale `es-PE`, moneda `S/`, zona horaria `America/Lima` (`src/lib/format.ts`)
- Docs de Next de esta versión en `node_modules/next/dist/docs/` (resueltas desde `front-erp/`); `agentRules: false` y `experimental.agentUpgrade: false` en `next.config.ts` evitan el `AGENTS.md` generado.

## BFF y sesión (ADR 0006)

- Cookies propias `bo_access` (JWT), `bo_refresh` y `bo_csrf`: `httpOnly`, `SameSite=Lax` y `Secure` en producción (`src/lib/server/session.ts`). El navegador nunca ve un token.
- **Server Actions** de la sesión (`src/features/auth/actions.ts`): login (con `iam.totp_required` pide el código y reenvía todo), cierre de sesión, contraseña e inicio y confirmación del 2FA. Tras confirmar el 2FA se renueva la sesión para quitar el paso pendiente.
- **`src/proxy.ts`** es el **único** que renueva, cuando faltan menos de 2 minutos:
  - no renueva en las precargas;
  - deduplica por token y recuerda el resultado 30 s (`src/lib/server/refresh.ts`), porque el ERP revoca la familia si ve un refresh ya rotado;
  - sin sesión, una página lleva a `/login?next=` y `/api/*` responde 401.
- Pasos pendientes del token: `password_change` → `/cuenta/contrasena`, `totp_enrollment` → `/cuenta/2fa`. El layout de `(app)` redirige mientras falten.
- **Proxy genérico** `/api/erp/[...path]` y `/api/store/[...path]` (`src/lib/server/forward.ts`):
  - agrega el `Bearer` de la cookie y la IP firmada;
  - no deja pasar la sesión (salvo `GET auth/me`), `internal`, `integration`, `stock-reservations`, `.well-known` ni `health`; de la tienda solo `backoffice/*` y `files/*`;
  - en las escrituras exige el mismo `Origin`;
  - nunca devuelve `Set-Cookie`;
  - responde los errores en Problem Details: `bff.not_found`, `bff.cross_origin`, `bff.session_required` y `bff.upstream_unavailable`.
- Lecturas en **Server Components** con `apiFetch(api, path)` y `currentUser()` (`src/lib/server/backend.ts`). Ante un error de `apiFetch` en un `try/catch`, usar `unstable_rethrow` para no tragarse el `redirect` al login.

## Clientes HTTP (orval)

- Swagger versionados en `openapi/erp.json` y `openapi/ecommerce.json`. Se reexportan sin base de datos con `pnpm --filter back-erp openapi:export` y `pnpm --filter back-ecommerce openapi:export` (Nest en modo `preview`; antes, `pnpm --filter <back> build`).
- `pnpm api:generate` → `src/generated/{erp,store}/` (ignorado por git): `react-query` + `fetch`, `tags-split`, con el mutador `src/lib/api/bff-fetch.ts`. Este lanza `ApiError` con el Problem Details y recarga al login ante un 401.
- Se quita el prefijo `/api/v1`, así las URLs quedan `/api/erp/...` y `/api/store/...`. Turborepo genera los clientes antes de `build`, `typecheck` y `test` (`turbo.json` de la app).
- Algunos campos nulos salen tipados como objeto en el Swagger (`oldestAt`, `page`): normalizarlos al usarlos.

## Estructura

- `src/app/`: `login/`, `(account)/cuenta/{contrasena,2fa}` (sin menú) y `(app)/` (con menú: `/`, `aprobaciones/`, `productos/` —con `categorias/` y `[id]/variantes/[variantId]` para el historial de precios—, `tienda/{catalogo,categorias,pedidos,devoluciones,contracargos,conciliaciones,envios,promociones,contenido,resenas,encuestas,clientes,marketing,atencion}` —`contenido/` con `legales/[code]`, `paginas/`, `banners/`, `menus/` y `datos/`; `resenas/` con `preguntas/` y `valoracion/`; `encuestas/` con `respuestas/` y `seguimientos/`; `clientes/` con `solicitudes/`, `segmentos/`, `rfm/` y `puntos/cuentas/`; `marketing/` con `flujos/`, `campanas/`, `plantillas/`, `envios/` y `supresiones/`; `atencion/` con `[id]` y `metricas/`—, `ventas/` —con `clientes/` y `cotizaciones/`—, `marketplaces/` —cuentas, con `cuentas/[id]` y `pedidos/[id]`—, `pos/` —cajas, con `cajas/[id]`, `turnos/[id]/vender`, `ventas/[id]` y `devoluciones/`—, `importaciones/` —expedientes, con `[id]` y `liquidaciones/[id]`—, `despachos/` —con `couriers/`—, `inventario/` —con `stock/[variantId]`, `documentos/`, `movimientos/`, `reservas/` y `almacenes/`—, `compras/` —órdenes, con `proveedores/` y `recepciones/`—, `cuentas-por-pagar/` —facturas de proveedor, con `saldos/` y `detracciones/`—, `tesoreria/` —lotes, con `cuotas/`, `pagos/`, `cuentas/` y `extractos/[id]/lineas/[lineId]` para conciliar—, `cobranzas/` —cartera B2B, con `cobros/`, `culqi/`, `liquidaciones/` y `cierres/[date]`—, `contabilidad/` —asientos, con `asientos/[id]`, `manuales/`, `pendientes/`, `periodos/[period]`, `balance/`, `mayor/`, `analisis/`, `estados/mapeo`, `plan/`, `reglas/[id]` y `determinaciones/`—, `reportes/` —ventas, con `valorizacion/`, `sin-movimiento/`, `igv/` y `mermas/`—, `facturacion/`, `devoluciones/` —recepción en el ERP—, `reclamos/` —hojas de la tienda—, `reclamos/gestion/` —casos del ERP— y `configuracion/` —empresa, con `parametros/[kind]/[key]`, `aprobaciones/` y `usuarios/` con `[id]` y `roles/`—), más `api/{erp,store}/[...path]`.
- `src/features/<sección>/`: etiquetas (`labels.ts` con `LabelMap`), tipos de las respuestas y componentes propios de cada sección.
- `src/components/`, piezas comunes de las pantallas:
  - `PageHeader` y `Section`, `DetailList`, `StatusBadge`, `DownloadLink`;
  - `RecordTable`: tabla del servidor con columnas tipadas, para las listas paginadas por la URL. `DataTable` (TanStack Table 9) queda para grillas interactivas;
  - `FilterChips`, `QueryForm` y `LinkTabs`: filtros por la URL (formularios GET) y bandejas;
  - `Pagination`.
- **Acciones** (`src/components/action/`): `ActionButton` y `ActionForm` se declaran desde un Server Component con datos serializables (`request` + `fields`):
  - `fields.ts` define cada campo (`text`, `textarea`, `money` en soles → céntimos, `datetime` de Lima → ISO, `select`, `multiselect`, `checkbox`, `list`, `pairs` «Talla: M, Color: Rojo» → objeto, `json`, `lines` con filas —`fixedRows` las deja fijas, `readOnly` muestra sin cambiar un `select` y `emptyAs` omite o anula la lista vacía—, `file` → multipart) y su validación con Zod;
  - los errores `errors[].field` del backend se marcan en su campo y los mensajes de class-validator se traducen;
  - `confirm` pide confirmar lo que no se deshace; `idempotent` manda `Idempotency-Key`; `redirect` admite `{campo}` o `{a.b}` de la respuesta y, si falta el dato, recarga en lugar de ir a una URL rota.
  - `reveal {field, title, description}` muestra una sola vez un valor de la respuesta (la contraseña temporal; también un número, como el conteo de un segmento) en un diálogo con «Copiar»; la redirección o la recarga esperan a que se cierre.
  - los errores por campo salen de `errors[]` (class-validator) y de `details.issues[]` (validaciones de dominio, con rutas `lines[0].quantity`); una ruta relativa a un objeto anidado (`buyer.email`) se busca también bajo el primer tramo de los campos con punto (`order.buyer.email`) (`serverFieldErrors`, `formPathOfServer`);
  - un `money` con `currency: 'USD'` muestra «US$» en lugar de «S/» (los céntimos se mandan igual): el FOB, el flete y el seguro de la DAM;
  - `request.pathFields` llena `{campo}` en la ruta con lo tecleado y lo saca del cuerpo (`routeOf`), p. ej. el alcance de la valoración por categoría;
  - una `list` con `listOf: 'integer'` valida cada ítem como entero y lo manda como número (los puntos de canje).
- Las líneas de cotización eligen el SKU entre los 100 primeros productos activos (`sellableVariantOptions`, `src/features/products/variant-options.ts`): cambiar a un buscador cuando el catálogo crezca.
- Igual, los lotes de pago toman las 100 cuotas que vencen antes y los cobros los 100 primeros clientes B2B (`src/features/{treasury,receivables}/options.ts`); el extracto se importa tecleando sus líneas mientras no haya lectores de los archivos de cada banco.
- Los campos de una fila de `lines` se leen por su nombre tal cual: un nombre con punto (`party.docType`) anida al enviar, pero al editar hay que aplanar el valor inicial (`flatLine` en `src/features/accounting/accounting.ts`). `readOnly` solo afecta a los `select`: lo que no cambia al editar va en `request.body`.
- En local la tienda no cobra sin las llaves de Culqi (`DisabledPaymentGateway`): reembolsos, contracargos y conciliación responden 503 «Los pagos con Culqi no están configurados».
- La caja de venta (`src/features/pos/sale-terminal.tsx`) es un componente de cliente propio, no una acción declarativa: manda la venta con `sendAction` y un `saleId` estable hasta completarla (el ERP es idempotente por ese id, así un reintento tras un corte no la duplica). La devolución sin partidas deja que el ERP reparta el reembolso por los mismos medios del cobro.
- Los formularios de un expediente de importación toman los proveedores del exterior por su tipo (`import` o `non_domiciled`: la lista de proveedores no trae el país) y sus OC importables de cinco consultas por estado, las 100 primeras de cada una (`src/features/customs/options.ts`).
- Las cuentas de marketplace usan la lista de precios `DEFAULT`: el ERP no expone aún las listas de precios para elegir otra (al editar se conserva la que tenga).
- Las pestañas de las secciones de la tienda con varias áreas (`aftersalesTabs`, `customersTabs`, `marketingTabs`) se filtran por permiso, y la página raíz redirige a la primera permitida. Las listas de otras secciones que llenan un `select` (plantillas, cupones, segmentos, envíos) se cargan con `loadOr` solo si el usuario tiene su permiso (`src/features/store/{promotions,marketing}/options.ts`).
- Las imágenes de la tienda (`/api/v1/files/<id>` en disco local) se muestran por el BFF con `storeMediaUrl` (`src/lib/media.ts`).
- `src/lib/page.ts` (`Page<T>`, `listQuery` para los filtros de una lista), `src/lib/labels.ts`, y en el servidor `requirePermission` (404 sin permiso), `loadOrNotFound`/`loadOr` y `loadOrProblem`, que devuelve el mensaje de un 422 para mostrar en la página los filtros mal puestos de los reportes (`src/lib/server/{guard,load}.ts`).
- `src/lib/`: `navigation.ts` (secciones y permisos: sumar aquí cada pantalla nueva), `permissions.ts`, `format.ts` y `search-params.ts`; `src/lib/server/` es solo del servidor.
- Componentes base de `@commerce/ui` (`packages/ui`, shadcn sobre `radix-ui`). Tailwind 4 los escanea con `@source` en `src/app/globals.css`.

## Secciones previstas

- Login con **2FA**, gestión de usuarios y roles
- Dashboard (ventas del día, stock bajo, pedidos pendientes, reclamos por vencer)
- Productos (maestro, precios), Inventario (almacenes, stock, movimientos, transferencias, conteos, ajustes)
- Compras (proveedores, órdenes de compra con aprobación, recepciones, devoluciones a proveedor)
- **Cuentas por pagar** (facturas de proveedor por XML, excepciones de match, cuotas, detracciones, programación de pagos)
- **Tesorería** (cuentas bancarias, lotes de pago, conciliación bancaria, liquidaciones de Culqi, tipos de cambio)
- Ventas (pedidos de todos los canales, preparación/envío; B2B: clientes, cotizaciones, crédito)
- **Cobranzas** (cuentas por cobrar, aplicación de cobros, partidas por identificar, gestión de cobranza, cierre diario de ventas)
- **Facturación** (boletas, facturas, notas de crédito, estado ante SUNAT)
- **Contabilidad** (asientos, reglas de contabilización, periodos y cierres, activos fijos, exportación al contador)
- **Reclamos** (Libro de Reclamaciones: bandeja, respuesta, plazos)
- Reportes
- **Configuración** (empresa, series, parámetros tributarios y políticas con vigencia), **aprobaciones pendientes**, **importaciones** (carga inicial y masiva), bandeja de tareas del personal

### Administración del e-commerce (→ `back-ecommerce`)

- **Catálogo**: fichas de producto (descripción, fotos, SEO), publicación, categorías, colecciones, marcas
- **Promociones y cupones**: campañas, reglas, códigos, simulador, canjes
- **Contenido**: páginas, banners, menús, **textos legales versionados**
- **Clientes**: perfiles, consentimientos, solicitudes ARCO, segmentos
- **Postventa**: solicitudes de devolución, moderación de reseñas y preguntas, seguimiento de NPS
- **Comunicaciones**: plantillas, flujos y campañas de marketing
- Envío: zonas, métodos y tarifas de cotización

## Lineamientos

- Toda la app detrás de login; sin páginas públicas ni SEO.
- **BFF**: el navegador habla solo con los route handlers de Next; estos manejan las cookies `httpOnly`.
- UI según **permisos**: ocultar acciones no permitidas (el back igualmente las valida).
- Grillas con **TanStack Table** (paginación, orden y filtros del lado servidor); gráficos con **Recharts**.
- Formularios con **React Hook Form + Zod**; confirmación explícita en acciones destructivas o irreversibles (emitir comprobante, ajustar stock).
- Estructura por **features** (`src/features/inventory`, `purchasing`, `payables`, `treasury`, `sales`, `receivables`, `billing`, `accounting`, `complaints`, `settings`, `approvals`, `imports`…) y, para el e-commerce, `src/features/store/*` (`catalog`, `promotions`, `content`, `customers`, `returns`, `reviews`, `marketing`, `support`); componentes base desde `packages/ui`.
- Generar **dos clientes HTTP con orval** (uno por Swagger de cada back).
- Tipos y cliente HTTP **generados con orval** desde el Swagger del back.

## Comandos

- `pnpm --filter front-erp dev` (3003, con los backends locales) · `pnpm --filter front-erp dev:fake`: en el 3013, con los backends falsos de `e2e/fake-backend.ts`, sin Docker ni base de datos. Cuentas de prueba en el encabezado de ese archivo; `todo@empresa.pe` tiene todos los permisos y `e2e/sections.spec.ts` recorre con ella cada entrada del menú con las listas vacías de `FIXTURES` (una sección nueva que lee otra ruta necesita su respuesta ahí: el backend falso escribe `[fake] sin ruta: …` en la consola).
- `test` / `test:cov` (**Vitest**, ADR 0006; umbral 80 %; los componentes llevan `// @vitest-environment jsdom` y MSW) · `e2e` (Playwright contra los backends falsos; requiere `pnpm exec playwright install chromium`; en el CI corre en su propio job `e2e-front-erp`).
- `lint` · `typecheck` (`next typegen && tsc --noEmit`) · `build` · `api:generate`.
