# Dominio del e-commerce + ERP — Índice

Documentación funcional del negocio, base para diseñar la base de datos y los módulos. **No contiene código.**
Las decisiones técnicas están en `../../CLAUDE.md`; aquí se describe **qué** hace el negocio y **por qué**.

| # | Documento | Contenido |
|---|-----------|-----------|
| 01 | [Catálogo y precios](01-catalogo-y-precios.md) | Productos, variantes, atributos, categorías, colecciones, kits, listas de precios, precio tachado |
| 02 | [Carrito](02-carrito.md) | Carrito invitado/autenticado, fusión, recálculo, reservas, abandono, wishlist |
| 03 | [Promociones, cupones y regalos](03-promociones-cupones-regalos.md) | Motor de reglas, tipos (%, monto, 2x1, NxM, regalo, envío gratis, escalonados), cupones, combinabilidad, prorrateo, límites, fraude |
| 04 | [Checkout y pagos](04-checkout-y-pagos.md) | Flujo de checkout, Culqi, idempotencia, estados de pago, conciliación |
| 05 | [Pedidos y envíos](05-pedidos-y-envios.md) | Máquinas de estado, snapshots, fulfillment, envíos parciales, cancelaciones, tracking |
| 06 | [Postventa](06-postventa.md) | Devoluciones (RMA), cambios, reembolsos, notas de crédito, garantía, Libro de Reclamaciones |
| 07 | [Reseñas, valoraciones y NPS](07-resenas-valoraciones-nps.md) | Reseñas, compra verificada, moderación, promedio bayesiano, Q&A, NPS, CSAT, CES |
| 08 | [Clientes y fidelización](08-clientes-y-fidelizacion.md) | Cuentas, segmentos, RFM, puntos, referidos, gift cards, saldo a favor |
| 09 | [Comunicaciones](09-comunicaciones.md) | Correos transaccionales y de marketing, secuencias, preferencias, consentimiento, entregabilidad |
| 10 | [Perú: legal y tributario](10-peru-legal-tributario.md) | IGV, comprobantes, bonificaciones, Indecopi, promociones, datos personales, patrones oscuros |
| 11 | [Métricas](11-metricas.md) | KPIs del negocio, eventos de analítica, embudo |
| 12 | [Modelo de datos conceptual](12-modelo-de-datos-conceptual.md) | Entidades por bounded context, relaciones, reglas transversales de BD |
| 13 | [Inventario y almacenes](13-inventario-y-almacenes.md) | Ledger de movimientos, cantidades, uno o varios almacenes, reservas, abastecimiento, transferencias, lotes/series, costeo, kardex SUNAT, conteos, mermas, reposición |
| 14 | [Compras y cuentas por pagar](14-compras-y-cuentas-por-pagar.md) | Proveedores, OC y aprobaciones, recepción, facturas de proveedor (XML, match 3 vías, factura negociable), cuentas por pagar, pagos, tesorería, bancarización, detracciones, percepciones, SIRE |
| 15 | [Ventas y cobranzas](15-ventas-y-cobranzas.md) | Canales, clientes B2B, cotizaciones, pedidos de venta, momento de emisión, factura al crédito, cuentas por cobrar (cliente/Culqi), crédito, aplicación de pagos, liquidaciones Culqi, gestión de cobranza, retenciones, cobranza dudosa, cierre diario |
| 16 | [Contabilidad](16-contabilidad.md) | PCGE, asientos y partida doble, contabilización automática desde los módulos, reconocimiento de ingresos, moneda extranjera, activos fijos, cierres mensual/anual, libros obligatorios, reportes, controles |
| 17 | [Revisión integral y brechas](17-revision-integral.md) | Mapa completo de módulos, inconsistencias corregidas, módulos faltantes y decisiones pendientes |
| 18 | [Marketplaces](18-marketplaces.md) | Cuentas de marketplace, publicación de stock y precio, importación de pedidos al pedido de venta, comprobante, cuenta por cobrar al marketplace y liquidación |
| 19 | [Punto de venta](19-punto-de-venta.md) | Cajas y turnos con arqueo ciego, venta presencial con boleta o factura y salida del almacén de la tienda, cobro en efectivo, tarjeta o Yape/Plin, anulación y devoluciones, y su contabilidad |
| 20 | [Importaciones](20-importaciones.md) | Expediente de importación con incoterm, factura del proveedor extranjero, DAM con sus tributos y pago conciliado, liquidación con prorrateo por valor, peso o cantidad y revaloración del costo |
| 21 | [Atención al cliente](21-atencion-al-cliente.md) | Tickets de soporte por web y correo, conversación inmutable con notas internas, SLA por prioridad en horas hábiles con pausa al esperar al cliente, bandeja y métricas |

---

## Mapa de contextos (quién es dueño de qué)

```
                      ┌──────────────────────────── back-ecommerce (ecommerce_db) ─────────────────────────────┐
 Cliente ──► front ──►│ identity · customers · catalog(presentación) · cart · promotions · checkout · orders   │
 ecommerce  (BFF)     │ payments(Culqi) · shipping(cotización) · reviews · feedback(NPS) · loyalty · notifications│
                      │ returns(solicitud) · complaints(registro) · content(páginas, textos legales) · files    │
                      └───────────────┬──────────────────────────────────────────────▲─────────────────────────┘
                         OrderPlaced, OrderPaid, OrderCancelled,         ProductUpdated, PriceChanged,
                         ReturnRequested, ComplaintFiled                 StockUpdated, ShipmentDispatched,
                                      │                                  InvoiceIssued, RefundApproved
                      ┌───────────────▼──────────────────────── back-erp (erp_db) ─────────────────────────────┐
 Personal ─► front ──►│ iam · products(maestro, precio base) · inventory · purchasing · sales(fulfillment)     │
 backoffice (BFF ──►  │ receivables · payables · treasury · accounting · billing(SUNAT) · returns · reports   │
 front-erp  ambos)    │ settings · approvals · files · imports · iam (identidad del personal, JWKS)           │
                      └────────────────────────────────────────────────────────────────────────────────────────┘
```

| Concepto | Dueño | Notas |
|----------|-------|-------|
| SKU, costo, precio base, stock | **ERP** | El e-commerce mantiene una **proyección de lectura** actualizada por eventos |
| Descripción, imágenes, SEO, categorías de navegación | **E-commerce** | |
| Promociones y cupones | **E-commerce** | El ERP recibe los descuentos ya **prorrateados por línea** para facturar |
| Pedido (lado cliente) | **E-commerce** | Estado visible al cliente, pagos |
| Preparación, despacho, stock físico | **ERP** | Publica `ShipmentDispatched`, `ShipmentDelivered` |
| Comprobantes (boleta/factura/NC) | **ERP** | Publica `InvoiceIssued` con el PDF/XML para enviar al cliente |
| Reembolso del dinero | **E-commerce** (`payments`) | Lo ejecuta contra Culqi cuando el ERP aprueba la devolución |
| Reseñas, NPS, puntos, gift cards | **E-commerce** | |
| Reclamos (Libro de Reclamaciones) | Registro en **e-commerce**, gestión en **ERP** | |

---

## Glosario (lenguaje ubicuo)

Término de negocio en español → nombre en código (inglés).

| Español | Código | Definición |
|---------|--------|-----------|
| Producto | `Product` | Lo que se vende, agrupa variantes (ej. "Polo básico") |
| Variante / SKU | `Variant` / `Sku` | Combinación concreta vendible y con stock (ej. "Polo básico, rojo, M") |
| Atributo / opción | `Attribute` / `Option` | Eje de variación (talla, color) o característica filtrable (material) |
| Categoría | `Category` | Árbol de navegación jerárquico |
| Colección | `Collection` | Agrupación de marketing, manual o por reglas ("Verano 2027", "Novedades") |
| Kit / pack | `Bundle` | Producto compuesto por otros SKUs, con stock derivado |
| Lista de precios | `PriceList` | Conjunto de precios por canal/segmento/fecha |
| Precio de lista / tachado | `compareAtPrice` | Precio de referencia mostrado tachado; debe ser real (ver doc 10) |
| Carrito | `Cart` | Intención de compra, mutable, sin compromiso |
| Promoción | `Promotion` | Regla de descuento: condiciones + acciones |
| Promoción automática | `automatic` | Se aplica sola si se cumplen condiciones |
| Cupón / código | `Coupon` / `CouponCode` | Código que el cliente ingresa para activar una promoción |
| Canje | `Redemption` | Uso efectivo de una promoción/cupón en un pedido pagado |
| Bonificación / regalo | `GiftLine` | Unidad entregada sin costo por una promoción |
| Prorrateo | `Allocation` | Distribución de un descuento de pedido entre sus líneas |
| Pedido / orden | `Order` | Compromiso de compra inmutable en sus montos |
| Línea de pedido | `OrderLine` | SKU + cantidad + precios **congelados** (snapshot) |
| Pago | `Payment` | Intento/cobro asociado a un pedido |
| Cargo | `Charge` | Cobro exitoso en Culqi |
| Reembolso | `Refund` | Devolución de dinero total o parcial |
| Despacho / envío | `Shipment` | Paquete físico enviado; un pedido puede tener varios |
| Preparación | `Fulfillment` | Picking + packing en almacén |
| Devolución | `Return` (RMA) | Solicitud del cliente para devolver unidades |
| Cambio | `Exchange` | Devolución + nuevo envío de otro SKU |
| Nota de crédito | `CreditNote` | Comprobante SUNAT que anula/reduce una boleta o factura |
| Comprobante | `Invoice` (`boleta` / `factura`) | Comprobante electrónico SUNAT |
| Reclamo / queja | `Complaint` (`claim` / `grievance`) | Registro del Libro de Reclamaciones |
| Reseña | `Review` | Opinión con texto y calificación sobre un producto |
| Valoración | `Rating` | Calificación numérica 1–5 |
| Encuesta NPS | `NpsSurvey` / `NpsResponse` | "¿Qué tan probable es que nos recomiendes?" 0–10 |
| Saldo a favor | `StoreCredit` | Dinero del cliente en la tienda (por devolución o compensación) |
| Tarjeta de regalo | `GiftCard` | Saldo prepago canjeable con código |
| Puntos | `LoyaltyPoints` | Moneda de fidelización |
| Consentimiento | `Consent` | Autorización registrada (datos, marketing) con fecha y versión |
