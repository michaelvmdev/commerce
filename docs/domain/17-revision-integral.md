# 17 — Revisión integral y brechas

Revisión de toda la documentación (`CLAUDE.md` de las 5 carpetas y docs 01–16) hecha el 2026-12-02 para verificar que estén **todos los módulos**, que los documentos **no se contradigan** y qué **falta** antes de diseñar la base de datos.

---

## 1. Mapa completo de módulos

### 1.1 back-ecommerce (`ecommerce_db`)
| Módulo | Doc | Estado de la teoría |
|--------|-----|---------------------|
| `identity` | CLAUDE.md | ✅ |
| `customers` (perfil, consentimientos, ARCO, segmentos) | 08 | ✅ |
| `catalog` (presentación, búsqueda, SEO) | 01 | ✅ — ciclo de alta entre sistemas implementado (§3.5) |
| `cart` (+ wishlist, abandono) | 02 | ✅ — carrito implementado (invitado/cliente, fusión, guardar para después, recálculo con IGV); cupones y envío cotizado en el carrito; listas de deseos (varias, precio al guardar, compartibles por enlace); el abandono es un flujo de `marketing` |
| `promotions` | 03 | ✅ — núcleo implementado (motor de producto/pedido/envío, cupones, envío gratis, backoffice); canje reservado al crear el pedido y confirmado al pagar; **aprobación de descuentos altos** con el motor `approvals` del ERP (§3.7); faltan regalos y lotes de códigos |
| `shipping` (cotización) | 05 | ✅ — implementado (zonas por Ubigeo, métodos, tarifas plana/peso/monto, fecha estimada en días hábiles, backoffice); faltan puntos de recojo, peso volumétrico y courier (§3.12) |
| `orders` | 04, 05 | ✅ — checkout implementado (Idempotency-Key, pedido `pending_payment` con snapshots e IGV por línea, boleta/factura, reserva de canjes, cancelación y vencimiento); cobro y devoluciones con `payments`; reserva de stock en el ERP antes de cobrar (§3.4) y `OrderCancelled` al outbox; correos de confirmación y cancelación con `notifications` |
| `payments` (Culqi) | 04 | ✅ — implementado: cargo por token (tarjeta/Yape) con 3DS e Idempotency-Key, webhook verificado consultando el cargo (ADR 0004), cobros duplicados o tardíos devueltos solos, devoluciones parciales/totales; `OrderPaid` al outbox; reembolso de devoluciones con `RefundCompleted`; `RefundCompleted` de todo reembolso confirmado (con o sin devolución) para la cuenta por cobrar del ERP; contracargos registrados desde el backoffice (defensa y resultado) con `ChargeDisputed`/`DisputeResolved`; conciliación operativa diaria Culqi ↔ tienda por Vercel Cron con revisión de tesorería; faltan recibir los contracargos por webhook (confirmar con Culqi) y órdenes de pago asíncronas |
| `returns` (solicitud) | 06 | ✅ — implementado (fase 3): elegibilidad por lo entregado y 30 días, motivos, monto prorrateado, aprobación automática o manual, `ReturnRequested`, resultado de la inspección y reembolso por Culqi; faltan exclusiones, fotos, logística inversa, cambios y saldo a favor (doc 06 §3.5) |
| `complaints` (registro) | 06 | ✅ — implementado: hoja pública sin cuenta, correlativo sin huecos, constancia por correo, plazo de 15 días hábiles con semáforo, respuesta y cierre desde el backoffice del e-commerce, `ComplaintFiled` y `ComplaintUpdated` al outbox, consumidos por el ERP |
| `reviews` | 07 | ✅ |
| `feedback` (NPS/CSAT/CES) | 07 | ✅ |
| `loyalty` (puntos, gift cards, saldo a favor, referidos) | 08 | ✅ |
| `notifications` | 09 | ✅ — correo transaccional implementado (plantillas integradas y versionadas, registro idempotente, reintentos, webhook de Resend, supresión por rebote, backoffice); faltan marketing, preferencias, flujos, WhatsApp y comprobante |
| **`content`** (páginas, banners, menús, textos legales) | — | ✅ Implementado en `back-ecommerce` (§3.3) |

### 1.2 back-erp (`erp_db`)
| Módulo | Doc | Estado de la teoría |
|--------|-----|---------------------|
| `iam` | CLAUDE.md | ⚠️ Solo usuarios del ERP; falta cómo opera el personal sobre el e-commerce (§3.2) |
| `products` (maestro, precios) | 01, 13 | ✅ |
| `inventory` | 13 | ✅ — implementado (fase 3): almacenes y ubicaciones, documentos (saldo inicial, ajustes con aprobación, cambios de estado) por un ledger inmutable con promedio ponderado y campos del kardex, `StockUpdated` al e-commerce y la reserva síncrona (§3.4); asignación a almacén al pagar (§7.1 del doc 13) y salida por venta al despachar; faltan transferencias, conteos, lotes/series y kits |
| `purchasing` | 14 | ✅ |
| `payables` | 14 | ✅ |
| `treasury` | 14, 15 | ✅ — implementado (fase 4): cuentas de la empresa, lotes de pago con control dual y conciliación bancaria con Culqi y detracciones; faltan formatos de cada banco, diferencia de cambio, flujo de caja y archivo de pagos masivos |
| `sales` | 05, 15 | ✅ — implementado (fase 3, solo e-commerce): pedido de venta desde `OrderPaid` con cliente B2C, abastecimiento automático y reintento manual, despacho con salida por venta y costo de venta, anulación con `OrderCancelled` si nada salió, `ShipmentDispatched`/`ShipmentDelivered` a la tienda; faltan B2B, cotizaciones y crédito |
| `receivables` | 15 | ✅ — implementado (fase 3, solo Culqi): cuenta por cobrar por cargo con `OrderPaid`, reembolsos con `RefundCompleted`, liquidaciones registradas a mano y cruzadas fila por fila, depósito y cierre diario de ventas con excepciones (doc 15 §8.3.1 y §10.1); contracargos informados por la tienda (`ChargeDisputed` acredita, `DisputeResolved` ganado revierte); faltan importar el archivo de Culqi y el extracto bancario, la devolución de un contracargo ganado después de descontado, el asiento contable y los cobros B2B |
| `shipping` (físico) | 05 | 🟡 — couriers manuales, despacho y entrega registrados a mano y publicados a la tienda (en `sales`); falta la integración con el courier (§3.12) |
| `returns` (inspección) | 06, 13 | ✅ — implementado (fase 3): recepción `DEV-<n>` con `ReturnRequested`, inspección por ítem con destino, entrada `customer_return` (SUNAT 05) al costo de salida y `ReturnInspected` |
| `billing` (SUNAT) | 10, 15 | ✅ — implementado (fase 3) con un **PSE falso**: boleta/factura al recibir `OrderPaid`, nota de crédito total con `OrderCancelled`, series por canal con correlativo sin huecos, envío con reintentos y `InvoiceIssued` al e-commerce; nota de crédito parcial (07) con `RefundCompleted` de una devolución y por monto (04) en los reembolsos manuales; faltan elegir el PSE real, PDF/XML, resumen diario/comunicación de baja (los gestiona el PSE) y validar con el contador los códigos de regalos y del envío |
| `accounting` | 16 | ✅ — fase A implementada (fase 4): asientos automáticos por reglas configurables desde ventas, inventario, compras, pagos, detracciones, Culqi y banco; extornos, pendientes con aviso, asientos manuales aprobados por otra persona (ajustes, apertura y planilla por CSV), diferencia de cambio de cierre, cierre mensual con lista de verificación y bloqueo, balance de comprobación y libro diario en CSV; faltan ingresos a la entrega, activos fijos, cierre anual y la fase B |
| `complaints` (gestión) | 06 | ✅ — la respuesta se da en el backoffice del e-commerce (dueño de la hoja); el ERP lleva la bandeja con semáforo, el responsable y el historial de acciones (`complaint_cases`, `complaint_actions`) y proyecta el estado con `ComplaintUpdated` |
| `reports` | 11 | ✅ — implementado (fase 4) con consultas en línea: ventas y margen, valorización, inventario sin movimiento, IGV del periodo y mermas del año; faltan métricas de la tienda, rotación, exportación y vistas materializadas cuando el volumen lo pida |
| **`settings`** (empresa, parámetros tributarios con vigencia, políticas) | — | 🟡 Implementado en `back-erp` (§3.6): empresa emisora, parámetros y políticas con vigencia versionados y auditados, `SettingsChanged` y `CompanyProfileChanged` proyectados en la tienda; faltan establecimientos, logo, régimen y flags tributarios |
| **`approvals`** (motor común de aprobaciones) | — | ✅ Implementado en `back-erp` (§3.7): políticas, solicitudes por niveles y decisiones; lo usan las promociones del e-commerce |
| **`files`** (adjuntos) | — | ⚠️ Disperso (§3.8) |
| **`imports`** (carga inicial y masiva) | — | 🟡 Productos y **stock inicial valorizado** implementados en `back-erp`; faltan proveedores, clientes y saldos de apertura (§3.9) |

### 1.3 Fronts
| App | Estado |
|-----|--------|
| `front-ecommerce` | ✅ (páginas actualizadas en esta revisión) |
| `front-erp` | ✅ secciones del ERP actualizadas · ❌ **falta el backoffice del e-commerce** (§3.1) |

### 1.4 Transversales
| Tema | Estado |
|------|--------|
| Eventos de integración (doc 12 §4) | ✅ |
| Infraestructura de BD (outbox, inbox, idempotencia, auditoría) | ✅ |
| Datos de referencia Perú (Ubigeo, feriados, catálogos SUNAT) | ✅ |
| Retención y purga de datos | ✅ Implementado: ARCO y purga diaria por Vercel Cron (§3.10) |
| Roadmap por fases | ⚠️ **Desactualizado** (§3.13) |

---

## 2. Inconsistencias encontradas y **ya corregidas**

| # | Dónde | Problema | Corrección |
|---|-------|----------|------------|
| 1 | `docs/domain/README.md` | El índice listaba el doc 16 antes que el 15 | Reordenado; agregado el doc 17 |
| 2 | `back-ecommerce/CLAUDE.md` | Faltaban 7 módulos (`promotions`, `shipping`, `returns`, `reviews`, `feedback`, `loyalty`, `notifications`) y describía un solo estado de pedido (`Pending → Paid…`) contra los 3 estados decididos | Tabla completa con referencia a cada doc; eventos publicados y consumidos actualizados |
| 3 | `back-erp/CLAUDE.md` | Faltaban los módulos `shipping`, `returns` y `accounting` en la tabla; agregado `StockItem` (ahora `StockBalance`); eventos incompletos; roles sin compras, pagos, tesorería ni contador | Tabla, agregados, eventos y roles actualizados; regla de separación de funciones |
| 4 | `front-erp/CLAUDE.md` | No tenía secciones de cuentas por pagar, tesorería, cobranzas, B2B ni contabilidad | Secciones agregadas |
| 5 | `front-ecommerce/CLAUDE.md` | Faltaban seguimiento de pedido para invitados, solicitud de devolución, wishlist, centro de preferencias, ARCO, reseñas, fidelización, T&C de promociones | Páginas agregadas |

---

## 3. Brechas (lo que falta) y recomendaciones

### 3.1 Backoffice del e-commerce — **brecha mayor**
Nadie definió **dónde** el personal administra lo que vive en el e-commerce: contenido de productos (descripciones, fotos, SEO), categorías y colecciones, **promociones y cupones**, moderación de **reseñas**, seguimiento de **NPS**, clientes, solicitudes de devolución, plantillas y campañas de correo, banners. `front-erp` solo habla con `back-erp`.

**Recomendación:** un **único panel de administración** (`front-erp`, renombrado conceptualmente a "backoffice") con secciones para ambos sistemas. Su BFF llama a `back-erp` o a `back-ecommerce` según la sección. Un solo login para el personal; dos APIs detrás.

### 3.2 Identidad del personal entre los dos backs
Consecuencia de 3.1: `back-ecommerce` debe aceptar llamadas de personal (crear una promoción) y hoy solo conoce el rol `customer`.

**Recomendación:**
- `iam` del ERP es el **único proveedor de identidad del personal** (usuarios, roles, 2FA).
- Los JWT del personal se firman con **clave asimétrica** (ES256/EdDSA). El ERP publica su clave pública (JWKS); `back-ecommerce` **verifica** sin compartir secretos.
- El token lleva `aud` (audiencia) y **permisos** con prefijo por sistema (`ecommerce:promotions.write`, `erp:inventory.adjust`).
- Los clientes siguen con su identidad propia en `back-ecommerce` (separada).
- Nuevos roles para el e-commerce: `marketing` (promociones, cupones, campañas, contenido), `customer_service` (devoluciones, reseñas, reclamos, clientes), `merchandising` (catálogo y contenido de productos).

### 3.3 Contenido de la tienda (CMS)
No hay teoría para: home y banners, menús, páginas estáticas (quiénes somos, FAQ, envíos), landing pages de campañas, y sobre todo **textos legales versionados** (T&C, privacidad, devoluciones) que los consentimientos (doc 08) y los pedidos (doc 05) referencian por versión.

**Recomendación:** módulo `content` en `back-ecommerce`, simple:
- `pages` (slug, bloques en JSONB, SEO, estado `draft/published`, programación).
- `legal_documents` + `legal_document_versions` (inmutables, con fecha de vigencia) — reemplaza a `consent_texts` y `promotion_terms` como fuente única de textos legales.
- `banners` (ubicación, imagen, enlace, vigencia, segmento) y `menus`.
- Blog: fuera del MVP. Un CMS externo (headless) solo si marketing lo necesita más adelante.

### 3.4 Reserva de stock: ¿síncrona o por eventos? — **inconsistencia de diseño**
El doc 13 dice "reservar al iniciar el pago", pero la integración entre sistemas es por **eventos asíncronos** (outbox + POST firmado, ADR 0003). Si la reserva viaja como evento, Culqi puede **cobrar antes** de que el ERP confirme stock → vender sin stock y reembolsar.

**Recomendación:**
- La **reserva** es la única operación **síncrona**: `back-ecommerce` llama a la API del ERP (`POST /reservations`, timeout corto, idempotente) **antes de cobrar**. Ambos están en la misma región (`gru1`), la latencia es baja.
- Si el ERP no responde: **no se cobra** y se muestra un error recuperable ("intenta en un momento").
- Todo lo demás (confirmar, liberar, despachar) sigue por eventos.
- Documentar el contrato de esta API en `packages/contracts`.

> **Implementado (fase 3):** `POST /api/v1/stock-reservations` en `back-erp`, firmado con el mismo HMAC de los eventos (ADR 0003), contrato `reserveStockRequestSchema` en `packages/contracts`. Todo o nada por pedido, idempotente por línea (repetir renueva el vencimiento de 15 min), `insufficient_stock` con lo disponible por SKU. `back-ecommerce` lo llama al pagar, antes de Culqi (timeout 5 s): sin stock → 422 `payments.insufficient_stock`; ERP sin respuesta → 409 `payments.stock_unavailable`, sin cobro. `OrderPaid` confirma la reserva (si venció y ya no hay stock queda registrada como faltante) y `OrderCancelled` la libera; un Cron del ERP vence las que no se pagaron. Sin `ERP_STOCK_RESERVATIONS_URL` el e-commerce no reserva (solo desarrollo; con llaves live de Culqi es obligatoria).

### 3.5 Alta de productos entre los dos sistemas
No está definido el flujo: ¿quién crea el producto y cuándo aparece en la tienda?

**Recomendación:**
```
ERP: crea producto + variantes (SKU, costo, precio, impuesto, peso) ──ProductCreated──►
E-commerce: crea ficha en `draft` ──► merchandising completa descripción, fotos, categorías, SEO
──► se puede publicar solo si: SKU activo y vendible en ERP + precio vigente + al menos 1 imagen
    + descripción + categoría principal  ──► `published` (visible si hay stock o permite preventa)
```
Agregar el evento `ProductCreated` y el estado de publicación propio del e-commerce (`draft/published/hidden`), independiente del estado del ERP. Si el ERP archiva el SKU, el e-commerce lo oculta automáticamente.

> **Implementado (2026-12-13):** `ProductCreated`/`ProductUpdated`/`PriceChanged` por webhook firmado (ADR 0003), ficha en `draft`, edición y publicación con estas condiciones (la categoría principal además debe estar publicada) y ocultamiento automático al archivar en el ERP. Publicar exige el permiso `ecommerce:catalog.publish`. La condición «visible si hay stock o permite preventa» queda para la fase 3 (proyección de stock). Detalle en `back-ecommerce/CLAUDE.md`.

### 3.6 Configuración de la empresa y parámetros
Muchos documentos dicen "configuración con vigencia" (IGV, UIT, umbral de bancarización, tasas de detracción, días de devolución, minutos de reserva…) pero no existe el módulo que la guarde.

**Recomendación:** módulo `settings` en el ERP:
- `company` (RUC, razón social, nombre comercial, domicilio fiscal, logo, régimen tributario, flags: agente de retención, buen contribuyente).
- `establishments` (ya en doc 13) y `invoice_series` por canal y establecimiento.
- `tax_parameters` (clave, valor, `validFrom`, `validTo`): IGV, UIT, umbrales, tasas.
- `business_policies` (clave, valor, vigencia): días de devolución, minutos de reserva, tolerancias de match, montos de aprobación.
- El e-commerce recibe lo que necesita por evento `SettingsChanged` y tiene su propia `store_settings` (nombre de la tienda, redes, contacto, envío gratis por defecto…).
- Todo cambio auditado.

> **Implementado (2026-12-17):** en el ERP, `POST /settings/:kind/:key/versions` programa una versión **sin efecto retroactivo** (desde hoy o una fecha futura, fechas de Lima inclusivas, motivo obligatorio); una versión ya vigente no se edita: se corrige con otra. Reglas por clave conocida (`igv_rate` 0–1, `return_window_days` 1–365, `pending_payment_expiry_minutes` 5–1440). Cada versión y cada cambio de la empresa quedan en `audit_logs`. Para la tienda solo viajan las claves de `ECOMMERCE_SETTING_KEYS` (`packages/contracts`): `SettingsChanged@1` lleva la **foto completa** de cada clave cambiada (versiones vigentes y futuras) y la tienda reemplaza las de esa clave si el evento es más nuevo (`occurredAt`); `CompanyProfileChanged@1` lleva la empresa y fija `store_settings.legal_identity`, que desde entonces no se edita en el backoffice de la tienda. `POST /settings/ecommerce-sync` reenvía todo (para un entorno nuevo). En la tienda, el IGV, el plazo de devolución (el vigente **al comprar**) y el de pago (el vigente al crear el pedido) se leen de `synced_parameters`.

### 3.7 Motor común de aprobaciones
Hay aprobaciones en compras (OC), ventas (descuentos, crédito), pagos (lotes), tesorería (cuentas bancarias), contabilidad (asientos manuales), promociones (descuentos altos, doc 03 §9) e inventario (ajustes por conteo). Cada documento las define por separado.

**Recomendación:** módulo `approvals` compartido en el ERP:
- `approval_policies` (tipo de documento, condiciones por monto/categoría, rol aprobador, niveles, si exige 2FA).
- `approval_requests` (documento, versión, solicitante, estado) y `approval_decisions` (quién, cuándo, decisión, comentario).
- Regla global: **nadie aprueba lo que creó**.
- El e-commerce lo usa vía API para promociones que superen el umbral.

**Implementado (2026-12-17)** en `back-erp` (módulo `approvals`; detalle en `back-erp/CLAUDE.md` «Aprobaciones»):
- Condiciones de la política: `minAmountCents`, `maxAmountCents` y `minDiscountPercent` (límites inclusivos). Un dato **desconocido** se trata con prudencia: un monto nulo cumple un mínimo y no cumple un máximo; un descuento nulo cuenta como «supera el umbral». Gana la política activa y vigente (fecha de Lima) de **mayor prioridad** (empate: nombre); si ninguna aplica, la solicitud se **aprueba sola** y queda registrada.
- Niveles en orden (hasta 5); en cada uno decide **una** persona con alguno de los roles del nivel (leídos de la BD, no del token). Nadie decide lo que pidió ni dos niveles de la misma solicitud; `requires2fa` exige haber entrado con TOTP. Rechazar exige comentario y cierra la solicitud. Una sola solicitud pendiente por documento; las decisiones son inmutables (triggers).
- **El e-commerce no llama al ERP por API**: la solicitud y la decisión viajan como **eventos firmados** por el outbox (ADR 0003), en ambos sentidos: `ApprovalRequested` / `ApprovalWithdrawn` (e-commerce → ERP) y `ApprovalDecided` / `ApprovalPoliciesChanged` (ERP → e-commerce). Así una caída del ERP no bloquea el backoffice de la tienda: la promoción espera en `pending_approval`.
- El e-commerce decide **si pide aprobación** con una **copia local de las políticas** (la foto de `ApprovalPoliciesChanged`); el ERP vuelve a elegir la política al recibir la solicitud y, si ya ninguna aplica, la aprueba sola.

### 3.8 Archivos y adjuntos
XML/PDF/CDR de comprobantes, actas de destrucción, informes técnicos, fotos de devoluciones y reseñas, contratos de proveedores, extractos bancarios.

**Recomendación:** módulo `files` (uno por back): metadatos (`id`, tipo, tamaño, hash SHA-256, entidad dueña, subido por, clasificación: pública / privada / **fiscal**), contenido en **Vercel Blob** (privado salvo imágenes públicas), URLs firmadas temporales para descargar, y **plazo de retención** por clasificación (los fiscales no se borran antes del plazo legal).

**Implementado en `back-erp` (2026-12-26)** (detalle en `back-erp/CLAUDE.md` «Archivos»): adjuntos a los documentos del ERP (proveedor, OC, recepción, factura de proveedor, documento de inventario, recepción de devolución, extracto, asiento manual y expediente de importación) con el permiso de lectura y escritura **del documento dueño**, clasificación privada o fiscal según el tipo (fiscales con 10 años de retención, sin borrado antes) y descarga **por la API** con el JWT (`Content-Disposition: attachment`, `nosniff`, sin caché) en lugar de URLs firmadas mientras el contenido esté en disco local; con Vercel Blob privado se podrá redirigir a una URL temporal. El borrado queda en `audit_logs`.

### 3.9 Carga inicial y migración de datos
Para salir en vivo hace falta cargar: productos y variantes, **stock inicial valorizado** (saldo inicial del kardex), proveedores, clientes B2B, saldos de apertura contables, cuentas por pagar y por cobrar abiertas.

**Recomendación:** módulo `imports` en el ERP:
- Plantillas CSV/Excel por entidad.
- **Simulación** (dry-run) que valida y muestra errores por fila sin guardar.
- Ejecución en lote con registro (`import_jobs`, `import_job_rows`: fila, resultado, error, entidad creada).
- Movimientos de inventario de tipo **saldo inicial** con su documento (doc 13 §4.2).
- Reutilizable después para actualizaciones masivas (precios, stock mínimo).

**Implementado (2026-12-17)** en `back-erp` (detalle en `back-erp/CLAUDE.md` «Importaciones»): **productos** con sus variantes y precios, y el **stock inicial valorizado** (almacén, ubicación, SKU, unidades, costo unitario sin IGV y estado), que se contabiliza como documentos `initial_balance` por almacén con el mismo caso de uso del alta manual (tipo de operación SUNAT 16, costo promedio y `StockUpdated` a la tienda). Solo admite SKUs sin movimientos en el almacén; lo que ya se movió se corrige con un ajuste.

### 3.10 Retención y purga de datos
No hay política de cuánto tiempo se guarda cada dato.

**Recomendación** (validar plazos legales con abogado/contador):
| Dato | Retención | Acción |
|------|-----------|--------|
| Carritos invitados inactivos | 30 días | Borrar |
| `idempotency_keys` | 24–72 h | Borrar |
| `outbox_events` publicados / `processed_events` | 30–90 días | Borrar |
| `notification_log` | 1–2 años | Borrar o anonimizar |
| Intentos de pago, logs de acceso | 1 año | Borrar |
| Datos personales de clientes eliminados (ARCO) | Inmediato | **Anonimizar**, conservando pedidos y comprobantes |
| Comprobantes, libros, documentos contables y tributarios | Plazo de prescripción tributaria | Conservar |
| Libro de Reclamaciones | Plazo que fije la norma | Conservar |

Jobs programados de purga (Vercel Cron) con registro de lo purgado. Además, el evento **`CustomerAnonymized`** debe propagarse al ERP: el ERP conserva lo fiscal (documento y nombre en comprobantes emitidos) y anonimiza lo demás.

✅ **Implementado (2026-12-17):** derechos ARCO y anonimización en el e-commerce (doc 08 §2.2) y `CustomerAnonymized@1` consumido por `sales` del ERP.

✅ **Purga implementada (2026-12-17):** módulo `retention` en ambos backends. Las reglas viven en `domain/retention-policy.ts` de cada uno; ⚠️ los plazos están **pendientes de validar con el abogado y el contador**. Funciona así:

- Un **Vercel Cron diario** llama a `GET /api/v1/internal/retention/purge` con `Bearer $CRON_SECRET` (04:00 de Lima).
- Cada regla corre **por lotes** de 1 000 filas, hasta 20 lotes por regla en cada corrida. Lo que quede pasa a la corrida siguiente.
- Cada corrida queda en `audit_logs`, que es de solo inserción: actor `system`, acción `retention.purge` y, en `after`, lo afectado por regla, con el corte y si terminó. Así queda el **registro de lo purgado**.

| Regla | Dato | Plazo | Acción |
|---|---|---|---|
| `outbox_published` (ambos) | Eventos ya entregados (sus datos llevan datos personales) | 30 días desde la entrega | Borrar (los no entregados o estacionados se conservan) |
| `processed_events` (ambos) | Ids de eventos recibidos (deduplicación) | 90 días | Borrar |
| `payment_webhook_events` (tienda) | Webhooks de Culqi | 90 días | Borrar |
| `customer_login_attempts` / `user_login_attempts` | Intentos de inicio de sesión | 1 año | Borrar |
| `customer_refresh_tokens` / `user_refresh_tokens` | Sesiones | 30 días desde su vencimiento | Borrar |
| `email_verifications`, `password_resets` (tienda) | Enlaces de un solo uso | 30 días desde su vencimiento | Borrar |
| `payment_attempt_network`, `order_network` (tienda) | IP y navegador de intentos de pago y pedidos | 1 año | **Limpiar**: el registro se conserva |
| `notification_variables` (tienda) | Variables de los correos enviados | 90 días (sin reintento pendiente) | Limpiar: ya no se reenvían |
| `notification_log` (tienda) | Registro de correos | 2 años (sin reintento pendiente) | Borrar |
| `idempotency_keys` (ERP) | Claves de idempotencia | Al vencer | Borrar |

Siguen como estaban:

- Los carritos de invitados, que borra el Cron de `cart` a los 30 días.
- Las claves de idempotencia de la tienda, que borra el Cron de vencimiento de pedidos.

Se conservan, sin purgar:

- Pedidos, comprobantes, ledger y cuentas por cobrar.
- Las hojas del Libro de Reclamaciones y sus correos (claves `complaint_…`).
- Consentimientos, solicitudes ARCO y la auditoría.

Migraciones `20261225000000_retention_indexes`, con índices por la fecha de cada regla.

### 3.11 Atención al cliente
Hoy: email/WhatsApp + notas en el pedido (doc 06 §9). Falta decidir si se construye un módulo de tickets o se integra un helpdesk externo.

**Recomendación:** MVP sin tickets propios. En la fase de crecimiento, evaluar un helpdesk externo integrado (los tickets enlazan pedido y cliente por API) antes que construirlo.

**Decisión (2026-12-26, fase 6):** tickets propios en `back-ecommerce` (módulo `support`), con correo entrante por Resend y SLA por prioridad en horas hábiles (doc 21).

### 3.12 Couriers e integración logística
Hoy hay un catálogo manual de couriers con plantilla de enlace de seguimiento, y el despacho y la entrega se registran a mano en el ERP (doc 05 §6.5). Faltan: generación de **etiquetas**, **manifiesto** de entrega al courier, recojo programado y recepción de estados por webhook.

**Recomendación:** decidir el o los couriers **antes de la fase 3**; el módulo `shipping` del ERP los integra detrás de un puerto `CarrierGateway` (cotizar, crear envío, etiqueta, tracking, cancelar).

### 3.13 Roadmap desactualizado
El roadmap (CLAUDE.md raíz y doc 12 §5) no incluye `payables`, `treasury`, `receivables`, `accounting`, B2B ni los módulos nuevos de esta revisión. Además, la fase 4 quedó demasiado grande.

**Recomendación de roadmap:**
| Fase | Alcance |
|------|---------|
| **0** | Monorepo, infra, CI, `settings`, `files`, datos de referencia |
| **1** | Identidad (clientes y personal con JWKS), backoffice base, `products` (ERP) + `catalog` (e-commerce) con flujo de alta, `content` (páginas y textos legales), `imports` (productos) |
| **2** | Carrito, `promotions` (núcleo), `shipping` (cotización), checkout, `payments` Culqi, `complaints`, notificaciones transaccionales, `approvals` |
| **3** | `inventory` (con saldo inicial), reserva síncrona, `sales` (e-commerce), despacho + courier, `billing` (PSE), `returns`, cuenta por cobrar a Culqi + conciliación básica (`receivables`/`treasury`), cierre diario → **🚀 lanzamiento público** |
| **4** | Operación interna: `purchasing`, `payables`, `treasury` completo, `accounting` fase A, `reports`, purga de datos |
| **5** | Crecimiento: `reviews`, `feedback`, `loyalty`, segmentos, flujos de marketing, feeds de productos (§3.14), B2B (cotizaciones, crédito, cobranza) |
| **6** | `accounting` fase B, marketplaces, POS, importaciones, helpdesk |

Implica mover `reviews`, `feedback`, `loyalty` y B2B de la fase 4 a la 5 (antes decidido "fase 4").

### 3.14 Brechas menores
| Tema | Recomendación |
|------|---------------|
| **Feeds de productos** (Google Merchant Center, catálogo de Meta) para publicidad | Exportación del catálogo publicado en fase 5. ✅ Implementado (2026-12-24, `feeds` de back-ecommerce): `GET /api/v1/store/feeds/google.xml` (RSS con `g:`) y `meta.csv`, calculados al pedirlos con caché de 1 h en la CDN, un ítem por variante a la venta con GTIN validado y precio de oferta |
| **Contingencia del PSE** | Si el PSE falla, los pedidos siguen; los comprobantes quedan en cola con reintentos y alerta si superan N horas sin emitirse (riesgo de plazos de SUNAT) |
| **Empresa única** | Declarar explícitamente: un solo RUC. Multiempresa fuera de alcance (ADR) |
| **Cookies y consentimiento de analítica** | Banner con opción de rechazar tan visible como aceptar (patrones oscuros, doc 10); registrar el consentimiento |
| **Notificaciones internas del personal** | Bandeja en el backoffice (tareas: aprobaciones pendientes, reclamos por vencer, excepciones de match, detracciones por vencer). ✅ Implementado (ADR 0005, `alerts` en ambos backends): avisos calculados al consultar, filtrados por permisos, y resumen diario por correo desde el ERP; quedan las excepciones de match y las detracciones (fase 4) |

---

## 4. Fuera de alcance (confirmado)
Planilla y RR.HH. (se importa el asiento) · presupuestos financieros · multiempresa · producción/manufactura · suscripciones recurrentes · multi-idioma de la tienda.

---

## 5. Decisiones (tomadas 2026-12-02)

Aplicadas en los docs 02, 03, 08, 12, 13, 15 y en los `CLAUDE.md`.

| # | Tema | Decisión |
|---|------|---------------|
| 1 | Backoffice del e-commerce | Un único panel (`front-erp` como backoffice) con BFF hacia ambos backs |
| 2 | Identidad del personal | `iam` del ERP como único proveedor; JWT asimétrico con JWKS; permisos con prefijo por sistema; roles nuevos `marketing`, `customer_service`, `merchandising` |
| 3 | Contenido | Módulo `content` en el e-commerce con páginas, banners, menús y textos legales versionados (fuente única de T&C y privacidad) |
| 4 | Reserva de stock | Llamada **síncrona** al ERP antes de cobrar; si falla, no se cobra |
| 5 | Alta de productos | Nace en el ERP; el e-commerce la enriquece y publica con condiciones mínimas; evento `ProductCreated` |
| 6 | Configuración | Módulo `settings` en el ERP (empresa, series, parámetros tributarios y políticas con vigencia) + `store_settings` en el e-commerce |
| 7 | Aprobaciones | Módulo `approvals` común en el ERP |
| 8 | Archivos | Módulo `files` en cada back, con clasificación y retención |
| 9 | Carga inicial | Módulo `imports` con simulación y registro por fila |
| 10 | Retención de datos | Política de la tabla §3.10 + evento `CustomerAnonymized` hacia el ERP |
| 11 | Roadmap | Fases 0–6 de §3.13 |
| 12 | Couriers | Decidir antes de la fase 3; puerto `CarrierGateway` |
