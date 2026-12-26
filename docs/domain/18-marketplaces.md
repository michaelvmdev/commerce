# 18. Marketplaces

Vender el mismo catálogo en marketplaces de Perú (Mercado Libre, Falabella.com, Ripley…) sin duplicar stock ni contabilidad. Fase 6 del roadmap (doc 17 §5). Complementa el doc 15 (ventas, comprobantes y cuentas por cobrar), el doc 13 (stock disponible y asignación a almacén) y el doc 16 (asientos).

---

## 1. Principios

- **Un canal más del mismo modelo** (doc 15 §1): un pedido del marketplace termina en un **pedido de venta**, un **comprobante** y una **cuenta por cobrar**. Lo que cambia es quién nos debe: el **marketplace**, que cobra al cliente y nos liquida neto de su comisión.
- **El ERP es la fuente de verdad** del stock y del precio. Al marketplace se publica lo disponible; nunca se edita el stock allá.
- **El marketplace es dueño del cliente y del cobro**: no guardamos datos de pago; del comprador solo lo necesario para despachar y facturar.
- **Nosotros despachamos** (decisión 3): preparamos el pedido en nuestros almacenes con el despacho de `sales` (salida por venta SUNAT 01) y lo entregamos a la logística del marketplace o a nuestro courier.
- **Cada marketplace es un adaptador** detrás del puerto `MarketplaceGateway` (decisión 1). El primero es un adaptador **falso** (como el PSE de `billing`); el real se escribe al tener la cuenta de vendedor y sus credenciales.

## 2. Los marketplaces de Perú (diciembre de 2026)

| Marketplace | API para vendedores | Notas |
|---|---|---|
| **Mercado Libre** (mercadolibre.com.pe) | Pública: OAuth por vendedor, notificaciones (`orders_v2`) a un endpoint propio y consulta de la orden; varias órdenes pueden formar un *pack* | Misma API para todos los países; Perú admite packs |
| **Falabella.com** (Falabella Seller Center) | Pública: clave de API de un usuario de Seller Center, entorno de staging; productos, stock, precio y pedidos | Límite de llamadas de *feed* por vendedor: agrupar SKUs en una llamada |
| **Ripley** | Sobre Mirakl (Chile); la plataforma de vendedores de Perú está aparte y su API no es pública | Hasta tener acceso: pedidos registrados a mano |

⚠️ Comisiones, plazos de liquidación, quién emite el comprobante y reglas de despacho se confirman al firmar con cada marketplace.

## 3. Cuenta de marketplace

Una por marketplace en el que vendemos:

- **Código** corto en mayúsculas (`MLP`, `FAL`, `RIP`), único e inmutable: arma la referencia de sus pedidos y su proveedor en las cuentas por cobrar.
- Nombre, **proveedor** (`fake`, `mercadolibre`, `falabella`, `ripley`) y si está activa.
- **Colchón de stock** (unidades por SKU que no se publican) y **lista de precios** propia (si no tiene, la `DEFAULT`).
- **Plazo de liquidación** en días (aviso si un pedido entregado no se liquida a tiempo).

Las credenciales viven en variables de entorno (`MARKETPLACE_<CÓDIGO>_…`), nunca en la base de datos.

## 4. Publicaciones (oferta)

- Una **publicación** une una variante con una cuenta: id de la publicación en el marketplace (si ya existe), estado `active`/`paused`, y lo último que se publicó (stock, precio y cuándo).
- **Stock publicado** = disponible en línea de la variante (doc 13 §7: almacenes activos que venden en línea, menos bloqueado, reservado y colchón del almacén) − colchón de la cuenta, nunca negativo (decisión 2). Una publicación pausada publica 0.
- **Precio publicado** = precio con IGV de la lista de la cuenta (o la `DEFAULT`) vigente para 1 unidad.
- **Sincronización por diferencia**: un Vercel Cron calcula lo que debería estar publicado y envía al marketplace, en lotes, solo lo que cambió. Un fallo deja la publicación pendiente con el error y se reintenta con espera exponencial. Así un `StockUpdated` perdido o un marketplace caído se corrigen solos.
- La ficha del marketplace (título, fotos, categoría, atributos) se crea en su portal y se enlaza aquí con el id de la publicación (fase siguiente: crearla desde el ERP).

## 5. Pedidos

### 5.1 Llegada
- **Importación** por Vercel Cron cada 5 minutos (`fetchOrders` desde el último cursor) y bajo demanda; luego se suman las **notificaciones** de cada marketplace (webhook) que solo disparan la importación.
- **Registro a mano** para los marketplaces sin API: el personal copia el pedido pagado del portal. Pasa por las mismas validaciones.
- Cada pedido queda en `marketplace_orders` con su contenido original, una sola vez por cuenta e id externo (idempotente).

### 5.2 Del pedido del marketplace al pedido de venta
- Cada línea se busca por la **publicación** (id externo o SKU de la cuenta). Un SKU desconocido o una publicación de otra variante deja el pedido **fallido** con el motivo; se corrige la publicación y se reintenta.
- Pedido de venta `MKT-000001` en estado `approved`, canal `marketplace`, referencia `<código>:<id externo>`, con dirección de entrega, datos del comprobante y el cobro (marketplace, comisión informada). Precio y descuento por línea son los del marketplace (pueden diferir del ERP: promociones del marketplace); el IGV de cada línea se calcula con la tasa vigente (doc 10).
- Se pide la **asignación a almacén** como en la tienda: almacenes activos que venden en línea, por cercanía de Ubigeo y prioridad (doc 13 §7.1). Sin stock, el pedido queda esperando como uno de la tienda.
- Se **emite la boleta o factura** al importarlo (el marketplace ya cobró, como `OrderPaid`) con las series del canal (`B003`/`F003`, notas `BC03`/`FC03`).
- Se crea la **cuenta por cobrar al marketplace** por el total, con la comisión informada como estimada.

### 5.3 Despacho y cancelación
- El despacho es el de `sales`. Lo despachado (courier y guía) se informa al marketplace en la siguiente sincronización.
- **Cancelado por el marketplace** antes de despachar: se anula el pedido de venta, se liberan sus reservas, se emite la **nota de crédito total** y se acredita la cuenta por cobrar. Ya despachado → queda como excepción para atender a mano (las devoluciones del marketplace son de una fase siguiente).

## 6. Cobro, liquidación y contabilidad

- **Cuenta por cobrar** con deudor `marketplace` (doc 15 §6.1) y el código de la cuenta como proveedor: total del pedido − lo acreditado (cancelaciones) − lo liquidado.
- **Liquidación**: el reporte del marketplace se registra como el de Culqi (`POST /receivables/settlements` con el proveedor): filas de venta con su comisión e IGV, devoluciones y ajustes; se cruza fila por fila, se deposita y se concilia con el extracto bancario (cierra la conciliación de 3 vías).
- **Asientos** (doc 16 §5): la venta debita la cuenta por cobrar del canal `marketplace` (16823 «Marketplaces — ventas por liquidar»); la liquidación depositada abona esa cuenta y registra la comisión como gasto.

## 7. Fuera de alcance por ahora

Fulfillment del marketplace (stock en su almacén), devoluciones y reclamos dentro del marketplace, preguntas y mensajes, crear la ficha desde el ERP, precios por publicación distintos de la lista, otras monedas y los adaptadores reales.

## 8. Decisiones (tomadas 2026-12-25)

| # | Tema | Decisión |
|---|------|----------|
| 1 | Primer marketplace | Módulo genérico detrás de `MarketplaceGateway` con un adaptador falso; el real al tener la cuenta de vendedor y credenciales |
| 2 | Stock | Compartido con la tienda: el disponible en línea menos un colchón configurable por cuenta; los pedidos reservan y salen de nuestros almacenes |
| 3 | Despacho | Lo hacemos nosotros; el fulfillment del marketplace queda para después |

## 9. Implementación (fase 6, 2026-12-26)

Módulo `marketplaces` de `back-erp` (detalle en su `CLAUDE.md`, sección «Marketplaces»). Puntos que precisan lo anterior:

- **Stock publicado** = `online_available − network_reserved` de `stock_summaries` − colchón de la cuenta. Las reservas de los pedidos del marketplace se asignan directo a un almacén que vende en línea (canal de reserva `marketplace`, como la tienda), así que la tienda y los marketplaces comparten el mismo disponible.
- **Precio**: la lista de la cuenta debe estar activa e incluir IGV; si no tiene la variante, se usa la `DEFAULT`. Sin precio vigente la publicación queda fallida («sin precio vigente») y no se envía.
- **Correlativo `MKT-`**: se toma recién cuando el pedido pasó todas las validaciones (SKU publicado, Ubigeo, tasa de IGV), para no dejar huecos por pedidos inválidos.
- **Cancelación pedida y pendiente**: si el pedido ya salió, la cancelación queda registrada (`cancel_reason` sin `cancelled_at`) con el error `sales.order_already_shipped`, y el pedido sigue `imported` para que el personal la atienda.
- **Cuenta por cobrar**: el proveedor es el código de la cuenta en minúsculas (`fal`) y el «cargo» es el id del pedido en el marketplace; `GET /receivables` lista las de pasarelas y marketplaces. El cierre diario de ventas sigue siendo solo de la tienda y Culqi.
- **Asiento de la liquidación**: la regla `psp-settlement` abona la determinación `psp_receivable` (Culqi → 16821; cualquier otro proveedor → 16823).
- **Cuentas sin adaptador** (hoy todas menos `fake`): no se sincronizan; sus pedidos se registran a mano y su stock se actualiza en el portal del marketplace.

## Fuentes consultadas (diciembre 2026)

- [Falabella Seller Center API — introducción](https://developers.falabella.com/v600/reference) y [peticiones y respuestas](https://developers.falabella.com/v600/reference/requests-and-responses)
- [Mercado Libre — recibir notificaciones](https://developers.mercadolibre.com.ar/es_ar/api-docs-es/productos-recibe-notificaciones) y [gestión de packs](https://developers.mercadolibre.com.ar/gestion-packs)
- [Ripley y Mirakl](https://www.mirakl.com/blogs/marketplace/ripley-a-chilean-retail-leader-transforms-from-department-store-to-marketplace/) · [Ripley Marketplace Perú](https://www.peru-retail.com/ripley-marketplace-peru/)
