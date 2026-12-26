# 19. Punto de venta (tienda física)

Venta presencial en una tienda propia: el cajero arma la venta en el ERP, cobra en efectivo, con tarjeta en el terminal del banco o con Yape/Plin, entrega el producto en el acto y emite la boleta o factura. Vive en el ERP (módulo `pos`); fase 6 del roadmap (doc 12 §5). Canal `pos` en el modelo común de pedido de venta, comprobante y cuenta por cobrar (doc 15 §1).

## 1. Principios

- **Todo termina en el mismo modelo** (doc 15 §1): la venta es un pedido de venta `POS-000001` del canal `pos`, con su boleta o factura de `billing` y la salida de stock `sale_shipment` del almacén de la tienda (SUNAT 01) al costo promedio.
- **La tienda es un almacén** (doc 13): cada caja pertenece a un almacén activo. Lo que se vende en caja sale de ese almacén; si el almacén también vende en línea, su colchón (`onlineBufferUnits`) protege la venta presencial (doc 13 §5).
- **Sin integrar terminales**: el pago con tarjeta se hace en el terminal del adquirente (Niubiz, Izipay) y el de Yape/Plin en el celular de la tienda; el cajero registra el medio, el monto y el **número de operación**. Cada pago que no es efectivo es una **cuenta por cobrar al adquirente** (como Culqi, doc 15 §6.1) que se cruza con su liquidación.
- **El efectivo se controla por turno** con arqueo ciego: el sistema sabe cuánto debería haber, el cajero cuenta sin verlo y la diferencia queda registrada y explicada.
- **En línea**: sin modo fuera de línea (Vercel Functions; doc 17). Si el ERP no responde, no se vende por el sistema.

## 2. Caja y turno

- **Caja** (`pos_registers`): código `^[A-Z0-9]{2,10}$` inmutable, nombre, almacén activo con ubicación por defecto, activa o no. Guarda el **efectivo que quedó** en el cajón al cerrar el último turno (`cash_on_hand`).
- **Turno** (`pos_sessions`, `TUR-000001`): una caja y un cajero; nace `open` con el **fondo inicial contado**. Una caja y un cajero tienen a lo más un turno abierto. Solo el cajero del turno vende y registra movimientos en él.
- **Movimientos de efectivo** (`pos_cash_movements`): `pay_in` (sencillo que entra a la caja) y `pay_out` (retiro a la bóveda o al banco), con monto y motivo; inmutables. Un retiro no puede dejar la caja con menos efectivo del esperado.
- **Cierre** (arqueo ciego): el cajero informa el efectivo contado y cuánto se lleva a depositar. El sistema calcula:
  - **esperado** = efectivo que quedó del turno anterior + cobros en efectivo − vuelto − devoluciones en efectivo + `pay_in` − `pay_out`;
  - **diferencia** = contado − esperado (incluye la diferencia del fondo inicial con lo que quedó);
  - **queda en caja** = contado − depósito.
  
  Una diferencia mayor que la tolerancia (`business_policy` `pos_cash_difference_tolerance_cents`) exige una explicación. El turno cerrado no cambia.
- **Resumen del turno** (informe Z): ventas y devoluciones, cobros por medio y adquirente, comprobantes emitidos, movimientos, esperado, contado y diferencia.

## 3. Venta

- **Productos**: variantes vendibles y activas, buscadas por SKU, código de barras o nombre, con el precio de la lista `DEFAULT` para 1 unidad (con IGV; la de la caja si se configura otra) y el stock del almacén de la caja.
- **Descuento** por línea en %, hasta el tope vigente `business_policy` `pos_max_discount_percent` (por defecto 10 %); más que eso se rechaza. Sin promociones automáticas en la tienda física por ahora.
- **IGV por línea** con la tasa vigente (`tax_parameter` `igv_rate`), como el resto de canales.
- **Comprobante**: boleta o factura de la serie del canal `pos` (`B004`/`F004`). Factura exige RUC y domicilio fiscal. Una boleta **desde S/ 700** exige identificar al comprador con su documento (⚠️ umbral `tax_parameter` `boleta_identification_threshold_pen`, validar con el contador); por debajo, sin documento va a «CLIENTES VARIOS» (DNI `00000000`; ⚠️ validar con el PSE).
- **Pagos**: uno o varios; deben sumar el total. Medios: `cash` (puede recibir más y dar vuelto; un solo pago en efectivo), `card` (adquirente `niubiz` o `izipay`, número de operación, marca y últimos 4 dígitos opcionales) y `wallet` (`yape` o `plin`, número de operación). El número de operación es único por adquirente.
- **Atómico**: en una transacción se crea el pedido de venta (`shipped`, líneas despachadas con su costo), la salida de stock y la venta con sus pagos. Sin stock → 422 y no se vende nada. Luego, cada paso idempotente: comprobante (`billing`) y cuenta por cobrar de cada pago con tarjeta o billetera (`receivables`). Si un paso falla, la venta queda **con pasos pendientes** y se reintenta (Cron o a mano); el producto ya se entregó.
- **Idempotencia**: el cliente envía el id de la venta (UUID); repetirlo devuelve la misma venta.

## 4. Anulación y devolución

- **Devolución** (`pos_returns`, `DPOS-000001`) sobre una venta de la misma caja o de otra tienda, dentro de `business_policy` `return_window_days`: líneas y unidades (no más de lo vendido menos lo ya devuelto), destino `available` (revendible) o `damaged`, motivo y cómo se devuelve el dinero. El monto de cada línea es proporcional a lo cobrado (resto mayor). En una transacción: entrada `customer_return` (SUNAT 05) al costo con que salió y `quantity_returned` de las líneas. Luego, la **nota de crédito**: motivo 07 por las líneas devueltas o, si se devuelve **toda** la venta en su mismo turno (**anulación**), la nota total motivo 01. Las devoluciones de tarjeta y billetera acreditan la cuenta por cobrar del adquirente.
- **Reembolso**: en efectivo desde la caja del turno (no más que el efectivo esperado) o por el mismo medio y adquirente con que se pagó (no más que lo cobrado por él). La suma es el monto devuelto.

## 5. Contabilidad

- La boleta o factura del canal `pos` carga la cuenta puente **16824** «Ventas en tienda por cobrar» (determinación `receivable {"channel":"pos"}`); la nota de crédito la abona.
- **Cierre del turno** (evento `pos_session.closed`, diario CAJ): debe caja **1011** (efectivo neto de ventas y devoluciones), debe **16825** «Tarjetas y billeteras por liquidar» (`psp_receivable` por adquirente) por lo cobrado neto con cada uno, haber 16824 por las ventas netas; el depósito pasa de 1011 a **1031** (en tránsito; se cancela al conciliar la línea del banco como transferencia interna); `pay_in`/`pay_out` contra 1031; el faltante a **6599** y el sobrante a **7599** (⚠️ validar con el contador).
- La liquidación del adquirente se registra como la de Culqi (`POST /receivables/settlements` con el adquirente) y abona 16825.

## 6. Fuera de alcance por ahora

Integración con los terminales y con Yape/Plin por API, modo fuera de línea, impresora térmica y ticketera, cambios de producto, promociones y puntos en tienda física, venta al crédito en caja, series por caja o establecimiento, nota de venta, recojo en tienda de pedidos web y arqueo por denominaciones.

## 7. Decisiones (tomadas 2026-12-26)

| # | Tema | Decisión |
|---|------|----------|
| 1 | Cobro | Efectivo, tarjeta en el terminal del adquirente y Yape/Plin **registrados a mano** con su número de operación; tarjeta y billetera como cuenta por cobrar al adquirente cruzada con su liquidación |
| 2 | Caja | **Turnos con fondo inicial**, ingresos y retiros con motivo, **arqueo ciego** al cerrar y diferencia registrada; el depósito queda en tránsito para conciliar con el banco |
| 3 | Deshacer | **Anular** una venta en su turno (nota de crédito total y reingreso) y **devoluciones parciales** posteriores con nota de crédito y reingreso según su estado |
| 4 | Descuentos | **Tope por política** con vigencia; más alto se rechaza; sin promociones automáticas |

## 8. Implementación (fase 6, 2026-12-26)

Módulo `pos` de `back-erp` (detalle en su `CLAUDE.md`, sección «Punto de venta»). Puntos que precisan lo anterior:

- **Fondo inicial**: el efectivo con que abre el turno es el que dejó el cierre anterior (`pos_registers.cash_on_hand_cents` = contado − depositado); el fondo que declara el cajero al abrir es informativo y no entra en el esperado. Esperado = efectivo anterior + ventas en efectivo − devoluciones en efectivo + ingresos − retiros.
- **Idempotencia**: la caja genera el id de la venta (UUID) antes de enviarla; reenviar la misma venta devuelve la registrada sin volver a mover stock. El mismo id en otro turno → 409.
- **Un paso a la vez**: la venta queda registrada (pedido `POS-`, salida del almacén y pagos) en una transacción; el comprobante y las cuentas por cobrar al adquirente se piden después a `billing` y `receivables`. Si alguno falla, la venta queda `pending` con el motivo y la reintenta el **Vercel Cron** cada 10 min (hasta 10 intentos con espera creciente) o el cajero; lo mismo para las anulaciones y devoluciones. Una venta pendiente no se puede anular ni devolver.
- **Cliente**: sin documento, la boleta va a «CLIENTES VARIOS» (documento `00000000`) y la venta no crea cliente; desde el umbral `boleta_identification_threshold_pen` (S/ 700) se exige el documento, y la factura siempre exige RUC y domicilio fiscal.
- **Precio**: el de la lista de la caja vigente para 1 unidad o, si no tiene la variante, el de la `DEFAULT`.
- **Anulación**: solo en el turno abierto de la misma caja en que se vendió; devuelve cada pago por su medio (el efectivo, sin el vuelto). La nota de crédito total la emite `billing` (`AnnulSalesOrderInvoiceCommand`).
- **Devolución**: en cualquier turno abierto de la misma caja, dentro del plazo de `return_window_days`; nota motivo 07 por las líneas devueltas (`CreditSalesOrderLinesCommand`) y reingreso al costo de salida según el estado elegido. El monto es la parte proporcional del total de cada línea.
- **Asiento**: el cierre del turno se contabiliza con la regla `pos-session` (fuente `pos_session`); la venta y la nota de crédito del canal `pos` siguen sus propias reglas con la determinación `receivable {"channel":"pos"}` (16824). Las cuentas por cobrar a Niubiz, Izipay, Yape y Plin usan `psp_receivable` (16825).
- **Cierre diario de ventas**: es solo de la tienda en línea y Culqi; las devoluciones del canal `pos` no entran en sus controles.
