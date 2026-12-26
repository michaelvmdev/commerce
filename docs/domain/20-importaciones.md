# 20. Importaciones (comercio exterior)

Compra de mercadería a un proveedor del exterior: la orden de compra en dólares con su **incoterm**, la factura comercial del proveedor (sin XML de SUNAT), la **DAM** con sus tributos pagados en el banco, el flete, el seguro y el agente de aduanas, y la **liquidación de importación** que reparte esos gastos en el costo de los productos (costo puesto en almacén). Vive en el ERP (módulo `customs`); fase 6 del roadmap (doc 12 §5). Amplía doc 14 §12.2 y doc 13 §4.2 y §10.2.

## 1. Principios

- **La mercadería entra al recibirla** (doc 14 §5): la recepción contra la OC importada entra al stock al costo de la OC en soles (precio × tipo de cambio de la OC), como cualquier compra. Así se puede vender en cuanto llega.
- **Los gastos de la importación suben el costo después**, con un documento de inventario **`cost_revaluation`** de solo valor (doc 13 §4.2): no mueve unidades, solo sube el valor de la valorización y, con él, el costo promedio. Lo que ya se vendió de esa importación no puede subir de costo: su parte va directo al **costo de ventas**.
- **Sin gastos estimados**: cada gasto de la liquidación sale de un documento real, una factura de proveedor registrada en `payables` o la DAM. Un gasto que llega después de liquidar va en una **liquidación complementaria** del mismo expediente.
- **Los tributos que dan crédito no son costo**: el IGV y el IPM de la DAM son crédito fiscal y la percepción es un anticipo del IGV; solo los derechos (ad valorem), el ISC, la tasa de despacho y otros cargos de la DAM suben el costo.
- **Todo se paga por tesorería o se concilia con el banco**: la factura del proveedor extranjero es una cuenta por pagar en dólares que paga un lote con control dual (doc 14 §8) y el pago de la DAM se cruza con el extracto, como las detracciones (doc 14 §8.5).

## 2. Expediente de importación

- **Expediente** (`import_files`, `IMP-000001`): proveedor, una o más **órdenes de compra** de bienes de ese proveedor hacia un mismo almacén (una OC está en un solo expediente), incoterm (copiado de la OC si no se indica), medio de transporte (`sea`, `air`, `land`, `courier`), documento de transporte (BL, AWB o guía del courier), país de origen, fecha estimada de llegada y notas.
- **Estados**: `open` → `liquidated` (ya tiene una liquidación; acepta gastos y liquidaciones complementarias) y `cancelled` (solo sin liquidaciones ni DAM pagada; libera sus OC).
- **Incoterm** en la OC (`EXW`, `FCA`, `FAS`, `FOB`, `CFR`, `CIF`, `CPT`, `CIP`, `DAP`, `DPU`, `DDP`; Incoterms 2020). Indica qué gastos ya vienen en el precio: con `CIF` el proveedor paga flete y seguro y no se agregan; con `EXW` o `FOB`, sí.

## 3. Factura del proveedor extranjero

- No es un comprobante electrónico peruano: se **registra a mano** en `payables` como comprobante del exterior (`non_domiciled`, código **91**; ⚠️ validar con el contador frente a «00 Otros»), sin IGV, en PEN o USD, con el número del proveedor.
- Con OC pasa por el **match de 3 vías** como cualquier factura (doc 14 §6.4); sin OC (p. ej., un flete internacional facturado desde el exterior) es un gasto que se aprueba.
- Crea su cuenta por pagar: al contado o con una cuota al vencimiento. Se paga con los lotes de tesorería al proveedor con cuenta verificada.
- Las facturas de gastos de importación (flete, seguro, agente, almacén aduanero, transporte local) llevan una **categoría de gasto** de importación, mapeada a la cuenta **609** «Costos vinculados con las compras» (⚠️ validar con el contador). La categoría también se puede indicar en las facturas con XML.

## 4. DAM (declaración aduanera de mercancías)

- **DAM** (`customs_declarations`): número `aaa-AAAA-rr-nnnnnn` (aduana, año, régimen —10 importación para el consumo— y correlativo), fecha de numeración, agente de aduanas (proveedor, opcional), tipo de cambio de la DAM, valores FOB, flete y seguro en dólares (informativos; CIF = su suma) y los **tributos en soles**: derechos ad valorem, ISC, IGV, IPM, percepción del IGV, tasa de despacho y otros. Total = suma de los tributos.
- Al registrarla agrega al expediente el gasto **«Derechos y tasas de la DAM»** = ad valorem + ISC + tasa + otros (si es mayor que cero), repartido por valor.
- **Pago** (`registered` → `paid`): fecha, cuenta bancaria de la empresa en soles (no la de detracciones) y número de operación. Una vez pagada, la DAM no cambia; antes se puede borrar si su gasto no se liquidó.
- **Conciliación bancaria**: el pago se cruza con la línea del extracto como un tipo nuevo, `customs_declaration` (egreso en soles, por número de operación o de DAM, o por monto en una ventana de 5 días).
- ⚠️ Tasas (ad valorem 0/6/11 %, IGV 16 % + IPM 2 %, percepción 3,5/5/10 %, tasa de despacho en % de la UIT) y su base se toman de la DAM ya liquidada por SUNAT: el ERP no las calcula.

## 5. Liquidación de importación

- **Gastos del expediente** (`import_costs`): concepto (`freight`, `insurance`, `customs_duties`, `customs_agent`, `storage`, `local_transport`, `other`), descripción, origen (factura de proveedor o DAM), monto **sin IGV** en la moneda del documento y su equivalente en soles (con el tipo de cambio de la factura) y **base de reparto**: `value` (valor de lo recibido en soles, la de siempre), `weight` (peso del SKU × unidades) o `quantity` (unidades). Lo tomado de una factura no supera su base imponible más lo no gravado, sumando todos los expedientes. Un gasto no liquidado se puede quitar; uno liquidado, no.
- **Liquidar** exige todas las OC del expediente `received` o `closed_short` (lo recibido ya no cambia) y al menos un gasto sin liquidar. Por cada gasto:
  - **reparto** entre los SKUs recibidos según su base, por resto mayor (la suma cuadra al céntimo); con peso, todos los SKUs deben tener peso;
  - el **costo agregado** de cada SKU va en una línea del documento `cost_revaluation` con las unidades recibidas en el expediente.
- **Revaloración** (en la misma transacción): a cada SKU, la parte de las unidades que siguen en stock en la empresa (`min(existencias, unidades del expediente) ÷ unidades del expediente`) sube su valorización; el resto es **costo de ventas** de lo ya vendido. Al promedio ponderado, todas las unidades en stock del SKU absorben el aumento.
- La liquidación (`import_liquidations`, `LIQ-000001`) es inmutable: total, a inventario, a costo de ventas, y por SKU las unidades, la base y lo asignado de cada gasto. El expediente pasa a `liquidated`.

## 6. Contabilidad (⚠️ validar con el contador)

| Hecho | Asiento |
|-------|---------|
| Factura del proveedor extranjero (mercadería) | 6011 Compras de mercaderías / 4212 Facturas por pagar (con tercero) |
| Factura de flete, seguro, agente… | 6091x Costos vinculados / 40111 IGV (si lo tiene) / 4212 |
| Recepción | 2011 Mercaderías / 6111 Variación de existencias (al costo de la OC) |
| Pago de la DAM conciliado con el banco | 60913 Derechos aduaneros (ad valorem, ISC, tasa y otros) + 40111 IGV (IGV + IPM) + 40113 IGV — percepciones / 104x Banco |
| Liquidación (`cost_revaluation`) | 2011 Mercaderías (lo que sigue en stock) + 6911 Costo de ventas (lo ya vendido) / 6111 Variación de existencias |

La liquidación del IGV del mes (`reports`) suma el IGV y el IPM de las DAM pagadas como crédito fiscal y muestra las percepciones aparte.

## 7. Fuera de alcance por ahora

- Calcular los tributos de la DAM, consultar su estado en SUNAT y la declaración simplificada (DS) del courier como documento aparte.
- IGV de no domiciliados por servicios del exterior (doc 14 §12.1) y retenciones de renta.
- Revaloración negativa (una nota de crédito o factura anulada después de liquidar) y la diferencia de cambio entre la OC y la DAM.
- Prorratear gastos de un expediente entre varios almacenes, lotes y fechas de vencimiento, y la carta de crédito o el financiamiento de la importación.

## 8. Decisiones (tomadas 2026-12-26)

1. **Costeo**: la recepción entra al costo de la OC y la liquidación revaloriza después (`cost_revaluation`); lo ya vendido va al costo de ventas. Los gastos tardíos van en liquidaciones complementarias.
2. **Factura del exterior**: registro manual en `payables` (tipo 91), sin XML, en PEN o USD, con cuenta por pagar que paga tesorería.
3. **DAM**: pago registrado y **conciliado con el banco** (tipo `customs_declaration`), y contabilizado al conciliarse: IGV, IPM y percepción como crédito y los derechos como costo.
4. **Prorrateo**: cada gasto elige su base (valor, peso o cantidad).

## 9. Implementación (fase 6, 2026-12-26)

Módulo `customs` de `back-erp` (detalle en su `CLAUDE.md`, sección «Importaciones de mercadería»), con cambios en `purchasing`, `payables`, `inventory`, `treasury`, `accounting`, `reports` y `alerts`. Puntos que precisan lo anterior:

- **Incoterm en la OC**: la orden de compra guarda su incoterm (`EXW`, `FCA`, `FAS`, `FOB`, `CFR`, `CIF`, `CPT`, `CIP`, `DAP`, `DPU`, `DDP`); el expediente toma el de sus OC si todas tienen el mismo.
- **Expediente** (`IMP-000001`): de un proveedor del exterior activo, con 1 a 20 OC del mismo proveedor y almacén que estén aprobadas, enviadas, recibidas en parte o del todo (o cerradas con faltante), cada OC en un solo expediente. Las OC se cambian solo antes de la primera liquidación. Se anula solo sin liquidaciones ni DAM pagada, y libera sus OC.
- **DAM**: número `AAA-AAAA-RR-NNNNNN` único; sus derechos (ad valorem, ISC, tasa de despacho y otros) entran como un gasto del expediente con base **valor**. El pago exige una cuenta de la empresa activa en soles (no de detracciones), fecha entre la numeración y hoy y número de operación; una DAM pagada no se borra ni cambia. Se concilia con la línea del extracto como un pago a proveedor (misma cuenta, ventana de 5 días, por número de operación o de DAM).
- **Factura del exterior**: `POST /payables/invoices/foreign` con el número del proveedor (serie `EXT`), sin IGV (⚠️ afectación 40 a validar con el contador), al contado o al crédito con una cuota. Pasa por el mismo match de 3 vías, cuenta por pagar y aprobación; sin OC es un gasto con su **categoría** (`import_freight`, `import_insurance`, `import_customs_agent`, `import_other` → 6091x).
- **Gastos**: se toman de facturas de proveedor vigentes (no rechazadas) por su base sin IGV, hasta lo que queda de la factura sumando todos los expedientes; en dólares se convierten al tipo de cambio de la factura.
- **Liquidación** (`LIQ-000001`): exige todas las OC recibidas o cerradas; reparte los gastos sin liquidar por SKU con su base (valor recibido al costo de la OC, peso × unidades o unidades) por **resto mayor**, y contabiliza un documento `cost_revaluation` (sin unidades, sin tipo SUNAT) que sube el valor de las unidades que siguen en stock en la empresa (hasta las recibidas): por SKU, gasto × mín(existencias, recibido) ÷ recibido; el resto va al **costo de ventas**. Una segunda liquidación toma los gastos que llegaron después.
- **Asientos**: la revaloración (regla `inventory-cost-revaluation`: 2011 y 6911 contra 6111) y la DAM conciliada (regla `customs-declaration`: derechos a 60913, IGV + IPM a 40111, percepción a 40113, contra el banco). ⚠️ Cuentas a validar con el contador.
- **IGV del periodo**: el reporte suma las DAM pagadas en el mes como crédito (fila `DAM`) y muestra aparte sus percepciones.
- **Aviso** `customs.pending_liquidation`: expedientes con todo recibido y gastos sin liquidar.
