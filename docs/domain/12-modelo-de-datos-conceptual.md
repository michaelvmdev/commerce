# 12 — Modelo de datos conceptual

> **Implementado (2026-12-02)** en `back-ecommerce/prisma/schema` y `back-erp/prisma/schema` (guía: `docs/database.md`). Si un nombre de tabla de este documento difiere del esquema, **manda el esquema**: por ejemplo, el resumen de valoraciones quedó como columnas de `products`; las aprobaciones, en el módulo `approvals`; y el stock se divide en `stock_balances`, `warehouse_stocks` y `stock_summaries`.

Puente entre la teoría (docs 01–11) y el esquema Prisma. Define **reglas transversales**, **tablas por bounded context** y **fases**. Todavía no es código: los nombres son orientativos.

---

## 1. Reglas transversales de base de datos

| Tema | Regla |
|------|-------|
| **Claves primarias** | **UUID v7** (ordenado por tiempo → buenos índices), generado en la aplicación (el dominio crea sus ids) |
| **Números legibles** | Pedido: secuencia de PostgreSQL (puede tener huecos, no importa). Comprobantes y Libro de Reclamaciones: **contador en tabla con bloqueo de fila** (correlativo **sin huecos**) |
| **Dinero** | `bigint` en **céntimos** + `currency char(3)` (`PEN`). Nunca `float`. `CHECK (amount >= 0)` donde aplique |
| **Fechas** | `timestamptz` en UTC. Fechas de negocio sin hora (`date`) para cumpleaños, feriados |
| **Auditoría** | `created_at`, `updated_at` en todas; `created_by`/`updated_by` en el ERP |
| **Concurrencia** | Columna `version int` en raíces de agregado (`orders`, `stock_balances`, `promotions`, `carts`, cuentas de valor) |
| **Borrado** | Sin `deleted_at` genérico. Catálogo → estado `archived`. Datos personales → **anonimizar**. Hechos contables/legales → **nunca** se borran |
| **Ledgers** | Tablas de movimientos **solo inserción** (stock, puntos, gift cards, saldo a favor). El saldo es una suma (cacheada y verificable) |
| **Snapshots** | Pedidos, líneas, direcciones y comprobantes copian los datos en el momento del hecho |
| **Enums** | Enums de Prisma/PostgreSQL para estados estables. **Tablas de catálogo** para listas que el negocio edita (motivos de devolución, temas de NPS) |
| **JSONB** | Para parámetros flexibles (condiciones/acciones de promociones, atributos, personalización), **validados con Zod** en la aplicación; índice GIN si se consulta |
| **Restricciones** | Integridad en la BD además del dominio: FK, `UNIQUE`, `CHECK (quantity > 0)`, índices únicos parciales (`WHERE status = 'active'`) |
| **Nombres** | Tablas `snake_case` en plural; modelos Prisma en `PascalCase` singular con `@@map`/`@map` |
| **Búsqueda** | Columna `tsvector` (español + `unaccent`) e índice `pg_trgm` en productos |
| **Idempotencia** | `idempotency_keys` (API), `processed_events` (consumidores), `UNIQUE` en ids externos (webhooks, cargos) |
| **Integración** | `outbox_events` en **cada** BD, en la misma transacción que el cambio de negocio |

### 1.1 Tablas de infraestructura (en ambas BD)
```
outbox_events     (id, aggregate_type, aggregate_id, event_type, event_version, payload jsonb,
                   occurred_at, published_at, attempts, last_error)
processed_events  (event_id UNIQUE, consumer, processed_at)
idempotency_keys  (key, scope, request_hash, response jsonb, status, expires_at)
audit_log         (actor, action, entity, entity_id, before jsonb, after jsonb, at)   -- sobre todo ERP
```

### 1.2 Datos de referencia (seed en ambas BD o desde `packages/peru`)
`ubigeos`, `identity_document_types`, `holidays`, `tax_rates` (con vigencia), catálogos SUNAT necesarios (solo ERP).

---

## 2. ecommerce_db — por módulo

| Módulo | Tablas principales | Doc |
|--------|-------------------|-----|
| `identity` | `customer_credentials`, `refresh_tokens` (hash, familia, rotado_de, revocado), `email_verifications`, `password_resets`, `login_attempts` | CLAUDE.md |
| `customers` | `customers`, `customer_addresses`, `customer_companies`, `consents` (referencian `legal_document_versions`), `data_subject_requests`, `customer_metrics`, `segments`, `segment_rules`, `segment_memberships`, `customer_notes` | 08 |
| `catalog` | `products`, `product_options`, `product_option_values`, `variants`, `variant_option_values`, `categories`, `product_categories`, `collections`, `collection_rules`, `collection_products`, `brands`, `attribute_definitions`, `media`, `slug_redirects`, **proyecciones** `variant_prices`, `variant_availability` | 01 |
| `cart` | `carts`, `cart_lines`, `cart_coupons`, `wishlists`, `wishlist_items` | 02 |
| `promotions` | `campaigns`, `promotions`, `promotion_conditions`, `promotion_actions`, `promotion_targets`, `promotion_eligibility`, `promotion_combinations`, (T&C → `legal_document_versions`), `promotion_gifts`, `promotion_usage`, `coupons`, `coupon_batches`, `coupon_codes`, `redemptions` | 03 |
| `shipping` (cotización) | `shipping_zones`, `shipping_zone_ubigeos`, `shipping_methods`, `shipping_rates`, `pickup_points` | 05 |
| `orders` | `orders`, `order_lines`, `order_line_adjustments`, `order_adjustments`, `order_addresses`, `order_invoice_data`, `order_shipping_lines`, `order_events`, `order_shipments` (proyección), `order_documents` (proyección de comprobantes) | 05 |
| `payments` | `payments`, `payment_attempts`, `refunds`, `payment_webhook_events`, `disputes`, `payment_reconciliations` (conciliación operativa diaria con Culqi; las liquidaciones de Culqi se concilian en el ERP, doc 15) | 04 |
| `returns` | `return_requests`, `return_request_items`, `return_media` | 06 |
| `complaints` | `complaints`, `complaint_counters` | 06 |
| `reviews` | `reviews`, `review_aspect_ratings`, `review_media`, `review_votes`, `review_reports`, `review_responses`, `product_rating_summary`, `rating_settings`, `product_questions`, `product_answers` | 07 |
| `feedback` | `surveys`, `survey_questions`, `survey_invitations`, `survey_responses`, `survey_follow_ups`, `survey_themes` | 07 |
| `loyalty` | `value_accounts`, `value_transactions` (puntos, gift cards, saldo a favor), `loyalty_programs`, `loyalty_tiers`, `loyalty_rules`, `gift_cards`, `referral_codes`, `referrals` | 08 |
| `notifications` | `notification_templates`, `notification_template_versions`, `notification_log`, `notification_preferences`, `suppression_list`, `marketing_flows`, `marketing_flow_steps`, `marketing_flow_enrollments`, `marketing_campaigns`, `campaign_sends`, `back_in_stock_subscriptions`, `price_drop_subscriptions`, `inbox_notifications` | 09 |
| `content` | `pages` (bloques JSONB, SEO, estado, programación), `banners`, `menus`, `legal_documents`, `legal_document_versions` (inmutables, fuente única de T&C, privacidad, devoluciones y T&C de promociones), `store_settings` | 17 |
| `files` | `files` (metadatos, hash, clasificación pública/privada/fiscal, entidad dueña, retención; contenido en Vercel Blob) | 17 |
| Publicación de catálogo | `product_publications` (estado `draft/published/hidden`, checklist de condiciones mínimas) | 17 §3.5 |

### 2.1 Núcleo de venta (relaciones)

```mermaid
erDiagram
    CUSTOMER ||--o{ CUSTOMER_ADDRESS : tiene
    CUSTOMER ||--o{ CART : tiene
    CART ||--o{ CART_LINE : contiene
    CART ||--o{ CART_COUPON : usa
    CUSTOMER ||--o{ ORDER : realiza
    ORDER ||--|{ ORDER_LINE : contiene
    ORDER_LINE ||--o{ ORDER_LINE_ADJUSTMENT : "recibe descuentos"
    ORDER ||--o{ ORDER_ADJUSTMENT : "descuentos de pedido/envío"
    ORDER ||--|{ ORDER_ADDRESS : "snapshot"
    ORDER ||--o| ORDER_INVOICE_DATA : "boleta/factura"
    ORDER ||--o{ PAYMENT : "pagado con"
    PAYMENT ||--o{ PAYMENT_ATTEMPT : intentos
    PAYMENT ||--o{ REFUND : reembolsos
    ORDER ||--o{ ORDER_EVENT : historial
    ORDER ||--o{ RETURN_REQUEST : devoluciones
    RETURN_REQUEST ||--|{ RETURN_REQUEST_ITEM : unidades
    RETURN_REQUEST_ITEM }o--|| ORDER_LINE : "devuelve"
    PROMOTION ||--o{ PROMOTION_CONDITION : condiciones
    PROMOTION ||--o{ PROMOTION_ACTION : acciones
    PROMOTION ||--o{ COUPON : "activada por"
    COUPON ||--o{ COUPON_CODE : codigos
    PROMOTION ||--o{ REDEMPTION : canjes
    REDEMPTION }o--|| ORDER : "en"
    REDEMPTION }o--o| COUPON_CODE : "con"
    ORDER_LINE_ADJUSTMENT }o--o| PROMOTION : "origen"
    ORDER_LINE }o--o| REVIEW : "compra verificada"
    VARIANT ||--o{ ORDER_LINE : "referencia"
    PRODUCT ||--|{ VARIANT : variantes
    PRODUCT ||--o{ REVIEW : reseñas
```

---

## 3. erp_db — por módulo

| Módulo | Tablas principales |
|--------|-------------------|
| `iam` | **Proveedor de identidad único del personal** (ERP y e-commerce): `users`, `roles`, `permissions` (con prefijo `erp:` / `ecommerce:`), `role_permissions`, `user_roles`, `refresh_tokens`, `totp_secrets` (cifrado), `login_attempts`, `signing_keys` (claves asimétricas con rotación; se publican como JWKS) |
| `settings` | `company`, `invoice_series` (por canal y establecimiento), `tax_parameters` y `business_policies` (clave, valor, `validFrom`, `validTo`) |
| `approvals` | `approval_policies`, `approval_requests`, `approval_decisions` (común para OC, pagos, cuentas bancarias, descuentos, crédito, asientos manuales, ajustes de inventario y promociones) |
| `files` | Igual que en el e-commerce (comprobantes XML/PDF/CDR, actas, informes, extractos) |
| `imports` | `import_jobs`, `import_job_rows` (simulación y ejecución por fila) |
| `products` | `products`, `variants` (SKU, código de barras, peso/dimensiones, `tax_category`, `is_sellable`), `units_of_measure`, `price_lists`, `price_list_entries`, `price_history`, `product_costs` (historial de costo) |
| `inventory` | Detalle en **doc 13 §17**: `establishments`, `warehouses`, `locations`, `lots`, `serial_numbers`, `stock_balances`, `stock_valuation`, `inventory_documents`, `stock_movements` (ledger), `stock_reservations`, `transfer_orders`, `stock_counts`, `stock_policies`, `sourcing_rules`, `kit_components` |
| `purchasing` | Detalle en **doc 14 §16**: `suppliers`, `supplier_bank_accounts`, `supplier_products`, `purchase_orders` (+ líneas y revisiones; aprobaciones vía módulo `approvals`), `service_acceptances`, `goods_receipts`, `supplier_returns` |
| `payables` | Doc 14 §16: `supplier_invoices` (+ líneas, archivos, matches), `payables`/`payable_installments`, `supplier_advances`, `detraction_types`, `detractions`, `perceptions`, `withholdings` |
| `treasury` | Doc 14 §16 y doc 15 §15: `company_bank_accounts`, `payment_batches`, `supplier_payments`, `payment_allocations`, `bank_statements`, `bank_reconciliations`, `exchange_rates`, `fx_differences`, `psp_settlements`, `psp_settlement_items`, `daily_sales_closings` |
| Contabilidad/SUNAT | `expense_categories`, `cost_centers`, `account_mappings` (PCGE), `tax_periods`, `sire_purchase_proposals` |
| `accounting` | Doc 16 §14: `fiscal_years`, `accounting_periods`, `chart_of_accounts`, `journals`, `journal_entries`, `journal_entry_lines`, `posting_rules`, `account_determinations`, `fixed_assets`, `depreciation_schedules`, `fx_revaluations`, `tax_calendar`, `tax_settlements`, `financial_statement_lines`, `closing_checklists` |
| `sales` | Doc 15 §15: `customers` (facturación/B2B), `customer_credit_profiles`, `quotes`, `sales_orders`, `sales_order_lines` (`unit_cost_at_sale`, ajustes prorrateados), `sales_order_approvals`; más `fulfillments`, `pick_lists` |
| `receivables` | Doc 15 §15: `receivables` (deudor: cliente / Culqi / marketplace), `receivable_installments`, `customer_receipts`, `receipt_applications`, `unidentified_receipts`, `customer_advances`, `withholdings_received`, `collection_actions`, `payment_agreements`, `write_offs` |
| `shipping` (física) | `carriers`, `shipments` (`carrier_cost`, tracking, guía), `shipment_items`, `shipment_events` |
| `billing` | `invoice_series`, `invoice_counters`, `invoices` (boleta/factura/nota de crédito/débito, referencia al original), `invoice_lines` (valor unitario, precio, base, IGV, tipo de afectación, gratuito, valor referencial), `invoice_status_events` (respuestas SUNAT/OSE) |
| `returns` | `return_receipts`, `return_receipt_items` (inspección, condición, destino de stock) |
| `complaints` | `complaint_cases`, `complaint_actions` |
| `reports` | Vistas materializadas cuando el volumen lo pida: `mv_sales_daily`, `mv_inventory_valuation`, `mv_low_stock`, `mv_igv_period` (hoy, consultas en línea acotadas; doc 11 §7) |

---

## 4. Eventos de integración (contratos en `packages/contracts`)

| Evento | Emisor → receptor | Datos clave |
|--------|-------------------|-------------|
| `ProductCreated`, `ProductUpdated`, `PriceChanged` | ERP → e-commerce | SKU, precio con IGV, `compareAtPrice`, categoría tributaria, vendible/archivado, `version` (el e-commerce crea la ficha en `draft`) |
| `SettingsChanged` | ERP → e-commerce | Parámetros que la tienda necesita. ✅ Implementado: foto completa por clave (versiones vigentes y futuras) de `igv_rate`, `return_window_days` y `pending_payment_expiry_minutes`; la tienda la guarda en `synced_parameters` si es más nueva |
| `CompanyProfileChanged` | ERP → e-commerce | ✅ Implementado: RUC, razón social, nombre comercial, domicilio fiscal y contacto con `version`; la tienda fija con ellos su identidad legal (`store_settings.legal_identity`) |
| `CustomerAnonymized` | e-commerce → ERP | Solicitud, cliente y pedidos **pagados** del titular; el ERP conserva lo fiscal y anonimiza lo demás. ✅ Implementado (`CustomerAnonymized@1`; si falta un pedido, 409 y la tienda reintenta) |
| `StockUpdated` | ERP → e-commerce | SKU, disponible, `version`. ✅ Implementado: lotes de hasta 200 variantes con disponible online, estado (`in_stock`/`low_stock`/`out_of_stock`) y `version` del resumen; el e-commerce lo proyecta en `variant_availability` |
| ~~`OrderPlaced`~~ | — | **No se usa**: la reserva de stock es síncrona antes de cobrar (doc 17 §3.4) y el ERP solo necesita el pedido una vez pagado, así que `OrderPaid@1` lleva el pedido completo |
| `OrderPaid` / `OrderCancelled` | e-commerce → ERP | ✅ Implementados. `OrderPaid@1` lleva el pedido completo: cliente, datos del comprobante (boleta/factura, documento, razón social, dirección fiscal), dirección de entrega con Ubigeo, método de envío con fechas estimadas, totales, cobro (id del cargo, método, marca, últimos 4, cuotas, comisión) y líneas con precio efectivo, descuentos **prorrateados**, IGV y regalos. `OrderCancelled@1` lleva el motivo, quién canceló y si estaba pagado. En el ERP, `sales` crea, abastece o anula el pedido de venta, `inventory` confirma o libera la reserva, `billing` emite el comprobante y `receivables` crea la cuenta por cobrar a Culqi del cargo |
| `ShipmentDispatched` / `ShipmentDelivered` | ERP → e-commerce | Envío, courier, tracking, ítems |
| `InvoiceIssued` | ERP → e-commerce | Pedido, tipo, serie-correlativo, URL de PDF/XML |
| `ReturnRequested` | e-commerce → ERP | ✅ Implementado: devolución **ya aprobada** con número, pedido, motivo (paga envío, reponible, defecto), comentario, cliente, ítems (línea, SKU, unidades, monto) y envío a devolver. El ERP abre la recepción `DEV-<n>` |
| `ReturnInspected` | ERP → e-commerce | ✅ Implementado: recepción, fechas de llegada e inspección y, por ítem, condición, aceptado y nota. **Sin monto**: la tienda calcula lo aprobado con sus precios (por eso no hay `RefundApproved`) |
| `RefundCompleted` | e-commerce → ERP | ✅ Implementado: cada reembolso que Culqi confirma (id, pedido, monto). Si viene de una devolución trae `returnId`, lo reembolsado por línea e IGV (y el envío) y el ERP emite la nota de crédito parcial (motivo 07); sin devolución (`returnId` null, sin ítems) el ERP emite la nota por el monto (motivo 04), salvo que el reembolso cancele el pedido (`cancelsOrder`: la emite `OrderCancelled`); siempre baja la cuenta por cobrar a Culqi (`receivables`) |
| `ChargeDisputed` / `DisputeResolved` | e-commerce → ERP | ✅ Implementado: contracargo registrado en el backoffice de la tienda (id, pedido, pago, cargo, monto, motivo, id en Culqi) y su resultado (`won`/`lost`). El ERP lo acredita en la cuenta por cobrar a Culqi y, si se gana, lo revierte; la fila de contracargo de la liquidación solo lo descuenta |
| `ComplaintFiled` | e-commerce → ERP | ✅ Implementado: reclamo completo con correlativo, consumidor, bien, detalle, pedido del consumidor, medio de respuesta y fecha límite. El ERP abre la gestión interna (`complaint_cases`) |
| `ComplaintUpdated` | e-commerce → ERP | ✅ Implementado: foto del estado de la hoja en la tienda (`in_review`, `answered`, `closed`) con respuesta, fechas y `version`; el ERP la proyecta y descarta las atrasadas |
| `ApprovalRequested` / `ApprovalWithdrawn` | e-commerce → ERP | Solicitud de aprobación de un documento de la tienda (hoy, promociones): id de la solicitud, documento y versión, solicitante, resumen para quien aprueba, monto y % de descuento (doc 17 §3.7) |
| `ApprovalDecided` | ERP → e-commerce | Resultado (`approved`/`rejected`/`cancelled`), si fue automática, quién decidió y su comentario |
| `StaffAlertsReported` | e-commerce → ERP | ✅ Implementado (ADR 0005): foto diaria de los avisos al personal de la tienda (código, gravedad, permiso, título, cantidad, fecha más antigua y hasta 5 ejemplos) con `reportedAt` y `version`; el ERP guarda la más nueva y la suma al resumen por correo de cada persona según sus permisos |
| `ApprovalPoliciesChanged` | ERP → e-commerce | Foto completa de las políticas de un tipo de documento del e-commerce (condiciones, prioridad, vigencia) con `version` |

Cada evento lleva `eventId`, `eventType`, `eventVersion`, `occurredAt`, `correlationId`.

**Única llamada síncrona entre sistemas** (doc 17 §3.4): `POST /reservations` del e-commerce al ERP **antes de cobrar** (timeout corto, idempotente por pedido). Si el ERP no responde, no se cobra. Su contrato también vive en `packages/contracts`. Las llamadas del backoffice a cada back no cuentan: son del personal, no entre sistemas.

---

## 5. Fases (qué tablas en cada etapa del roadmap)

| Fase | Alcance | Tablas |
|------|---------|--------|
| **0** | Monorepo, infra, CI, configuración, archivos | Infraestructura (`outbox_events`, `processed_events`, `idempotency_keys`, `audit_log`), datos de referencia; ERP: `settings`, `files`; e-commerce: `files` |
| **1** | Identidad + backoffice base + catálogo | e-commerce: `identity`, `customers` (sin segmentos), `catalog` + publicación, `content`; ERP: `iam` (con JWKS), `products`, `imports` (productos) |
| **2** | Carrito + checkout + pago | e-commerce: `cart`, `promotions` (núcleo), `shipping` (cotización), `orders`, `payments`, `complaints`, `notifications` (transaccionales); ERP: `approvals` |
| **3** | Inventario + venta + facturación → **🚀 lanzamiento** | ERP: `inventory` (saldo inicial vía `imports`), reserva síncrona, `sales` (e-commerce), `shipping` (físico + courier), `billing`, `returns`, `receivables` y `treasury` básicos (cuenta por cobrar a Culqi, conciliación), cierre diario; e-commerce: `returns` |
| **4** | Operación interna | ERP: `purchasing`, `payables`, `treasury` completo, `accounting` fase A, `reports`; purga de datos |
| **5** | Crecimiento | e-commerce: `reviews`, `feedback`, `loyalty`, segmentos, flujos de marketing, feeds de productos; ERP: B2B (cotizaciones, crédito, cobranza) |
| **6** | Expansión | `accounting` fase B, marketplaces, POS, importaciones, helpdesk |

⚠️ **Mínimo legal para salir a vender**: Libro de Reclamaciones, consentimientos, T&C versionados y **facturación electrónica** → no se puede lanzar al público antes de completar la **fase 3**.

---

## 6. Decisiones de negocio que afectan el esquema (decididas 2026-11-29)

| # | Tema | Decisión |
|---|------|----------|
| 1 | Combinación de promociones | Evaluación **por prioridad**; si dos promociones de producto compiten por la misma unidad, **gana la de mayor beneficio**; máximo **1 cupón de clase pedido** + automáticas compatibles |
| 2 | 2x1/NxM: unidad gratis | **La más barata de cada grupo** (orden por precio descendente, grupos de buy+get); **mezcla permitida** dentro del filtro; repetible salvo `maxApplicationsPerOrder` |
| 3 | Registro del 2x1 | **Descuento repartido** proporcionalmente entre las unidades del grupo (pendiente de validación del contador; el modelo admite también la opción "gratuito") |
| 4 | Reserva de stock | **Al iniciar el pago**, con expiración de 15 min, mediante **llamada síncrona al ERP antes de cobrar** (doc 17 §3.4) |
| 5 | Política de devoluciones | **30 días desde la entrega**. Retorno pagado por la **tienda** si es defectuoso, equivocado, dañado o llegó tarde; por el **cliente** si es talla o cambio de opinión. Exclusiones de doc 06 §3.3. (Texto final a validar con abogado) |
| 6 | Promociones al devolver | **No se recalculan**: se reembolsa el precio efectivo prorrateado |
| 7 | Reseñas | **Solo compradores verificados** (línea de pedido entregada), una por cliente y producto |
| 8 | Puntos, gift cards, referidos | **Fase 5** (antes fase 4; movida en la revisión del doc 17); las tablas `value_accounts` / `value_transactions` se diseñan desde el inicio |
| 9 | Contraentrega | **No en el MVP**; `cash_on_delivery` queda como valor posible del método de pago |
| 10 | Cambio con envío anticipado | Solo para **clientes con historial** (≥ 1 pedido completado sin devoluciones rechazadas); el resto, al recibir la devolución |

Otras reglas ya fijadas en los documentos: fusión de carritos **sumando cantidades con tope** (doc 02), redondeo por **resto mayor** (doc 03), puntos `pending` hasta vencer el plazo de devolución (doc 08), máximo 1 encuesta NPS cada 90 días (doc 07).
