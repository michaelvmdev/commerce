# Commerce — E-commerce + ERP (Perú)

Monorepo (**pnpm workspaces + Turborepo**) con 4 aplicaciones que forman una plataforma de comercio para vender en **Perú**, desplegada en **Vercel**:

| Carpeta            | Rol                                         | Puerto dev | Vercel                 |
|--------------------|---------------------------------------------|------------|------------------------|
| `back-ecommerce/`  | API de la tienda online (NestJS)            | 3001       | Proyecto (Functions)   |
| `back-erp/`        | API del ERP de gestión (NestJS)             | 3002       | Proyecto (Functions)   |
| `front-ecommerce/` | Tienda pública (Next.js)                    | 3000       | Proyecto (Next.js)     |
| `front-erp/`       | Panel de administración del ERP (Next.js)   | 3003       | Proyecto (Next.js)     |

Paquetes compartidos (`packages/`, nombre `@commerce/<paquete>`):
- `kernel` — `Result`, `DomainError`, `Entity`/`AggregateRoot`/`ValueObject`, `DomainEvent`, `Clock`, ids UUID v7. Sin dependencias.
- `peru` — `Money` (céntimos, PEN/USD), IGV, `Dni`, `Ruc`, `IdentityDocument`, `Ubigeo`, días hábiles y fecha de Lima.
- `contracts` — eventos de integración en Zod (sobre versionado, registro `Tipo@versión`, `parseIntegrationEvent`) y la API síncrona de reserva de stock.
- `files` — dominio y casos de uso de archivos (`StoredFile`, puertos `FileStorage`/`FileRepository`, adaptadores en memoria y disco local).
- `tsconfig` (`base`, `library`, `nestjs`) y `eslint-config` (flat config).
- Previsto: `ui` (shadcn + preset Tailwind + Storybook), al crear los fronts.

Los paquetes se compilan a `dist/` (`pnpm turbo run build --filter="./packages/*"`); Jest los resuelve desde `src/` (`jest.base.cjs`).

Infra local (`docker compose` en la raíz): PostgreSQL 17 en el puerto **`5433`** del host (el 5432 lo usa otro PostgreSQL local, `postgresql-local`), Redis `6379`, Mailpit `8025`.

**Estado actual (2026-12-23):** fase 0 completa; **fase 1** completa en los backends: `iam` del ERP listo (login, refresh rotado, 2FA, JWKS, usuarios y roles; ADR 0002) y `back-ecommerce` ya verifica los JWT del personal con ese JWKS; `products` del ERP listo (variantes, precio con IGV e historial, eventos al outbox) y la **integración ERP → e-commerce** por HTTP firmado desde el outbox (ADR 0003): el `catalog` del e-commerce proyecta productos y precios, y tiene la **ficha editable** (textos, SEO, garantía, categorías, marcas, imágenes), la **publicación** con las condiciones mínimas (doc 17 §3.5; permiso `ecommerce:catalog.publish`) y el **catálogo público** de la tienda (listado, detalle por slug con redirección 301, categorías; en la fase 3, búsqueda en español sin tildes con prefijos y errores de tipeo, filtros, orden, facetas y disponibilidad por stock); y las **cuentas de clientes** del e-commerce (módulo `customers`: registro, login, refresh rotado con cookies + CSRF, verificación de correo, recuperación de contraseña, perfil con DNI/RUC y consentimientos de la Ley 29733; correo por Mailpit/Resend); y el **contenido** de la tienda (módulo `content`: textos legales versionados e inmutables al publicarse, páginas por bloques, banners, menús y datos de la tienda; permiso `ecommerce:legal.publish`); y la **carga masiva de productos** del ERP (módulo `imports`: CSV con simulación por fila y ejecución con los casos de uso de `products`; en la fase 3, también el **stock inicial valorizado** con documentos de saldo inicial). **Fase 2 en curso:** `cart` del e-commerce listo (invitado con token y cliente con JWT, fusión con tope al iniciar sesión, guardar para después, recálculo con precios vigentes y desglose del IGV, purga de invitados por Vercel Cron), el núcleo de `promotions` (motor declarativo de producto y pedido con 2x1/NxM y escalonadas, combinabilidad por prioridad y mayor beneficio, prorrateo por resto mayor, cupones con códigos genéricos o personales aplicados en el carrito, envío gratis o con descuento por destino y método, y backoffice con `ecommerce:promotions.write`; canje reservado al crear el pedido); y `shipping` (cotización por zonas de Ubigeo, métodos y tarifas plana/peso/monto con fecha estimada en días hábiles, backoffice con `ecommerce:shipping_rates.write`, destino y método elegidos en el carrito con el envío sumado al total) junto con las **direcciones de clientes** con Ubigeo; y el **checkout con pedidos** (`orders`: `Idempotency-Key`, pedido `pending_payment` con snapshots, IGV por línea, boleta/factura y 3 estados, reserva atómica de canjes, cancelación y vencimiento a los 30 min por Vercel Cron); y `payments` (cobro con Culqi por token de tarjeta o Yape con 3DS e `Idempotency-Key`, pedido confirmado y canjes confirmados al pagar, webhook verificado consultando el cargo —ADR 0004—, cobros duplicados o tardíos devueltos solos, devoluciones parciales y totales con cancelación desde el backoffice con `ecommerce:payments.refund`); y el **Libro de Reclamaciones virtual** (`complaints`: hoja pública sin cuenta ni pedido obligatorio, correlativo sin huecos por año, constancia por correo, plazo de 15 días hábiles con semáforo, respuesta y cierre desde el backoffice con `ecommerce:complaints.manage`, hoja inmutable en la BD, `ComplaintFiled`/`ComplaintUpdated` al outbox y gestión interna en el `complaints` del ERP: bandeja con semáforo, responsable e historial de acciones inmutable); y `notifications` (correos transaccionales con plantillas integradas y versionadas desde el backoffice, registro con clave de idempotencia, reintentos por Vercel Cron, webhook de Resend firmado con Svix, lista de supresión por rebotes y reenvío con `ecommerce:notifications.manage`: verificación de correo, contraseña, confirmación de pedido, cancelación, reembolso y Libro de Reclamaciones); y `approvals` del ERP (motor común: políticas por monto y % de descuento con prioridad y vigencia, niveles por rol, separación de funciones, 2FA opcional, bandeja y decisiones inmutables), que aprueba las **promociones con descuento alto** del e-commerce por eventos firmados en **ambos sentidos** (relay del outbox también en `back-ecommerce`; el e-commerce decide si pedir aprobación con una copia local de las políticas). **Fase 3 en curso:** `inventory` del ERP (almacenes y ubicaciones, documentos de saldo inicial, ajustes con aprobación y cambios de estado sobre un ledger inmutable con costo promedio ponderado y campos del kardex SUNAT, `StockUpdated` proyectado en la tienda) y la **reserva síncrona de stock** que el e-commerce pide antes de cobrar, confirmada con `OrderPaid` y liberada con `OrderCancelled` (o por Cron a los 15 min); y `sales` del ERP (pedido de venta `WEB-<n>` creado con `OrderPaid`, que lleva el pedido completo —no hay `OrderPlaced`—, cliente B2C por documento, **asignación a almacén** por Ubigeo y prioridad, despacho con salida por venta y costo de venta, couriers manuales con enlace de seguimiento, entrega registrada en el ERP y `ShipmentDispatched`/`ShipmentDelivered` proyectados en el pedido de la tienda con su estado de preparación y correos, anulación si nada salió); y `billing` del ERP (boleta o factura al recibir `OrderPaid` y nota de crédito total con `OrderCancelled` o por monto en los reembolsos manuales, series por canal con correlativo sin huecos, envío al PSE —**falso** hasta elegir el proveedor— con reintentos y Cron, datos del emisor en `settings`, e `InvoiceIssued` proyectado en el pedido de la tienda y enviado al cliente por correo); y las **devoluciones** (`returns` en ambos backends: solicitud del cliente sobre lo entregado dentro de 30 días con monto prorrateado, aprobación automática o por `ecommerce:returns.manage`, `ReturnRequested` → recepción `DEV-<n>` e inspección en el ERP con reingreso `customer_return` al costo de salida → `ReturnInspected` → aviso al cliente con el resultado → reembolso por Culqi → `RefundCompleted` → **nota de crédito parcial** motivo 07 en `billing`); y el **cierre del ciclo del pedido** en la tienda (pedido `completed` por Vercel Cron al vencer el plazo de devolución tras la entrega y pedidos de invitado vinculados a la cuenta con el correo verificado); y los **cobros de Culqi** (`receivables` del ERP: cuenta por cobrar por cargo con `OrderPaid`, bajada por todo `RefundCompleted` —con o sin devolución—, liquidaciones registradas y cruzadas fila por fila, depósito y **cierre diario de ventas** con ocho controles por Vercel Cron); y los **contracargos** (registrados con su defensa y resultado en el backoffice de la tienda, sin poder devolver mientras siguen abiertos, con `ChargeDisputed`/`DisputeResolved` acreditados y revertidos en la cuenta por cobrar a Culqi del ERP); y la **conciliación operativa diaria** de la tienda con Culqi (Vercel Cron que lista los cargos y devoluciones del día en Culqi y los cruza con la BD: webhooks perdidos, cobros sin pedido, montos distintos y devoluciones atascadas o fallidas, revisada por tesorería); y los **derechos ARCO** (Ley 29733: descarga de datos y eliminación de la cuenta por el cliente, bandeja de solicitudes con plazo en días hábiles y `ecommerce:customers.data_requests`, anonimización que conserva lo fiscal, consentimientos y reclamos, y `CustomerAnonymized` → `sales` del ERP); y la **configuración con vigencia** (`settings` del ERP: versiones de parámetros y políticas sin efecto retroactivo y auditadas, `SettingsChanged` con la foto por clave y `CompanyProfileChanged`; la tienda copia IGV, plazo de devolución —el vigente al comprar— y de pago, y toma del ERP su identidad legal); y la **purga por retención** (`retention` en ambos backends: Vercel Cron diario que borra o limpia por lotes lo vencido según la tabla del doc 17 §3.10 —outbox entregado, eventos procesados, intentos de login, sesiones, webhooks, IP de pedidos, registro de correos— y registra cada corrida en `audit_logs`). Los **avisos al personal** (`alerts` en ambos backends, ADR 0005): bandeja calculada al consultar con las reglas de cada sistema filtradas por los permisos del JWT, foto diaria de la tienda al ERP con `StaffAlertsReported` y **resumen diario por correo** que manda el ERP a cada persona con lo suyo de los dos sistemas. El **límite por IP** (`@nestjs/throttler` con contadores en Redis/Upstash, 429 en Problem Details) protege login, registro, recuperación de contraseña, Libro de Reclamaciones, cupones y pagos de la tienda y el login del ERP, con la IP real del cliente (BFF con secreto o `x-vercel-forwarded-for`). **Fase 4 en curso:** `purchasing` del ERP (proveedores con documento validado y cuentas bancarias verificadas por otra persona con el motor de aprobaciones, órdenes de compra de bienes en PEN o USD con IGV y aprobación por monto, y recepción contra la OC que entra al stock con `purchase_receipt` —SUNAT 02— al costo de la orden) y `payables` del ERP (facturas de proveedor desde su XML UBL validado, match de 3 vías con tolerancia, gastos y excepciones aprobados, factura negociable con disconformidad en 8 días hábiles, cuenta por pagar con cuotas, antigüedad de saldos y detracciones con su depósito, con avisos de detracciones y del plazo de disconformidad) y `treasury` del ERP (cuentas bancarias de la empresa, lotes de pago a proveedores con **control dual** y 2FA, un pago por proveedor a su cuenta verificada con las cuotas reservadas, ejecución registrada con número de operación y bancarización que baja las cuotas y la cuenta por pagar, y **conciliación bancaria**: extractos importados en orden y cuadrados, cruce automático con pagos, liquidaciones de Culqi —que deposita, cerrando la conciliación de 3 vías— y detracciones, conciliación a mano con comisiones, ITF y otros conceptos, y partidas en tránsito) y `reports` del ERP (consultas en línea: ventas y margen por día, mes, producto o categoría, valorización del inventario actual o a una fecha, inventario sin movimiento, IGV del periodo y mermas del año contra 10 UIT) y la **contabilidad fase A** (`accounting` del ERP: asientos automáticos por reglas de contabilización y determinación de cuentas editables por el contador desde ventas, inventario, compras, pagos, detracciones, Culqi y banco, pendientes con motivo y aviso, extornos, asientos manuales aprobados por otra persona —ajustes, saldos de apertura y resumen de planilla desde CSV—, diferencia de cambio de cierre de los saldos en dólares, cierre mensual con lista de verificación y bloqueo del periodo, balance de comprobación y libro diario en CSV para el contador). **Fase 5 en curso:** las **reseñas de producto** de la tienda (`reviews`: solo compradores con la línea entregada, moderación con filtros automáticos que marcan, rechazo por la guía de contenido, reportadas visibles hasta revisarse, respuesta pública de la tienda, votos de utilidad ordenados por Wilson, valoración desnormalizada con promedio bayesiano y `m`/`C` editables por categoría, `sort=rating` en el catálogo, correo que pide reseñar a los 5 días de la entrega por Vercel Cron, aviso al personal y anonimización ARCO con nombre «Cliente») y las **preguntas y respuestas** de producto (cualquier cliente con cuenta pregunta, moderadas igual; responde la tienda —publicada al darla— y compradores verificados —moderados—, correo a quien preguntó y aviso al personal) y las **encuestas** (`feedback`: NPS, CSAT y CES tras la entrega por Vercel Cron con enlace de un solo uso que vence a los 30 días, una por pedido y por correo según la frecuencia del tipo, sin encuestar con un reclamo abierto, invitados incluidos, detractores con seguimiento a 48 h y aviso al personal, temas, métricas por mes con tasa de respuesta y `ecommerce:feedback.manage`) y el **programa de puntos** (`loyalty`: 1 punto por S/ 1 pagado en productos al cerrarse el pedido, libro inmutable por lotes con vencimiento FIFO y reversión sin saldo negativo si se devuelve dinero, canje por un **cupón personal** de monto fijo que es un descuento de pedido, puntos devueltos si el cupón vence sin usarse, ajustes, pasivo y `ecommerce:loyalty.manage`, por Vercel Cron diario) y los **segmentos de clientes** (`segments`: métricas y RFM por quintiles recalculados cada noche por Vercel Cron, segmentos estáticos por correo y dinámicos por reglas solo con el consentimiento de perfilamiento de la Ley 29733, y promociones restringidas a segmentos) y el **marketing por correo** (`marketing`: flujos de bienvenida, carrito abandonado, win-back y poscompra con cupón personal opcional, campañas programadas a segmentos con foto de destinatarios, tope semanal, centro de preferencias por tema, baja en un clic con `List-Unsubscribe`, atribución de ventas y avisos de vuelta al stock y de baja de precio, por Vercel Cron cada 15 min) y los **feeds de productos** (`feeds`: catálogo publicado para Google Merchant Center en RSS y para Meta en CSV, un ítem por variante a la venta, con caché de 1 h) y la **venta directa B2B** en el `sales` del ERP (clientes con RUC —el B2C de la tienda se convierte—, línea de crédito aprobada por `admin`, cotizaciones `COT-` con precios de la lista del cliente, IGV por línea y aprobación de descuento, y pedido `VD-` al aceptarlas con control de crédito: exposición + pedido ≤ límite y sin vencidos, si no `credit_hold` con aprobación excepcional; **factura al crédito por despacho** con cuota, neto pendiente y retención anticipada, cuenta por cobrar del cliente, cobros `COB-` identificados y aplicados a la cuota más antigua con bancarización, y **secuencia de cobranza** por Vercel Cron con correos, gestiones y retención del crédito por vencidos). **Fase 6 en curso:** la **contabilidad fase B** (`accounting` del ERP: libro mayor por cuenta, análisis de cuenta por tercero y comprobante, situación financiera y resultados por naturaleza y por función con un mapeo de cuentas a rubros editable y auditado, y Libro Diario 5.1 y Mayor 6.1 del PLE en TXT) y los **marketplaces** (`marketplaces` del ERP: módulo genérico detrás de `MarketplaceGateway` con un adaptador falso, oferta con el stock en línea menos un colchón por cuenta y el precio de su lista, pedidos importados por Vercel Cron o registrados a mano que pasan a pedido de venta `MKT-` con boleta o factura y cuenta por cobrar al marketplace, despacho propio informado, cancelación con nota de crédito y liquidación como la de Culqi; doc 18) y el **punto de venta** (`pos` del ERP: cajas de tienda, turnos con arqueo ciego y diferencia registrada, ventas `POS-` con boleta o factura, descuento con tope por política y cobros en efectivo, tarjeta Niubiz/Izipay o Yape/Plin registrados a mano —tarjeta y billetera como cuenta por cobrar al adquirente—, anulación en el turno y devoluciones con nota de crédito 07 y reingreso, y asiento del turno al cerrarlo; doc 19) y las **importaciones** (`customs` del ERP: expediente `IMP-` con las OC del exterior —incoterm en la OC—, factura del proveedor extranjero registrada a mano, DAM con sus tributos pagada y **conciliada con el banco** —IGV e IPM como crédito fiscal, percepción aparte—, gastos tomados de facturas de proveedor y **liquidación** `LIQ-` que los reparte por valor, peso o cantidad y revaloriza el stock con un documento `cost_revaluation`, mandando lo ya vendido al costo de ventas; doc 20). El **Ubigeo INEI** viene en la semilla de ambos backends (1 892 distritos; ⚠️ datos de 2021 por contrastar con el INEI, ver `docs/database.md`). Existen la capa de base de datos de ambos backends (Prisma 7.10.1; guía en `docs/database.md`), los paquetes compartidos y las **aplicaciones NestJS base** de `back-erp` (módulos `health`, `settings`, `files`) y `back-ecommerce` (`health`, `files`), con Swagger, Problem Details, logs Pino con correlation id, Jest (unitarias + e2e con Testcontainers), dependency-cruiser, Husky/commitlint y CI. Todavía **no hay aplicaciones Next.js**: no crear `front-*` hasta que el usuario lo pida. Conservar siempre `prisma/`, `prisma.config.ts` y los scripts `db:*`.

Versiones fijadas y motivo en `docs/adr/0001-typescript-6-jest-swc-nestjs-esm.md`; identidad del personal en `docs/adr/0002-iam-jwt-es256-jose-guard-propio.md` (`jose` + guard propio en lugar de passport/`@nestjs/jwt`); eventos entre sistemas en `docs/adr/0003-eventos-erp-ecommerce-por-webhook-firmado.md`; webhook de Culqi en `docs/adr/0004-webhook-culqi-verificado-consultando-el-cargo.md`. **TypeScript 6.0.3** (no 7, por typescript-eslint/Nest CLI), NestJS 12 (solo ESM) compilado a CommonJS, Jest 30 con **SWC** lanzado con `--experimental-vm-modules`.

**Documentación de dominio:** `docs/domain/` (índice en `docs/domain/README.md`) describe el negocio: catálogo, carrito, promociones/cupones/regalos, checkout, pedidos, postventa, reseñas/NPS, fidelización, comunicaciones, requisitos legales/tributarios de Perú, métricas y el **modelo de datos conceptual** (`12-modelo-de-datos-conceptual.md`). **Leer el documento correspondiente antes de diseñar tablas o casos de uso**; si una decisión de código contradice esos documentos, actualizar el documento o preguntar.

Cada subcarpeta tiene su propio `CLAUDE.md` con lo específico. Este archivo contiene las reglas comunes y se carga también al trabajar dentro de cualquier subcarpeta.

---

## Tecnología, metodología y stack (decidido)

**Monorepo:** pnpm · pnpm workspaces · Turborepo (remote cache en Vercel) · Node LTS fijada (`.nvmrc` + `engines` + `packageManager`)

**Backend:** Node.js · NestJS · TypeScript (`strict`) · PostgreSQL · **Prisma** (migraciones versionadas) · Swagger/OpenAPI (`@nestjs/swagger`)
- Validación: `class-validator` + `class-transformer`. Configuración: `@nestjs/config` + validación de entorno con **Zod**.
- Auth: `@nestjs/passport` + `@nestjs/jwt` · **argon2** · **JWT** de acceso corto · **refresh token** con rotación y detección de reutilización, hasheado en BD, cookie `httpOnly` + `Secure` + `SameSite` · **CSRF** en el endpoint de refresh.
- Autorización **RBAC** (CASL si crece). ERP: **2FA (TOTP)** y bloqueo tras intentos fallidos.
- `@nestjs/cqrs`: commands, queries, **domain events**. Errores de dominio con `Result`/`Either`.
- Redis (caché, rate limiting), Pino (`nestjs-pino`) + correlation id, `@nestjs/terminus`, `@nestjs/throttler`, `helmet`, CORS restringido.
- Errores HTTP **RFC 9457 (Problem Details)**, paginación estándar, versionado `/api/v1`.
- **Idempotency-Key** en checkout y pagos. **Concurrencia optimista** (columna `version`) en `Order` y `StockItem`.
- Dinero en **enteros (céntimos)** + moneda. Fechas en **UTC** en BD; mostrar en `America/Lima`.

**Integración E-commerce ↔ ERP**
- Cada back es un **bounded context** con su **propia base de datos** (`ecommerce_db`, `erp_db`). Nunca compartir tablas.
- Eventos de integración con **patrón Outbox**, entregados por **POST firmado (HMAC)** al otro back (ADR 0003); esquemas y firma en `packages/contracts`; consumidores **idempotentes** (`processed_events`) que descartan versiones atrasadas.
- **Saga / process manager** del pedido: reservar stock → pagar → confirmar → emitir comprobante, o compensar (liberar stock) si falla.
- **El ERP es la fuente de verdad** de SKU, costo, precio y stock. **El e-commerce** es dueño de la presentación (descripciones, imágenes, SEO).

**Frontend:** React · Next.js (**App Router**, Server Components por defecto) · TypeScript · Tailwind CSS · **shadcn/ui** (en `packages/ui` + **Storybook**)
- **BFF**: los route handlers de Next hacen de proxy al back; las cookies de sesión quedan en el dominio del front.
- **TanStack Query** · **Zustand** · **React Hook Form + Zod** · cliente API generado desde Swagger con **orval**.
- ERP: **TanStack Table**, **Recharts**. E-commerce: SEO (metadata, sitemap, JSON-LD), `next/image`, ISR. Locale `es-PE`.

**Testing:** Jest · coverage · Supertest (e2e) · **Testcontainers** · React Testing Library · **MSW** · **Playwright** · **test data builders** con `@faker-js/faker` · **dependency-cruiser** (el CI falla si `domain/` importa infraestructura)
- Umbrales: **≥ 80 % global**, **≥ 90 % en `domain/` y `application/`**.

**Calidad y DevOps:** ESLint + Prettier · Husky + lint-staged + commitlint · **GitHub Actions** (lint → dependency-cruiser → test + coverage → build) · **Renovate** + `pnpm audit` + **gitleaks** · scripts de **seed** · Docker solo para entorno local y tests (en Windows, usar **WSL2**)

**Arquitectura y metodología:** Hexagonal (Ports & Adapters) · DDD · DTO · CQRS · **TDD** en dominio y casos de uso · Conventional Commits · **ADRs** en `docs/adr/` · **Event Storming** + **glosario** (`docs/glossary.md`) · plantillas de issue/PR + **Definition of Done** + GitHub Projects

**Roadmap (detalle de tablas por fase en `docs/domain/12-modelo-de-datos-conceptual.md` §5):** 0) monorepo + infra + CI + `settings` + `files` · 1) identidad (clientes y personal) + backoffice base + catálogo con publicación + `content` + `imports` · 2) carrito + promociones + checkout + pago + reclamos + `approvals` · 3) inventario + reserva síncrona + venta + despacho/courier + facturación electrónica + devoluciones + cobros de Culqi → **lanzamiento** · 4) operación interna: compras, cuentas por pagar, tesorería, contabilidad fase A, reportes · 5) crecimiento: reseñas, NPS, fidelización, marketing, feeds, B2B · 6) contabilidad fase B, marketplaces, POS, importaciones

**Arquitectura de aplicaciones:** un **único backoffice** (`front-erp`) para el personal, cuyo BFF llama a `back-erp` o a `back-ecommerce` según la sección. El `iam` del ERP es el **único proveedor de identidad del personal**: firma JWT con clave asimétrica y publica JWKS; `back-ecommerce` verifica esos tokens (permisos con prefijo `erp:` / `ecommerce:`). Los clientes tienen identidad propia en `back-ecommerce`. Entre sistemas todo es por eventos, **salvo la reserva de stock** (llamada síncrona antes de cobrar). Una sola empresa (un RUC). Revisión integral y brechas en `docs/domain/17-revision-integral.md`.

**Claude Code:** skills `/new-module`, `/new-use-case`, `/new-adr` (en `.claude/skills/`); hooks en `.claude/settings.json` (scripts en `scripts/claude-hooks/`): bloquean la edición de `.env*` (salvo `.env.example`) y formatean con Prettier cada archivo editado.

---

## Despliegue en Vercel

- **4 proyectos de Vercel** desde el mismo repo, cada uno con su *Root Directory*. Deploy por Git: **preview por PR**, producción desde `main`.
- **Backends NestJS en Vercel Functions** (soporte sin configuración con Fluid compute). Implicancias:
  - Sin procesos permanentes: **no usar BullMQ workers**. Trabajo interno diferido con **Vercel Queues** (`@vercel/queue`) detrás de un puerto `MessageBus`; en local, adaptador en memoria o Redis.
  - **Eventos entre los dos backs: HTTP firmado (HMAC) desde el outbox** (ADR 0003; los topics de Vercel Queues no cruzan proyectos). **Outbox relay**: publicar tras la escritura (`waitUntil`) + **Vercel Cron** como barrido de seguridad, con reintentos exponenciales en el propio outbox.
  - Trabajos cortos; nada que dependa de estado en memoria entre requests.
- **Región de funciones: `gru1` (São Paulo)**, la más cercana a Perú (por defecto Vercel usa `iad1`). Base de datos y Redis en la **misma región**.
- **PostgreSQL: Neon** (Vercel Marketplace), usando la **URL con pooling** para Prisma (serverless abre muchas conexiones). Branches de Neon para previews.
- **Redis: Upstash** (Vercel Marketplace). **Archivos: Vercel Blob** detrás de un puerto `FileStorage` (local: disco). **Emails: Resend** (local: Mailpit).
- Variables de entorno en Vercel por entorno (Development / Preview / Production); `vercel env pull` para local.
- Observabilidad: logs de Vercel + **Sentry**.
- ⚠️ El plan **Hobby de Vercel es solo para uso personal no comercial**: para vender se necesita **Pro**. Revisar también los límites de Cron/Queues según el plan.

---

## Requisitos de Perú

- **Moneda:** soles (`PEN`, `S/`), en céntimos. Dejar `Money` preparado para `USD`.
- **IGV 18 %:** al consumidor se le muestra el **precio final con IGV incluido**; internamente guardar base imponible + IGV para los comprobantes. Tasa configurable, no fija en el código.
- **Facturación electrónica SUNAT:** **boleta** (consumidor, DNI) y **factura** (empresa, RUC), también notas de crédito por devoluciones. Se emite a través de un **PSE/OSE** por API (no directo a SUNAT), detrás de un puerto `ElectronicInvoicing`. Vive en el ERP (módulo `billing`).
- **Documentos de identidad** como value objects: **DNI** (8 dígitos), **RUC** (11 dígitos con dígito verificador), carné de extranjería y pasaporte.
- **Direcciones** con **Ubigeo** INEI (departamento / provincia / distrito).
- **Pasarela de pago: Culqi** (decidido), detrás del puerto `PaymentGateway` (adaptador `CulqiPaymentGateway`). Los datos de tarjeta se tokenizan en el navegador con Culqi Checkout y **nunca pasan por nuestros servidores**; el back crea el cargo con la llave secreta y confirma por **webhook** (idempotente; autenticación básica y verificado **consultando el cargo** a Culqi, ADR 0004). Llaves de prueba en dev/preview, llaves live solo en Production de Vercel. Confirmar comisiones y soporte de Yape/Plin al contratar.
- **Libro de Reclamaciones virtual** (Indecopi): obligatorio, visible en la tienda, con registro, número correlativo, constancia al cliente y seguimiento del plazo legal de respuesta.
- **Ley N.º 29733 de Protección de Datos Personales:** consentimiento explícito, política de privacidad, derechos ARCO, consentimiento separado para marketing.
- **Términos y condiciones**, política de cambios y devoluciones, y datos de la empresa (razón social, RUC) visibles en la tienda.

---

## Pendiente de decidir

- ❓ **Proveedor PSE/OSE** para facturación electrónica (ej. Nubefact u otro con API REST y entorno de pruebas). **Decidir antes de la fase 3**; hasta entonces el puerto `ElectronicInvoicing` usa un adaptador falso para tests.
- ❓ **Courier** (más adelante, detrás de un puerto `ShippingProvider`).

### Backlog opcional (no prioritario)

Columnas de auditoría y soft delete donde aplique · cabeceras CSP + checklist OWASP ASVS nivel 1 · validación de contratos de eventos en tests · Stryker (mutation testing) en dominio · k6 en checkout · Lighthouse CI + Web Vitals · analítica con banner de consentimiento · changesets/release-please · diagramas C4 en Mermaid · subagente revisor de reglas hexagonal/DDD · OpenTelemetry.

---

## Reglas comunes de arquitectura (backends)

- **Dominio puro:** `domain/` no importa NestJS, Prisma, SDKs de Vercel ni librerías de infraestructura. Solo TypeScript.
- **Dependencias hacia adentro:** `infrastructure → application → domain`. Nunca al revés.
- **Puertos** (interfaces) en `domain/` o `application/`; **adaptadores** en `infrastructure/`. Inyección vía tokens de NestJS. Todo servicio externo (pagos, SUNAT, colas, archivos, email) es un adaptador intercambiable.
- **DTOs** solo en los bordes (HTTP, mensajería). Nunca exponer entidades de dominio ni modelos de Prisma en la API. Mappers explícitos.
- **DDD:** agregados con invariantes protegidas, value objects inmutables (`Money`, `Email`, `Sku`, `Quantity`, `Dni`, `Ruc`, `Ubigeo`…), un repositorio por agregado, eventos de dominio.
- Un módulo de NestJS por bounded context / subdominio.

Estructura base por módulo:

```
src/
  modules/<contexto>/
    domain/           entidades, agregados, value-objects, eventos, puertos de repositorio, errores
    application/      casos de uso (commands/queries), DTOs de aplicación, puertos de salida
    infrastructure/
      http/           controllers, DTOs de request/response (class-validator + Swagger)
      persistence/    repositorios Prisma (adaptadores), mappers
      messaging/      outbox, publicadores/consumidores de eventos
  shared/             kernel compartido (Result, Entity base, ValueObject base, errores)
  config/             configuración y validación de entorno
prisma/               schema.prisma y migraciones
test/                 e2e
```

## Comandos (desde la raíz)

- `pnpm install` · `pnpm db:up` (PostgreSQL en Docker) · `pnpm db:generate` · `pnpm db:verify` (sin Docker)
- `pnpm check` — formato + lint + typecheck + tests con cobertura + build + depcruise (lo mismo que el CI; **requiere Docker** por los e2e con Testcontainers)
- `pnpm turbo run test` — solo unitarias (sin Docker)
- `pnpm --filter ./back-erp start:dev` (3002) · `pnpm --filter ./back-ecommerce start:dev` (3001) — Swagger en `/api/docs`
- `pnpm depcruise` · `pnpm format` · `pnpm format:check`

## Convenciones generales

- Código, nombres y commits en **inglés**; documentación y conversación con el usuario en **español**. Términos legales peruanos sin traducir cuando no tengan equivalente (`boleta`, `ubigeo`, `ruc`).
- TypeScript `strict: true`, sin `any` salvo justificación.
- Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `chore:`…).
- Secretos solo en `.env` / variables de Vercel (nunca commitear); mantener `.env.example` actualizado.
- Usar **pnpm** (no npm ni yarn). Comandos por app con `pnpm --filter <app> <script>` o `turbo run <task>`.
- Entorno del usuario: Windows 10 + PowerShell. Dar comandos en sintaxis PowerShell.
