# front-erp — Backoffice (ERP + administración del e-commerce)

Aplicación **Next.js (App Router) + React + TypeScript + Tailwind CSS + shadcn/ui** para el personal interno. Es el **único panel de administración** de la plataforma: su **BFF** llama a `back-erp` o a `back-ecommerce` según la sección (doc 17 §3.1). Un solo login de personal, emitido por el `iam` del ERP; el mismo token sirve para ambos backs (permisos `erp:` / `ecommerce:`). Stack, despliegue en Vercel y requisitos de Perú en `../CLAUDE.md` (se carga automáticamente).

**Estado:** sin código. No generar el proyecto hasta que el usuario lo pida.

## Datos de ejecución (previstos)

- Puerto local: `3003` · producción en **Vercel**
- APIs (solo en el servidor, para el BFF): `ERP_API_URL=http://localhost:3002/api/v1` · `ECOMMERCE_API_URL=http://localhost:3001/api/v1`
- Locale `es-PE`, moneda `S/`, zona horaria `America/Lima`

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
- Estructura por **features** (`src/features/inventory`, `purchasing`, `payables`, `treasury`, `sales`, `receivables`, `billing`, `accounting`, `complaints`, `settings`, `approvals`, `imports`…) y, para el e-commerce, `src/features/store/*` (`catalog`, `promotions`, `content`, `customers`, `returns`, `reviews`, `marketing`); componentes base desde `packages/ui`.
- Generar **dos clientes HTTP con orval** (uno por Swagger de cada back).
- Tipos y cliente HTTP **generados con orval** desde el Swagger del back.

## Comandos

_Se completarán al generar el proyecto (con pnpm: `dev`, `test`, `test:cov`, `e2e`, `lint`, `build`)._
