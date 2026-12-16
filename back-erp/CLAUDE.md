# back-erp — API del ERP de gestión

API REST en **NestJS + TypeScript** que da servicio a `front-erp` (a través de su BFF). ERP **pequeño** para gestionar la operación del e-commerce en Perú. Arquitectura **hexagonal + DDD**. Stack, reglas comunes, despliegue en Vercel y requisitos de Perú en `../CLAUDE.md` (se carga automáticamente).

**Estado:** capa de base de datos (`prisma/`: 143 tablas, migraciones con CHECK y triggers — partida doble, ledger inmutable, comprobantes inmutables, separación de funciones —, semillas, verificación) y **aplicación NestJS base** (fase 0): módulos `health` (`GET /api/v1/health`, público), `settings` (`GET /api/v1/settings/effective`, `GET /api/v1/settings/:kind/:key`, parámetros con vigencia) y `files` (casos de uso cableados, sin endpoints aún). **Fase 1 completa:** `iam` (ver «Auth»), `products` (ver «Productos y precios»), `integration` (relay del outbox, ver «Integración con el e-commerce») e `imports` de productos (ver «Importaciones»). **Fase 2:** `approvals`, motor común de aprobaciones (ver «Aprobaciones»), y recepción de eventos del e-commerce. **Fase 3 en curso:** `inventory` (ver «Inventario»): almacenes, ledger valorizado, ajustes aprobados, `StockUpdated` y la reserva síncrona que pide el e-commerce antes de cobrar. Guía de BD en `../docs/database.md`.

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

## Aprobaciones (módulo `approvals`)

- Doc 17 §3.7. Agregados `ApprovalPolicy` (tipo de documento —p. ej. `purchase_order`, `ecommerce_promotion`—, condiciones, niveles con roles, `requires2fa`, prioridad, activa, vigencia `validFrom`/`validTo` en fechas de Lima) y `ApprovalRequest` (sistema `erp`/`ecommerce`, documento y versión, título y resumen etiqueta/valor para quien decide, monto, moneda, % de descuento, política y niveles **copiados al abrir**, estado `pending`/`approved`/`rejected`/`cancelled`, decisiones). Las reglas de selección y de condiciones viven en `@commerce/contracts` (`approvalConditionsMatch`, `selectApprovalPolicy`) para que el e-commerce use las mismas.
- **Política**: condiciones `minAmountCents`/`maxAmountCents`/`minDiscountPercent` (inclusivas; monto nulo cumple un mínimo y no un máximo; descuento nulo cuenta como alto). Gana la activa y vigente de **mayor prioridad** (empate: nombre). **Sin política, la solicitud nace aprobada** (`automatic`).
- **Decidir**: un decisor por nivel con alguno de los roles del nivel (roles **de la BD**, usuario activo; el JWT no trae roles); nadie decide lo que pidió (además el trigger `fn_approval_not_self`) ni dos niveles de la misma solicitud; `requires2fa` exige `amr` con `otp`; rechazar exige comentario y cierra. Una pendiente por documento (índice único parcial). Decisiones inmutables y solo sobre una pendiente en su nivel actual (triggers: se insertan **antes** de actualizar la cabecera). Concurrencia con `version` (409 `approvals.version_mismatch`).
- **Al cerrarse**: evento interno `ApprovalRequestClosed` (EventBus) para que el módulo dueño del documento reaccione; si el sistema es `ecommerce`, además `ApprovalDecided@1` al outbox. Crear o editar una política de un tipo `ecommerce_*` publica `ApprovalPoliciesChanged@1` con la foto de las activas (`version` = epoch ms).
- Los módulos del ERP piden aprobación con `RequestApprovalCommand` (409 `approvals.already_pending`) y quien la pidió la retira con `POST …/cancel`; las del e-commerce llegan por eventos (`EcommerceApprovalEvents`): `ApprovalRequested` crea la solicitud con **el id del e-commerce** (repetida = `duplicate`; una pendiente anterior del mismo documento se cancela «Reemplazada por una nueva solicitud»; solicitante desconocido o inactivo → 422 `approvals.unknown_requester`) y `ApprovalWithdrawn` la cancela (si aún no llegó la solicitud → 409, el e-commerce reintenta; ya cerrada → `stale`). Una solicitud del e-commerce no se retira desde el ERP (409 `approvals.cancel_from_origin`).
- **Endpoints** `/api/v1/approvals`: `GET requests` (`erp:approvals.decide`; `scope=all|to_decide` —bandeja: pendientes en un nivel con alguno de mis roles y sin decisión mía, las más antiguas primero—, `status`, `system`, `documentType`, paginado), `GET mine` (lo que pedí), `GET requests/:id` (quien decide o quien pidió; si no, 404; trae `canDecide`, niveles y decisiones), `POST requests/:id/approve` (`{version, comment?}`), `POST requests/:id/reject` (`{version, comment}`), `POST requests/:id/cancel` (`{version, reason?}`). Políticas con `erp:settings.manage` (solo `admin`): `GET policies?documentType=`, `POST policies`, `PUT policies/:id` (`version`).
- Semilla (`02_iam_approvals.sql`): `erp:approvals.decide` para `manager` y `admin`; políticas de OC (< S/ 5 000 `manager`, ≥ S/ 5 000 `admin`), promociones del e-commerce con descuento ≥ 30 % (`manager`/`admin`) y otras.
- Pendiente: que `purchasing`, `treasury`, `accounting`, etc. pidan aprobación (llegan con sus módulos), aviso al decisor (`notifications` internas), delegación por ausencia y vencimiento de solicitudes.

## Inventario (módulo `inventory`)

- Doc 13 (decisiones §18) y doc 17 §3.4. Agregado `InventoryDocument` (número `INV-000001` por secuencia, tipo, almacén, líneas con ubicación —por defecto `GENERAL`—, dirección `in`/`out`/`none`, estados de stock, costo unitario sin IGV en céntimos). Estados `pending_approval` → `posted` | `cancelled`; triggers: contabilizado ⇔ `posted_at`, anulado ⇔ `cancelled_at`, cerrado no se edita, nada se borra.
- **Tipos**: `initial_balance` (costo obligatorio; 409 `inventory.initial_balance_exists` si el SKU ya tiene movimientos en ese almacén), `status_change` (mueve entre `available`/`quarantine`/`damaged`/`expired`, sin aprobación) y los ajustes `count_adjustment` (entrada o salida), `shrinkage`, `damage`, `theft`, `internal_consumption` (motivo ≥ 3 caracteres, también en los cambios de estado). Los ajustes piden aprobación (`RequestApprovalCommand`, tipo `inventory_adjustment`, monto = valor estimado al costo promedio) y quedan `pending_approval`; `InventoryApprovalReactor` (escucha `ApprovalRequestClosed`, ignora las automáticas) los contabiliza al aprobarse —si ya no hay stock, los anula con el motivo— y los anula si se rechazan o retiran. Sin política aplicable se contabilizan al instante. Retirar = `POST /approvals/requests/:id/cancel`.
- **Ledger** (`PrismaStockLedger`): en una transacción bloquea valorización y saldos (orden de SKU), arma el plan del dominio (`planPosting`: entradas al costo de la línea o al promedio, salidas al promedio, sin stock → 422 `inventory.insufficient_stock` con detalle), escribe `stock_movements` (inmutables, con saldo y promedio después y tipo de operación SUNAT), `stock_balances`, `stock_valuations` (promedio ponderado a nivel empresa), `warehouse_stocks` y `stock_summaries`, y publica `StockUpdated@1` (lotes de 200).
- **Disponible online** = Σ almacenes activos con `sellsOnline` de (físico − bloqueado − reservado − colchón `onlineBufferUnits`) menos reservas de red; `low_stock` ≤ 5 u. Cambiar `sellsOnline`, `isActive` o el colchón de un almacén recalcula y publica.
- **Reserva síncrona** `POST /api/v1/stock-reservations` (`@Public`, fuera de Swagger, firma HMAC como los eventos): todo o nada por pedido, idempotente por línea (repetir renueva los 15 min; otra cantidad o SKU → 409 `inventory.reservation_mismatch`), `insufficient_stock` con lo disponible. Las reservas de red suman `network_reserved` del resumen. `OrderPaid` las confirma (vencidas: se vuelven a tomar si hay stock; si no, quedan con `release_reason = paid_without_stock` y un aviso en el log, para que `sales` lo resuelva) y `OrderCancelled` las libera (consumidor `InventoryOrderEvents`, repetidos = `duplicate`). **Vercel Cron** cada 5 min: `GET /api/v1/internal/stock-reservations/expire` (`Bearer $CRON_SECRET`).
- **Endpoints** `/api/v1/inventory`: `GET warehouses`, `POST warehouses` (crea `GENERAL` y `CUARENTENA`), `PUT warehouses/:id`, `POST warehouses/:id/locations` (`erp:settings.manage`); `GET stock` (`q`, `warehouseId`, `inStock`, paginado), `GET stock/:variantId` (valorización, online, por almacén, saldos y reservas), `GET movements` (kardex: `variantId`, `warehouseId`, `from`/`to`), `GET documents`, `GET documents/:id`, `GET reservations` (`erp:inventory.read`); `POST documents` (`erp:inventory.move` para cambios de estado; además `erp:inventory.adjust` para saldo inicial y ajustes).
- Pendiente: transferencias, conteos cíclicos, lotes/series y vencimientos, kits, asignación de reservas a almacén y salida por venta (con `sales`/`shipping`), stock inicial por `imports`, reportes de valorización.

## Integración con el e-commerce

- **Publica:** `ProductCreated`, `ProductUpdated`, `PriceChanged`, `StockUpdated`, `SettingsChanged`, `ShipmentDispatched`/`ShipmentDelivered`, `InvoiceIssued`, `ReturnInspected`/`RefundApproved` (Outbox → POST firmado, ADR 0003; esquemas en `packages/contracts`). Lista completa en `../docs/domain/12-modelo-de-datos-conceptual.md` §4.
- **Consume:** `OrderPlaced` (reserva stock), `OrderPaid` (confirma reserva, emite comprobante, crea cuenta por cobrar a Culqi), `OrderCancelled` (libera stock / nota de crédito), `ReturnRequested`, `RefundCompleted` (nota de crédito), `ChargeDisputed`/`DisputeResolved`, `ComplaintFiled`, `CustomerAnonymized` (conserva lo fiscal, anonimiza lo demás).
- Consumidores **idempotentes** (guardar ids de eventos procesados).
- **Recepción** (módulo `integration`): `POST /api/v1/integration/ecommerce-events` (`@Public()`, fuera de Swagger) verifica la firma HMAC sobre el cuerpo crudo (`rawBody: true` en `main.ts` y en los e2e) con `INTEGRATION_EVENTS_SECRET` (+ `INTEGRATION_EVENTS_PREVIOUS_SECRET` al rotar; sin secreto, 503), valida el contrato y reparte a cada `EcommerceEventHandler` (`src/shared/application/ecommerce-events.ts`). Respuestas: 200 `applied`/`duplicate`/`stale`, 401 firma, 409 reintentar, 422 inválido o **sin consumidor** (hoy `ApprovalRequested`/`ApprovalWithdrawn` y `OrderPaid`/`OrderCancelled` de `inventory`; `ComplaintFiled` queda estacionado en el outbox del e-commerce hasta que exista su consumidor). Nuevo consumidor = implementar la interfaz y sumarlo en `IntegrationModule`.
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
