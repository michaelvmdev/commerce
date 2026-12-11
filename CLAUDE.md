# Commerce — E-commerce + ERP (Perú)

Monorepo (**pnpm workspaces + Turborepo**) con 4 aplicaciones que forman una plataforma de comercio para vender en **Perú**, desplegada en **Vercel**:

| Carpeta            | Rol                                         | Puerto dev | Vercel                 |
|--------------------|---------------------------------------------|------------|------------------------|
| `back-ecommerce/`  | API de la tienda online (NestJS)            | 3001       | Proyecto (Functions)   |
| `back-erp/`        | API del ERP de gestión (NestJS)             | 3002       | Proyecto (Functions)   |
| `front-ecommerce/` | Tienda pública (Next.js)                    | 3000       | Proyecto (Next.js)     |
| `front-erp/`       | Panel de administración del ERP (Next.js)   | 3003       | Proyecto (Next.js)     |

Paquetes compartidos previstos (en `packages/`, aún no creados): `contracts` (esquemas Zod de eventos de integración), `ui` (shadcn + preset Tailwind + Storybook), `peru` (value objects y validadores peruanos), `tsconfig`, `eslint-config`.

Infra local (`docker compose` en la raíz): PostgreSQL 17 en el puerto **`5433`** del host (el 5432 lo usa otro PostgreSQL local, `postgresql-local`), Redis `6379`, Mailpit `8025`.

**Estado actual (2026-12-02):** existe la **capa de base de datos** de ambos backends (Prisma 7.10.1: esquemas, migraciones, semillas y verificación; guía en `docs/database.md`). Todavía **no hay aplicaciones NestJS ni Next.js**: no crear scaffolding (`nest new`, `create-next-app`, etc.) hasta que el usuario lo pida explícitamente. Al hacerlo, conservar `prisma/`, `prisma.config.ts` y los scripts `db:*` de cada `package.json`.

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
- Eventos de integración con **patrón Outbox**; esquemas en `packages/contracts`; consumidores **idempotentes**.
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

**Claude Code:** skills `/new-module`, `/new-use-case`, `/new-adr`; hooks de Prettier/ESLint tras editar y bloqueo de edición de `.env`. _Se crean junto con el scaffolding (necesitan que existan las herramientas)._

---

## Despliegue en Vercel

- **4 proyectos de Vercel** desde el mismo repo, cada uno con su *Root Directory*. Deploy por Git: **preview por PR**, producción desde `main`.
- **Backends NestJS en Vercel Functions** (soporte sin configuración con Fluid compute). Implicancias:
  - Sin procesos permanentes: **no usar BullMQ workers**. Colas y eventos con **Vercel Queues** (`@vercel/queue`) detrás de un puerto `MessageBus`; en local, adaptador en memoria o Redis.
  - **Outbox relay**: publicar tras el commit + **Vercel Cron** como barrido de seguridad de eventos pendientes.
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
- **Pasarela de pago: Culqi** (decidido), detrás del puerto `PaymentGateway` (adaptador `CulqiPaymentGateway`). Los datos de tarjeta se tokenizan en el navegador con Culqi Checkout y **nunca pasan por nuestros servidores**; el back crea el cargo con la llave secreta y confirma por **webhook** (firma verificada, idempotente). Llaves de prueba en dev/preview, llaves live solo en Production de Vercel. Confirmar comisiones y soporte de Yape/Plin al contratar.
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

## Convenciones generales

- Código, nombres y commits en **inglés**; documentación y conversación con el usuario en **español**. Términos legales peruanos sin traducir cuando no tengan equivalente (`boleta`, `ubigeo`, `ruc`).
- TypeScript `strict: true`, sin `any` salvo justificación.
- Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `chore:`…).
- Secretos solo en `.env` / variables de Vercel (nunca commitear); mantener `.env.example` actualizado.
- Usar **pnpm** (no npm ni yarn). Comandos por app con `pnpm --filter <app> <script>` o `turbo run <task>`.
- Entorno del usuario: Windows 10 + PowerShell. Dar comandos en sintaxis PowerShell.
