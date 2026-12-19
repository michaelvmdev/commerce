# 11 — Métricas del negocio

Diseñar la BD pensando en estas métricas evita descubrir después que falta un dato (ej. el costo real del envío o la comisión de la pasarela).

## 1. Ventas y conversión

| Métrica | Fórmula | Datos necesarios |
|---------|---------|------------------|
| **Tasa de conversión** | Pedidos pagados / sesiones | Analítica web + pedidos |
| **Ticket promedio (AOV)** | Ingresos / pedidos | Pedidos |
| **Unidades por pedido** | Unidades / pedidos | Líneas |
| **Abandono de carrito** | 1 − (pedidos / carritos con ítems) | `carts` |
| **Abandono de checkout** | 1 − (pedidos pagados / checkouts iniciados) | Eventos de checkout |
| **Tasa de aprobación de pagos** | Pagos aprobados / intentos | `payment_attempts` |

## 2. Rentabilidad (lo que más se olvida)

```
Margen de contribución por pedido =
    ingresos netos (sin IGV, después de descuentos)
  − costo de los productos (costo del ERP al momento de la venta)
  − costo real del envío (lo que cobra el courier)
  − comisión de la pasarela
  − costo de regalos (valor de costo)
  − costo de devoluciones / reembolsos
```
Datos imprescindibles en BD: **costo unitario congelado** en la línea de venta (ERP), **costo real del envío** en `Shipment`, **comisión** en `Payment`, ajustes por promoción con `promotionId`.

| Métrica | Uso |
|---------|-----|
| Margen bruto % | Salud del negocio |
| **Tasa de descuento** (descuentos / ventas brutas) | Dependencia de promociones |
| **ROI de promoción** | (margen incremental − costo de la promoción) / costo |
| Costo de envío subsidiado | Envíos gratis pagados por la tienda |

## 3. Clientes

| Métrica | Fórmula |
|---------|---------|
| **CAC** (costo de adquisición) | Gasto en marketing / clientes nuevos |
| **CLV** | Margen acumulado por cliente (doc 08) |
| CLV / CAC | > 3 es sano |
| **Tasa de recompra** | Clientes con ≥ 2 pedidos / clientes |
| Tiempo entre compras | Mediana de días entre pedidos |
| Churn / clientes perdidos | Según RFM (doc 08) |
| **NPS, CSAT, CES** | Doc 07 |

## 4. Operación y postventa

| Métrica | Fórmula |
|---------|---------|
| **Tiempo de preparación** | Despacho − pago |
| **Entregas a tiempo** | Entregados dentro de la fecha estimada / entregados |
| Entregas fallidas | Intentos fallidos / envíos |
| **Tasa de devolución** | Unidades devueltas / vendidas (por producto, motivo, categoría) |
| Tiempo de reembolso | Reembolso − recepción de la devolución |
| **Reclamos** | Cantidad, por tipo, % respondidos dentro de 15 días hábiles |
| Contracargos | Disputas / pagos |

## 5. Inventario (ERP)

| Métrica | Fórmula |
|---------|---------|
| Quiebres de stock | SKUs con stock 0 que tenían demanda |
| **Rotación de inventario** | Costo de ventas / inventario promedio |
| Días de inventario | 365 / rotación |
| Sell-through | Unidades vendidas / unidades recibidas |
| Valorización | Σ stock × costo |

## 6. Eventos de analítica (front)

Nombres alineados con el estándar de comercio electrónico de GA4 para facilitar herramientas:
`view_item_list` · `view_item` · `search` · `add_to_wishlist` · `add_to_cart` · `remove_from_cart` · `view_cart` · `begin_checkout` · `add_shipping_info` · `add_payment_info` · `purchase` · `refund` · `view_promotion` · `select_promotion`.

- Enviar solo con **consentimiento de analítica/cookies** cuando corresponda.
- El evento `purchase` se confirma **desde el servidor** (no confiar en el navegador): el pedido pagado en BD es la fuente de verdad.
- Guardar `utm_source/medium/campaign` y referido del primer y último toque en el pedido para atribución.

## 7. Implicancias para la base de datos

- En `orders`: `utmSource`, `utmMedium`, `utmCampaign`, `referrer`, `landingPage` (primer toque del carrito/sesión).
- En `sales_order_lines` (ERP): `unitCostAtSale`.
- En `shipments`: `carrierCost`. En `payments`: `providerFee`.
- Reportes del ERP leen de **vistas** o **vistas materializadas** (`mv_sales_daily`, `mv_inventory_valuation`) refrescadas por job, no de consultas pesadas en línea.

> **Implementado (fase 4, `reports` del ERP):** ventas y margen (por día, mes, producto o categoría; ticket promedio, unidades por pedido, tasa de descuento, margen bruto con el costo congelado al despachar, regalos incluidos), valorización del inventario, inventario sin movimiento, IGV del periodo y mermas del año. **Decisión:** por ahora son **consultas en línea** sobre las tablas de cada módulo, con sus índices por fecha y estado y rangos de hasta 366 días: con el volumen del MVP (miles de pedidos al mes) responden en milisegundos y no muestran datos viejos, como lo haría una vista materializada entre refrescos. Pasar un reporte a vista materializada refrescada por Vercel Cron cuando su consulta supere ~1 s en producción. **Pendiente:** métricas de la tienda (conversión, abandono, aprobación de pagos), costo real del envío y comisión de la pasarela en el margen, rotación y días de inventario, devoluciones por motivo, clientes (recompra, CLV) y exportación a CSV/Excel.
