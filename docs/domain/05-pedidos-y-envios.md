# 05 — Pedidos y envíos

## 1. El pedido como registro inmutable

El pedido es un **contrato**: lo que el cliente vio y aceptó al pagar. Por eso guarda **copias (snapshots)** de todo lo que podría cambiar después:

| Se copia al pedido | Motivo |
|--------------------|--------|
| Nombre, SKU, imagen, opciones de cada producto | El producto puede renombrarse o archivarse |
| Precio unitario, ajustes, impuestos por línea | Los precios y promociones cambian |
| Dirección de entrega y datos del comprobante | El cliente edita su libreta |
| Email, nombre, teléfono del cliente | El cliente cambia sus datos o es invitado |
| Método y costo de envío | Las tarifas cambian |
| Versión de T&C aceptada y de las promociones | Prueba ante reclamos |

Se mantiene la referencia (`variantId`, `customerId`) para analítica, pero **nunca** se recalcula un pedido con datos actuales.

Los **montos** del pedido no se editan. Cualquier cambio económico posterior se registra como un hecho nuevo: reembolso, nota de crédito, pedido de cambio.

## 2. Identificadores

- `id`: UUID (interno, en URLs de API).
- `number`: número **correlativo legible** (`10458`), mostrado al cliente y al soporte. Generado por secuencia, nunca reutilizado.
- El comprobante SUNAT tiene **su propia** serie-correlativo (B001-00000123), en el ERP.

## 3. Estados: tres máquinas separadas

Mezclar todo en un solo `status` termina en estados imposibles ("pagado-parcialmente-enviado-con-devolución"). Se separan:

### 3.1 Estado del pedido (`orderStatus`)
```
pending_payment ──► confirmed ──► completed
       │                 │
       └──► cancelled ◄──┘ (antes de despachar)
```
- `pending_payment`: creado, esperando pago (expira).
- `confirmed`: pagado (o aprobado si es contraentrega); en proceso.
- `completed`: entregado y pasado el plazo de devolución (cierre). Lo hace un Cron diario: plazo vigente en la fecha de compra contado desde la última entrega (fecha de Lima), sin devoluciones en curso ni contracargo abierto; queda en el historial como `order.completed`. Un pedido cerrado sigue aceptando reembolsos manuales y contracargos.
- `cancelled`: por cliente, por tienda (sin stock, fraude) o por expiración de pago.

### 3.2 Estado de pago (`paymentStatus`)
`pending` · `paid` · `partially_refunded` · `refunded` · `failed` · `disputed` (detalle en doc 04).

### 3.3 Estado de preparación/entrega (`fulfillmentStatus`)
```
unfulfilled ──► processing ──► partially_shipped ──► shipped ──► delivered
                    │                                    │
                    └──► on_hold                         └──► delivery_failed ──► returned_to_sender
```
Lo gestiona el **ERP** y lo informa al e-commerce por eventos.

### 3.4 Historial (timeline)
Tabla `order_events` con cada transición y acción (quién, cuándo, de qué estado a cuál, nota). Se muestra al personal completa y al cliente filtrada ("Pedido confirmado", "En preparación", "Enviado").

## 4. Cancelaciones

| Quién | Cuándo | Efecto |
|-------|--------|--------|
| Cliente | Antes de que el ERP pase a `processing` (o hasta un corte definido) | Reembolso total, liberar stock, liberar cupón según política |
| Tienda — sin stock | En cualquier momento antes del despacho | Cancelación total o **parcial** (solo las líneas sin stock) + reembolso + aviso inmediato |
| Tienda — fraude | Antes del despacho | Cancelación + reembolso |
| Sistema | Pago expirado | Cancelación sin reembolso (no hubo cobro) |

Cancelar una línea de un pedido pagado = reembolso del **precio efectivo** de esa línea (incluye su parte de descuentos prorrateados, doc 03).

Cambios permitidos tras pagar y antes del despacho: dirección de entrega, datos del destinatario. **No** se cambian productos (eso es cancelar + nuevo pedido).

## 5. Preparación (fulfillment) en el ERP

```
OrderPaid ──► SalesOrder en ERP ──► asignar almacén ──► picking ──► packing ──► Shipment ──► despachado
```
- **Picking list**: qué SKUs, cuántos, de qué ubicación.
- **Packing**: en qué paquete va cada unidad, peso real.
- Un pedido puede generar **varios envíos** (stock en almacenes distintos, preventa, producto grande aparte) → envíos parciales.
- Los **regalos** de promociones se despachan con el producto principal (mismo almacén si es posible).
- Al despachar: descuento definitivo de stock (`StockMovement` de salida), se emite `ShipmentDispatched` con courier y tracking.

## 6. Envíos

### 6.1 Zonas (por Ubigeo)
Ejemplo de zonificación (definir según los couriers contratados):
| Zona | Cobertura | Plazo típico |
|------|-----------|--------------|
| Lima Metropolitana A | Distritos céntricos | 1–2 días hábiles |
| Lima Metropolitana B / Callao | Distritos periféricos | 2–3 días hábiles |
| Lima provincias | Huaral, Cañete, etc. | 3–5 días hábiles |
| Provincias (capitales) | Arequipa, Trujillo, Piura… | 3–6 días hábiles |
| Provincias (resto) | Envío a **agencia** del courier | 5–10 días hábiles |

Una zona = conjunto de Ubigeos (o prefijos: departamento `15`, provincia `1501`).

### 6.2 Métodos
| Método | Descripción |
|--------|-------------|
| Estándar a domicilio | El más común |
| Express / mismo día | Solo zonas de Lima, con **hora de corte** ("compra antes de las 12:00") |
| **Envío a agencia** | El cliente recoge en la agencia del courier en su ciudad (muy usado en provincias) |
| **Recojo en tienda / punto** | Sin costo; requiere aviso "listo para recoger" y plazo de recojo |
| Programado | El cliente elige fecha/franja horaria |

### 6.3 Tarifas
- **Plana** por zona y método.
- **Por peso**: usar el mayor entre peso real y **peso volumétrico** (largo × ancho × alto / factor del courier, comúnmente 5000 con cm y kg).
- **Por monto del pedido** (tramos).
- **Envío gratis** desde un monto: es una **promoción** de envío (doc 03), no una tarifa.
- Productos con **recargo** o **restricción** (voluminosos, frágiles, que no se envían a ciertas zonas).

### 6.4 Fecha estimada de entrega
`fecha de pago + tiempo de preparación (días hábiles) + tiempo de tránsito de la zona`, saltando domingos y **feriados nacionales de Perú** (tabla `holidays` mantenible). Mostrar un **rango** ("llega entre el jue 12 y el lun 16"), no una fecha exacta que no se puede cumplir.

### 6.5 Seguimiento
- `Shipment`: courier, número de guía/tracking, URL de seguimiento, peso, costo real del courier (para margen), estado, eventos.
- Actualización por webhook/API del courier o manual desde el ERP.
- Intentos de entrega fallidos → reprogramar o devolver al remitente.
- **Prueba de entrega** (foto, firma, nombre de quien recibe) si el courier la provee.

**Cómo funciona hoy (seguimiento manual, sin API de courier):**
- El ERP mantiene un catálogo de **couriers** (código, nombre y plantilla del enlace de seguimiento con `{tracking}`). Al despachar se elige el courier y la guía, y el enlace se arma solo.
- Al despachar sale `ShipmentDispatched`; al registrar la entrega (fecha y quién recibió) sale `ShipmentDelivered`. Ambos llevan la **foto completa** del despacho con su versión, así la tienda tolera repetidos y desorden.
- La tienda guarda cada despacho en el pedido y deriva el estado de preparación: `partially_shipped` mientras falte algo, `shipped` cuando salió todo y `delivered` cuando llegó todo. Cada cambio queda en el historial visible al cliente y salen los correos «Tu pedido está en camino» y «Tu pedido fue entregado» (uno por despacho).
- Pendiente: en tránsito / en reparto / entrega fallida / devuelto al remitente (llegarán con la API del courier), costo real del courier, peso y bultos, etiqueta y guía de remisión.

**Seguimiento sin cuenta (invitados):**
- El cliente con cuenta ve sus pedidos en `/cuenta/pedidos`. El invitado los ve con un **enlace firmado del pedido**: un HMAC del id del pedido con una clave derivada del secreto de la tienda. No se guarda ni vence. Solo abre ese pedido: estado, envíos con su guía, comprobantes, pago, cancelación y devoluciones.
- Lo recibe de dos formas:
  - **en sus correos** (confirmación, cancelación, envío, entrega, comprobante, reembolso y devoluciones), que enlazan `/pedido/<id>?acceso=<enlace>`. La tienda lo guarda en una cookie y lo quita de la URL;
  - **buscando en `/seguimiento`** con el número de pedido y el correo con que compró. El correo se compara sin mayúsculas ni espacios. Si no coinciden, la respuesta es la misma que para un pedido inexistente (no revela qué pedidos existen). La búsqueda tiene límite por IP (10 cada 10 min).
- Un pedido que ya pasó a una cuenta (correo verificado, doc 08 §1.2) no se entrega por la búsqueda: se pide iniciar sesión. Su enlace firmado tampoco sirve: la cuenta es la única forma de verlo.
- En el mismo navegador del checkout sigue sirviendo el token del carrito que lo creó.

### 6.6 Guía de remisión
En Perú, el traslado de bienes puede requerir **guía de remisión electrónica** (remitente o transportista según quién transporte). Lo resuelve normalmente el courier o el proveedor PSE; confirmar con el contador y modelar el campo en `Shipment`.

## 7. Notificaciones por estado

Pedido confirmado · En preparación · Enviado (con tracking) · En reparto hoy · Entregado · Entrega fallida · Listo para recoger · Cancelado / cancelación parcial · Comprobante emitido (doc 09).

## 8. Implicancias para la base de datos

**ecommerce_db**
- `orders`: id, number, customerId (nullable para invitados), email, teléfono, estados (3), moneda, subtotales y totales (céntimos), canal, IP, `termsVersionId`, `placedAt`, `paidAt`, `cancelledAt`, motivo de cancelación, `version`.
- `order_lines`: snapshot de producto (nombre, SKU, opciones, imagen), cantidad, precio unitario, ajustes totales, impuesto, total efectivo, `isGift`, `referenceUnitPrice`.
- `order_line_adjustments`, `order_adjustments` (doc 03).
- `order_addresses` (entrega y facturación, snapshot).
- `order_invoice_data` (boleta/factura, documento, razón social, dirección fiscal).
- `order_shipping_lines` (método, costo, descuento de envío, fecha estimada).
- `order_events` (timeline/auditoría).
- `order_shipments` (proyección de los envíos del ERP para mostrar al cliente).
- Cotización de envío (módulo `shipping` del e-commerce, porque es parte del precio del checkout): `shipping_zones`, `shipping_zone_ubigeos`, `shipping_methods`, `shipping_rates`, `pickup_points`.

**erp_db**
- `sales_orders`, `sales_order_lines` (lo necesario para despachar y facturar).
- `stock_reservations`, `stock_movements`.
- Envío físico: `carriers`, `shipments`, `shipment_items`, `shipment_events`.

**Ambas** (datos de referencia, seed o `packages/peru`): `ubigeos`, `holidays`.
