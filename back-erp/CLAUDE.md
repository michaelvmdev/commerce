# back-erp — API del ERP de gestión

API REST en **NestJS + TypeScript** que da servicio a `front-erp` (a través de su BFF). ERP **pequeño** para gestionar la operación del e-commerce en Perú. Arquitectura **hexagonal + DDD**. Stack, reglas comunes, despliegue en Vercel y requisitos de Perú en `../CLAUDE.md` (se carga automáticamente).

**Estado:** capa de base de datos (`prisma/`: 143 tablas, migraciones con CHECK y triggers — partida doble, ledger inmutable, comprobantes inmutables, separación de funciones —, semillas, verificación) y **aplicación NestJS base** (fase 0): módulos `health` (`GET /api/v1/health`, público), `settings` (`GET /api/v1/settings/effective`, `GET /api/v1/settings/:kind/:key`, parámetros con vigencia) y `files` (casos de uso cableados, sin endpoints aún). **Fase 1 completa:** `iam` (ver «Auth»), `products` (ver «Productos y precios»), `integration` (relay del outbox, ver «Integración con el e-commerce») e `imports` de productos (ver «Importaciones»). Guía de BD en `../docs/database.md`.

## Datos de ejecución

- Puerto local: `3002` · Swagger en `/api/docs` · prefijo global `/api/v1`
- Base de datos: PostgreSQL `erp_db` (propia) vía **Prisma** · producción en **Neon** (URL con pooling)
- Producción: **Vercel Functions**, región `gru1`
- **Fuente de verdad** de SKU, costo, precio y stock para toda la plataforma

## Bounded contexts / módulos previstos (alcance inicial)

| Módulo       | Responsabilidad                                                        |
|--------------|------------------------------------------------------------------------|
| `iam`        | **Proveedor de identidad único del personal** (ERP y e-commerce): usuarios, roles y permisos (`erp:` / `ecommerce:`), JWT firmados con **clave asimétrica** y publicados como **JWKS**, refresh token, **2FA (TOTP)** |
| `settings`   | Empresa (RUC, régimen, flags tributarios), series por canal y establecimiento, **parámetros tributarios y políticas con vigencia** (IGV, UIT, umbrales, tasas, días de devolución…); emite `SettingsChanged` |
| `approvals`  | Motor común de aprobaciones (OC, pagos, cuentas bancarias, descuentos, crédito, asientos manuales, ajustes de inventario, promociones del e-commerce). Nadie aprueba lo que creó |
| `files`      | Adjuntos (XML/PDF/CDR, actas, informes, extractos) en Vercel Blob con clasificación (pública/privada/fiscal) y retención |
| `imports`    | Carga inicial y masiva por CSV/Excel con simulación y registro por fila (productos, stock inicial valorizado, proveedores, clientes, saldos de apertura) |
| `products`   | Maestro de productos: SKU, costo, precio de venta (con IGV), categorías |
| `inventory`  | Stock por almacén, movimientos (entrada, salida, ajuste, reserva)      |
| `purchasing` | Proveedores (con RUC), órdenes de compra con aprobación, recepción → entrada de stock, conformidad de servicios |
| `payables`   | Facturas de proveedor (XML, match de 3 vías), cuentas por pagar con cuotas, detracciones, percepciones, anticipos |
| `treasury`   | Cuentas bancarias, lotes de pago con control dual, conciliación bancaria, tipos de cambio |
| `sales`      | Pedidos de todos los canales (e-commerce y B2B), clientes de facturación/B2B, cotizaciones, crédito, preparación/envío |
| `receivables`| Cuentas por cobrar (cliente, Culqi, marketplace), cobros y su aplicación, anticipos, retenciones recibidas, gestión de cobranza, castigos |
| `shipping`   | Envío **físico**: couriers, despachos, guías, tracking (la cotización vive en el e-commerce) |
| `returns`    | Recepción e inspección de devoluciones, destino del stock |
| `billing`    | **Facturación electrónica SUNAT**: boletas, facturas y notas de crédito vía PSE/OSE (puerto `ElectronicInvoicing`), series y correlativos |
| `accounting` | Asientos automáticos (reglas de contabilización), PCGE, periodos y cierres, activos fijos, diferencia de cambio |
| `complaints` | Gestión de reclamos del Libro de Reclamaciones: asignación, respuesta, control de plazo |
| `reports`    | Lectura: ventas, stock bajo, valorización de inventario, IGV del período, antigüedad de saldos |

Contabilidad: teoría en `../docs/domain/16-contabilidad.md` (módulo `accounting`). Decisiones tomadas (§15): **fase A** asientos automáticos desde los módulos + exportación al contador, **fase B** mayor, estados financieros y libros electrónicos; PCGE 2019 como semilla; **reglas de contabilización como configuración** editable por el contador; reconocimiento de ingresos al emitir o a la entrega (configurable); cuenta por cobrar propia para Culqi; PEN funcional con revaluación mensual SBS; correcciones **solo por extorno**; cierre mensual con bloqueo de periodo; planilla fuera del ERP (se importa el asiento); régimen tributario y norma contable a definir con el contador antes de la fase A.

Fuera de alcance por ahora: planillas/RR.HH. (se importa el asiento resumen; registrar en un ADR si se agregan).

Agregados clave: `Product`, `StockBalance`, `InventoryDocument`, `StockReservation`, `Supplier`, `PurchaseOrder`, `SupplierInvoice`, `Payable`, `SalesOrder`, `Invoice`, `Receivable`, `JournalEntry`, `Complaint`, `User`. Value objects: `Money`, `Sku`, `Quantity`, `WarehouseId`, `Ruc`, `Dni`, `InvoiceSeries`.

Teoría de ventas, facturación, cuentas por cobrar y cobranzas en `../docs/domain/15-ventas-y-cobranzas.md`. Decisiones tomadas (§16): MVP solo e-commerce B2C (B2B en fase 5), comprobante e-commerce emitido al confirmarse el pago, **cuenta por cobrar a Culqi** por cada cargo conciliada con liquidación y banco, crédito B2B solo con historial y bloqueo automático por vencidos, aplicación de cobros a la cuota indicada o la más antigua, secuencia de cobranza −3/0/+7/+15/+30 días con gestiones registradas, **series por canal**, **cierre diario de ventas** con cero excepciones como meta, recaudación bancaria y comisiones de vendedores fuera del MVP.

Teoría de compras, facturas de proveedor, cuentas por pagar y pagos en `../docs/domain/14-compras-y-cuentas-por-pagar.md`. Decisiones tomadas (§17): facturas por **XML validado en SUNAT** (no tipear), **match de 3 vías** con tolerancia ±1 % o S/ 1 por línea, OC < S/ 5 000 aprueba `manager` y ≥ S/ 5 000 `admin`, pagos siempre con **control dual** y registrados con número de operación (sin integración bancaria en el MVP), PEN y USD, cuentas bancarias de proveedores con verificación independiente, contabilidad según doc 16 (asientos automáticos; categorías de gasto mapeadas al PCGE), proveedores extranjeros registrados desde el inicio. Montos, tasas y plazos tributarios (bancarización, detracciones, percepciones, retenciones) son **configuración con vigencia**, nunca constantes en el código.

Teoría completa de inventario y almacenes en `../docs/domain/13-inventario-y-almacenes.md`. Decisiones tomadas (§18): costo **promedio ponderado móvil** a nivel empresa, stock negativo prohibido, almacén + ubicación (`GENERAL` por defecto) desde el inicio, reserva de red al pagar (**API síncrona** `POST /reservations` llamada por el e-commerce antes de cobrar, idempotente por pedido) y asignación a almacén al confirmar, kits virtuales, conteos cíclicos ABC ciegos, campos del kardex SUNAT desde el primer movimiento.

Invariantes importantes:
- El stock disponible nunca es negativo; todo cambio de stock queda como `StockMovement` (auditable, nunca se edita ni borra).
- Un comprobante emitido nunca se modifica ni se borra; se corrige con nota de crédito.
- Correlativos de comprobantes sin huecos ni duplicados por serie.

## Productos y precios (módulo `products`)

- Agregado `Product` con sus variantes (SKU). Tipos soportados: `simple` (1 variante sin opciones) y `variant` (1 a 3 opciones, combinaciones únicas, hasta 100 variantes). Kits, digitales y gift cards llegan con su lógica.
- SKU en mayúsculas, **único en la empresa e inmutable**; código de barras GTIN con dígito verificador. `igv_affectation_code` se deriva de la categoría tributaria (gravado 10, exonerado 20, inafecto 30).
- Estados `active` / `inactive` / `archived` (**archivar es definitivo** y archiva las variantes; nunca se borra). No se puede archivar la última variante.
- Ediciones con concurrencia optimista: el front envía `version` y recibe 409 `products.version_mismatch` si otro cambió el producto.
- **Precio** = lista `DEFAULT` (con IGV, desde 1 unidad, sin vigencia), agregado `VariantPrice` serializado por `variants.version`. Cada cambio cierra el tramo vigente de `price_history` y abre otro con autor y motivo. **Precio tachado** solo si no supera el mayor precio vigente en los últimos **30 días** (`COMPARE_AT_LOOKBACK_DAYS`). Precio mínimo ≤ precio.
- Endpoints: `GET/POST /products`, `GET/PATCH /products/:id`, `POST /products/:id/variants`, `PATCH /products/:id/variants/:variantId`, `PUT /products/:id/status`, `PUT /products/:id/variants/:variantId/status` (`erp:products.read` / `erp:products.write`); `PUT /variants/:variantId/price` (`erp:prices.write`), `GET /variants/:variantId/price-history`; `GET/POST /product-categories` y `/brands`. Búsqueda por nombre, SKU o código de barras con paginación estándar (`page`, `pageSize` ≤ 100).
- Cada cambio escribe `ProductCreated` / `ProductUpdated` / `PriceChanged` en `outbox_events` **en la misma transacción** (`src/shared/infrastructure/persistence/outbox.ts`). El relay (módulo `integration`) los entrega a back-ecommerce.
- El costo no vive aquí: sale de la valorización del inventario (promedio ponderado, fase 3; stock inicial valorizado vía `imports`).

## Importaciones (módulo `imports`)

- Doc 17 §3.9. Por ahora solo **productos**; el diseño (puertos `ImportJobRepository` / `ImportReadModel`, tablas `import_jobs` e `import_job_rows`) admite otras entidades.
- **Plantilla CSV** (`GET /imports/templates/products`, UTF-8 con BOM para Excel): una fila por variante; las filas con el mismo `grupo` forman un producto con variantes y los datos del producto (`nombre`, `descripcion`, `categoria` por código, `marca` por nombre) van en la primera fila del grupo (las demás, vacías o iguales); sin `grupo`, cada fila es un producto simple. Opciones en `opcion_N`/`valor_N` (hasta 3), `afectacion_igv`, `vendible`, `peso_gramos`, `precio` y `precio_minimo` en soles con IGV (`49.90`, `49,90`, `S/ 1,299.00`). **Sin precio tachado**: no se puede mostrar uno que nunca se cobró (regla de 30 días de `products`).
- Lector propio (sin dependencias): separador `,` `;` o tabulador, UTF-8 o **Windows-1252** (el «CSV» de Excel), comillas RFC 4180. Hasta **1 000 filas** y 2 MB; Excel (.xlsx) queda pendiente.
- **Simular** (`POST /imports/products`, multipart `file`): guarda el archivo (privado, dueño `import_job`), valida cada fila con la plantilla, las **mismas reglas del agregado `Product`** y la BD (categorías y marcas activas, SKUs existentes, SKUs repetidos en el archivo) y registra el resultado por fila sin crear nada (`dry_run`, `validated`). Si una fila de un producto falla, todo el producto queda en error. Un archivo ilegible (encabezados ajenos, comillas sin cerrar) responde 422 sin crear el trabajo.
- **Ejecutar** (`POST /imports/:id/execute`): solo si la simulación no tuvo errores (422 `imports.has_errors`); vuelve a validar contra la BD y crea cada producto con `CreateProductCommand` y su precio con `SetVariantPriceCommand` (motivo `Importación <id>`), así salen los mismos eventos al outbox. Cada producto se registra al terminar (`created_entity_type = variant`). Toma el trabajo de forma atómica (`validated` → `running`; 409 `imports.in_progress`); si una ejecución murió, se puede reanudar a los 15 min y no repite lo ya creado. 409 `imports.already_executed` si ya terminó.
- Consultas: `GET /imports?entity=`, `GET /imports/:id`, `GET /imports/:id/rows?status=error` (paginadas). Permisos: `erp:imports.run` (solo `admin` en la semilla) y, para simular/ejecutar productos, también `erp:products.write` y `erp:prices.write`.
- ⚠️ La ejecución corre dentro de la petición: con 1 000 filas en Neon puede tardar más de un minuto; revisar `maxDuration` de la función en Vercel o pasarla a Vercel Queues si crece. Pendiente: stock inicial valorizado (con `inventory`, fase 3), proveedores, clientes B2B, saldos de apertura, actualizaciones masivas de precio y Excel.

## Integración con el e-commerce

- **Publica:** `ProductCreated`, `ProductUpdated`, `PriceChanged`, `StockUpdated`, `SettingsChanged`, `ShipmentDispatched`/`ShipmentDelivered`, `InvoiceIssued`, `ReturnInspected`/`RefundApproved` (Outbox → POST firmado, ADR 0003; esquemas en `packages/contracts`). Lista completa en `../docs/domain/12-modelo-de-datos-conceptual.md` §4.
- **Consume:** `OrderPlaced` (reserva stock), `OrderPaid` (confirma reserva, emite comprobante, crea cuenta por cobrar a Culqi), `OrderCancelled` (libera stock / nota de crédito), `ReturnRequested`, `RefundCompleted` (nota de crédito), `ChargeDisputed`/`DisputeResolved`, `ComplaintFiled`, `CustomerAnonymized` (conserva lo fiscal, anonimiza lo demás).
- Consumidores **idempotentes** (guardar ids de eventos procesados).
- **Relay del outbox** (módulo `integration`, ADR 0003): toma lotes con `FOR UPDATE SKIP LOCKED` (lease en `next_attempt_at`), arma el sobre, lo valida con el contrato y hace un **POST firmado** (HMAC, cabeceras `webhook-*`) a `ECOMMERCE_EVENTS_URL` con `INTEGRATION_EVENTS_SECRET`. 2xx → `published_at`; otro resultado → reintento exponencial (30 s … 1 h); a los **10 intentos** o si el evento es inválido queda **estacionado** (`attempts = 10`, `last_error`). Reenviar a mano: `UPDATE outbox_events SET attempts = 0, next_attempt_at = now() WHERE id = …`.
- Se dispara tras cada escritura HTTP exitosa (interceptor + `waitUntil`; desactivable con `OUTBOX_RELAY_AFTER_REQUEST=false`) y por **Vercel Cron** cada 5 min (`vercel.json` → `GET /api/v1/internal/outbox/relay` con `Authorization: Bearer $CRON_SECRET`; en el plan Hobby el Cron solo corre una vez al día). Sin `ECOMMERCE_EVENTS_URL`, los eventos esperan en el outbox.

## Auth

Módulo `iam` implementado (decisiones en `../docs/adr/0002-iam-jwt-es256-jose-guard-propio.md`):

- **Guard global**: todo endpoint exige `Authorization: Bearer <JWT>` salvo `@Public()`. Permisos con `@RequirePermissions('erp:…')`, actor con `@CurrentStaff()` (`src/shared/infrastructure/auth/staff-auth.ts`).
- Endpoints: `POST /auth/login` (contraseña + `totpCode` si tiene 2FA), `POST /auth/refresh` y `POST /auth/logout` (cookie `erp_refresh` + cabecera `X-CSRF-Token` igual a la cookie `erp_csrf`), `GET /auth/me`, `POST /auth/password`, `POST /auth/totp/enrollment` y `/confirm`, `POST /users` y `PUT /users/:id/roles` (`erp:users.manage`), `GET /.well-known/jwks.json` (público).
- JWT **ES256** (15 min) con `aud` `erp` y `ecommerce`; claims en `packages/contracts` (`staffAccessTokenClaimsSchema`). Claves en `signing_keys`, privada cifrada con `IAM_ENCRYPTION_KEY` (obligatoria, 32 bytes en base64).
- Usuario nuevo = contraseña temporal + `pending` (`password_change`, y `totp_enrollment` si es `admin`): hasta resolverlos solo responden `/auth/me`, `/auth/password` y `/auth/totp/*`.
- Primer admin: `pnpm build` y luego `pnpm iam:bootstrap-admin --email <correo> --name "<nombre>"` (solo si no hay usuarios).
- Bloqueo: 5 fallos → 15 min; intentos en `user_login_attempts`. Pendiente: rate limiting por IP, rotación de claves, suspender usuarios.
- Roles iniciales: `admin`, `manager`, `warehouse`, `sales`, `billing`, `purchasing`, `payables`, `treasury`, `accountant`. Permisos verificados con guards por endpoint. **Separación de funciones**: nadie aprueba lo que creó (OC, pagos, asientos manuales, cuentas bancarias).
- Auditoría: registrar quién y cuándo en operaciones sensibles (precios, ajustes de stock, comprobantes).

## Comandos

Base de datos (desde esta carpeta):
- `pnpm db:validate` · `pnpm db:format` · `pnpm db:generate` (cliente en `src/generated/prisma`)
- `pnpm db:migrate` (crea migración; requiere Docker) · `pnpm db:deploy` · `pnpm db:seed`
- `pnpm db:verify` — aplica migraciones y semillas en PostgreSQL WASM (PGlite) y prueba las reglas de integridad, **sin Docker**
- Campos nuevos en camelCase → `node ../scripts/prisma-snake-case.mjs prisma/schema`; reglas CHECK/trigger en una **nueva** migración SQL
- Asientos: crear en `draft` → insertar líneas → `status = 'posted'` (el trigger valida partida doble y periodo abierto)

Aplicación (desde esta carpeta, o `pnpm --filter ./<app> <script>` desde la raíz):
- `pnpm start:dev` (puerto 3002, Swagger en `/api/docs`, JSON en `/api/docs-json`) · `pnpm build` (`nest build` → `dist/`) · `pnpm start`
- `pnpm typecheck` · `pnpm lint` (`eslint src test prisma`)
- `pnpm test` — unitarias (`src/**/*.spec.ts`), sin Docker
- `pnpm test:e2e` — `test/**/*.e2e-spec.ts` con **Testcontainers** (`postgres:17-alpine`, aplica migraciones y semillas); requiere Docker
- `pnpm test:cov` — unitarias + e2e con umbrales de cobertura (`jest.cov.config.cjs`)
- Jest se lanza con `--experimental-vm-modules` porque NestJS 12 es solo ESM (ver `../docs/adr/0001-typescript-6-jest-swc-nestjs-esm.md`).
- Configuración: variables validadas con Zod en `src/config/app-config.ts` (copiar `.env.example` a `.env`).
