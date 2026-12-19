# 13 — Inventario y almacenes

Módulo `inventory` del **ERP** (fuente de verdad del stock). El e-commerce solo ve una **proyección** de disponibilidad (doc 01 §6).

> Las partes tributarias (§10, §11) resumen la investigación de noviembre de 2026 y **deben validarse con el contador**.

---

## 1. Principios

1. **El stock no se edita: se mueve.** Cada cambio de cantidad es un **movimiento** inmutable (ledger). El saldo es la suma de movimientos. Si algo está mal, se corrige con otro movimiento (reverso o ajuste), nunca editando o borrando.
2. **Todo movimiento tiene un documento de origen**: recepción de compra, despacho de venta, transferencia, ajuste por conteo, devolución. Sin documento no hay movimiento.
3. **Un almacén es un caso particular de varios.** Diseñar desde el inicio con la dimensión almacén (y ubicación) aunque al principio exista uno solo, con valores por defecto. Pasar de 1 a N almacenes no debe requerir migraciones.
4. **Cantidad y valor van juntos.** Cada movimiento lleva su costo; el valor del inventario se obtiene igual que la cantidad.
5. **Stock negativo prohibido.** Rompe el costo promedio, oculta errores y genera ventas sin respaldo. Restricción en la BD.
6. **El sistema y el físico se reconcilian con conteos**, no con ediciones.

---

## 2. Las cantidades de un SKU

Un número de "stock" no alcanza. Por cada SKU y almacén:

| Cantidad | Significado | Ejemplo |
|----------|-------------|---------|
| **Físico** (`onHand`) | Unidades presentes en el almacén | 50 |
| **Reservado** (`reserved`) | Comprometidas con pedidos aún no despachados | 8 |
| **Bloqueado** (`blocked`) | En cuarentena, inspección, dañadas, vencidas | 3 |
| **Disponible** (`available`) | `onHand − reserved − blocked` | 39 |
| **Por llegar** (`incoming`) | En órdenes de compra confirmadas no recibidas | 100 (llega el 15/12) |
| **En tránsito** (`inTransit`) | Transferencias entre almacenes ya despachadas, no recibidas | 10 |
| **Disponible para prometer** (ATP) | Disponible + por llegar dentro de un horizonte | Para preventas y fechas de entrega |
| **Disponible para vender online** | Σ disponible de los almacenes habilitados para e-commerce − colchón del canal | Lo que ve la tienda |

Modelado recomendado: el stock se guarda por **combinación** (SKU, almacén, ubicación, lote, **estado**), donde el estado es `available`, `quarantine`, `damaged`, `expired`… El "bloqueado" no es una columna aparte, sino stock en un estado no vendible. El reservado se guarda aparte porque no es un lugar físico sino un compromiso.

---

## 3. Estructura física

```
Empresa (RUC)
 └─ Establecimiento SUNAT (domicilio fiscal o anexo declarado en el RUC)
     └─ Almacén (Warehouse)          ej. "Almacén Central Ate", "Tienda Miraflores"
         └─ Zona                     ej. recepción, almacenaje, despacho, cuarentena
             └─ Ubicación (Location / bin)   ej. A-03-2-B (pasillo-rack-nivel-posición)
```

### 3.1 Tipos de almacén
| Tipo | Uso |
|------|-----|
| **Central / centro de distribución** | Almacenaje principal, despacha e-commerce |
| **Tienda** | Vende al público; puede despachar online (*ship-from-store*) o servir de punto de recojo |
| **Virtual de tránsito** | Contiene lo que viaja entre almacenes (transferencias) |
| **Virtual de devoluciones / cuarentena** | Lo devuelto antes de inspeccionar |
| **Consignación / de terceros** | Mercadería en almacén de un operador logístico o de un proveedor |

### 3.2 Ubicaciones
- Cada almacén tiene una ubicación **por defecto** (`GENERAL`). Con un solo almacén y sin ubicaciones detalladas, todo va ahí y el sistema funciona igual.
- Tipos: `receiving` (recepción), `storage`, `picking`, `shipping` (despacho), `quarantine`, `transit`.
- Ubicaciones detalladas mejoran el picking (ruta, velocidad) pero exigen disciplina: activarlas cuando el almacén crece.

---

## 4. Movimientos (ledger)

### 4.1 Datos de un movimiento
| Campo | Descripción |
|-------|-------------|
| SKU, almacén, ubicación, lote/serie | Dónde |
| Cantidad | Siempre positiva, con **dirección** (`in`/`out`), en **unidad base** |
| Estado origen → destino | Ej. `quarantine → available` |
| Tipo de movimiento | Ver §4.2 |
| Costo unitario y total | Al costo vigente o al de la compra |
| Documento de origen | Tipo + id (recepción, despacho, ajuste…) + serie/número del comprobante si aplica |
| Motivo | Catálogo (merma, desmedro, error de conteo…) |
| Usuario, fecha del hecho (`occurredAt`), fecha de registro (`createdAt`) | Auditoría |
| Tipo de operación SUNAT | Para el kardex (§11) |

### 4.2 Tipos de movimiento
| Tipo | Dirección | Documento |
|------|-----------|-----------|
| Saldo inicial | Entrada | Inventario inicial |
| Recepción de compra | Entrada | Recepción (`GoodsReceipt`) contra orden de compra |
| Despacho de venta | Salida | Envío (`Shipment`) |
| Devolución de cliente | Entrada (a cuarentena) | Recepción de devolución |
| Devolución a proveedor | Salida | Nota de devolución |
| Transferencia — salida | Salida (a tránsito) | Orden de transferencia |
| Transferencia — entrada | Entrada | Recepción de transferencia |
| Cambio de estado | Interno | Inspección (cuarentena → disponible / dañado) |
| Reubicación | Interno | Movimiento entre ubicaciones del mismo almacén |
| Ajuste por conteo (+/−) | Entrada / salida | Conteo aprobado |
| Merma | Salida | Ajuste con informe |
| Desmedro / destrucción | Salida | Ajuste con acta |
| Robo / pérdida | Salida | Ajuste con denuncia |
| Consumo interno / muestras | Salida | Ajuste (ojo: puede ser **retiro de bienes** gravado con IGV) |
| Ensamble de kit | Salida de componentes + entrada del kit | Orden de ensamble |
| Revaloración de costo | Solo valor (cantidad 0) | Ajuste de costo (costos de importación que llegan después) |

### 4.3 Saldos materializados
Sumar millones de movimientos en cada consulta no escala. Se mantiene una tabla de **saldos** actualizada **en la misma transacción** que inserta el movimiento:
```
INSERT stock_movement (...)
UPDATE stock_balance SET quantity = quantity ± q, version = version + 1
  WHERE sku = … AND warehouse = … AND location = … AND lot = … AND status = …
```
Un job de verificación compara periódicamente `Σ movimientos = saldo` y alerta ante diferencias.

---

## 5. Concurrencia (no vender lo que no hay)

El caso crítico: 20 personas compran la última unidad a la vez.

- **Decremento condicional atómico**: `UPDATE … SET reserved = reserved + q WHERE onHand − reserved − blocked >= q`. Si actualiza 0 filas → no hay stock. Sin lecturas previas que puedan quedar viejas.
- O **bloqueo de fila** (`SELECT … FOR UPDATE`) dentro de una transacción corta, **siempre en el mismo orden** (por id de SKU) para evitar *deadlocks* cuando un pedido tiene varios SKUs.
- Restricción `CHECK (quantity >= 0)` en la BD como última defensa.
- Transacciones cortas: nada de llamadas HTTP dentro de una transacción de stock.

---

## 6. Reservas

```
           checkout                 pago aprobado           asignación              despacho
soft ──────────────► reserved ───────────────► confirmed ────────────► allocated ─────────► consumed
  │ (15 min)            │                          │                      │
  └──► expired          └──► released (cancelado / pago fallido / expira) ┘
```

- **Reserva de red** (al iniciar el pago): sobre el disponible total del canal, sin elegir almacén todavía. Expira a los 15 min (decisión doc 12 §6). Se crea por **llamada síncrona** del e-commerce a la API del ERP antes de cobrar (doc 17 §3.4), idempotente por pedido.
- **Asignación a almacén** (al confirmarse el pago): el motor de abastecimiento (§7.1) elige de qué almacén sale cada línea; la reserva pasa a ese almacén.
- **Consumo**: al despachar, se genera el movimiento de salida y la reserva se cierra.
- **Liberación**: cancelación, pago fallido o expiración (job que barre reservas vencidas).
- Cada reserva guarda: SKU, cantidad, almacén (nullable hasta asignar), pedido/línea, estado, `expiresAt`.

---

## 7. Varios almacenes

### 7.1 Abastecimiento de pedidos (order sourcing / routing)
Decidir **desde qué almacén** se despacha cada línea. Reglas en orden:

1. **Elegibilidad**: almacén activo, habilita e-commerce, cubre la zona del cliente (Ubigeo), tiene el método de envío elegido.
2. **Pedido completo desde un solo almacén** si es posible (evita envíos divididos y duplica costo de envío).
3. **Cercanía** al cliente (zona de envío más barata / más rápida).
4. **Prioridad** configurada del almacén.
5. **Balance**: preferir el que tiene más stock (evita agotar una tienda).
6. Si nada cubre todo: **dividir** el pedido entre almacenes (envíos parciales) o esperar stock (backorder), según configuración.

Para el MVP con un almacén: la regla 1 basta, pero el motor existe y se prueba con varios.

> **Implementado (fase 3):** `planAllocation` (dominio de `inventory`) con las reglas 1, 2, 3 y 4: elegibles = activos con `sellsOnline` (la cobertura por zona y método queda para cuando haya varios almacenes reales), todo el pedido desde uno si alguno lo cubre, cercanía por coincidencia de Ubigeo (distrito > provincia > departamento), prioridad (mayor primero) y código. Si ninguno cubre todo, cada línea sale del mejor que la cubra **entera** (una línea no se parte) y lo que no cabe queda pendiente (backorder) hasta que `sales` reintente. Disponible del almacén = físico − bloqueado − reservado (el colchón solo aplica a lo que se muestra online). La regla 5 (balance) no se aplica aún.

### 7.2 Stock por canal
- Flag por almacén: `sellsOnline`.
- **Colchón** (*buffer*) por canal: guardar 1–2 unidades por SKU en tiendas físicas para no vender online algo que ya se llevó un cliente presencial (el stock de tienda se desactualiza más rápido).
- Disponible online = Σ (disponible de almacenes `sellsOnline`) − colchón.

### 7.3 Transferencias entre almacenes
```
draft ──► approved ──► picking ──► shipped ──────────────► received ──► closed
                                    │  stock sale de A y              │  entra a B (recepción parcial,
                                    │  pasa a "en tránsito"           │  diferencias → ajuste o reclamo
                                    ▼                                 ▼  al transportista)
```
- El stock **nunca desaparece**: mientras viaja está en la ubicación virtual de tránsito.
- Si las cantidades recibidas difieren de las enviadas, la diferencia queda registrada y se resuelve con un ajuste justificado.
- Traslado entre establecimientos de la misma empresa: en Perú requiere **guía de remisión** (motivo "traslado entre establecimientos de la misma empresa"); los almacenes deben estar declarados como establecimientos anexos en el RUC. Validar con el contador.

### 7.4 Otras operaciones multialmacén
- **Recojo en tienda** (click & collect): el pedido se asigna a la tienda elegida; se reserva allí.
- **Despacho desde tienda** (ship-from-store): la tienda actúa como almacén de e-commerce.
- **Reposición entre almacenes**: sugerencias de transferencia cuando un almacén baja de su mínimo y otro tiene exceso.

---

## 8. Lotes, series y vencimientos

Configurable por producto (`trackingType`: `none` | `lot` | `serial`):

| Seguimiento | Para | Reglas |
|-------------|------|--------|
| **Lote** | Alimentos, cosméticos, químicos | Lote + fecha de fabricación + **vencimiento**. Salidas por **FEFO** (primero en vencer, primero en salir). Bloqueo automático al vencer. Trazabilidad para retiros del mercado |
| **Serie** | Electrónica, equipos | Cada unidad tiene un número de serie único, capturado al recibir y al despachar. Garantía por serie |
| **Ninguno** | Ropa, accesorios | Solo cantidades |

Productos con vencimiento: `shelfLifeDays`, **vida útil mínima al despachar** (no enviar algo que vence en 3 días), alertas de próximos a vencer.

---

## 9. Unidades de medida y kits

- **Unidad base** por SKU (unidad, kg, litro). El stock **siempre** se guarda en la unidad base.
- **Unidades de compra/venta** con factor de conversión (caja × 12 = 12 unidades). La conversión ocurre en el documento, no en el saldo.
- Código de unidad de medida del catálogo SUNAT para comprobantes y kardex.

Kits / packs:
| Tipo | Stock | Al vender |
|------|-------|-----------|
| **Kit virtual** (recomendado para el MVP) | Calculado: mínimo de (stock componente / cantidad requerida) | Se descuentan los **componentes** |
| **Kit ensamblado** | Propio (se arma antes) | Se descuenta el kit; el ensamble consumió los componentes. Costo = Σ costo de componentes |

---

## 10. Valoración (costeo)

### 10.1 Métodos permitidos en Perú
La Ley del Impuesto a la Renta (art. 62) permite valuar existencias al costo de adquisición o producción con métodos como **PEPS** (primeras entradas, primeras salidas) y **promedio** (diario, mensual o anual, ponderado o móvil), entre otros (identificación específica, etc.), aplicados **de forma uniforme** de un ejercicio a otro. **Cambiar de método requiere autorización de SUNAT**. UEPS (LIFO) no está entre los métodos de la lista.

### 10.2 Recomendación: promedio ponderado móvil
Simple, aceptado, sin capas de costo. Se recalcula con cada entrada:
```
Saldo: 40 u. a S/ 10.00  (valor S/ 400.00)
Entrada: 60 u. a S/ 12.50 (valor S/ 750.00)
Nuevo promedio = (400.00 + 750.00) / (40 + 60) = S/ 11.50
Las salidas posteriores se valúan a S/ 11.50 hasta la próxima entrada.
```
| Caso | Costo que se usa |
|------|------------------|
| Recepción de compra | Costo de la orden de compra (sin IGV) |
| Venta / salida | Promedio vigente → se congela en la línea de venta (`unitCostAtSale`, doc 11) |
| Devolución de cliente | El **mismo costo con que salió** (`unitCostAtSale`), no el promedio actual |
| Devolución a proveedor | Costo de compra original |
| Ajuste positivo por conteo | Promedio vigente |
| Costos de importación posteriores (flete, seguro, aranceles) | **Revaloración**: movimiento de solo valor que sube el costo de las unidades aún en stock |

**PEPS** queda como alternativa si el contador lo prefiere: exige **capas de costo** (`cost_layers`: cantidad restante y costo de cada entrada). Diseñar `stock_movements` con costo por movimiento permite cualquiera de los dos.

Los costos se registran **sin IGV** (el IGV de compras es crédito fiscal).

### 10.3 ¿Costo por almacén o por empresa?
Lo más simple: **promedio por SKU a nivel empresa**. Como cada movimiento guarda almacén y costo, el kardex puede emitirse por establecimiento. Validar con el contador.

---

## 11. Registros de inventario (kardex SUNAT)

- SUNAT regula el **Registro de Inventario Permanente en Unidades Físicas** y el **Registro de Inventario Permanente Valorizado** (RS 234-2006/SUNAT y modificatorias). La obligación depende de los **ingresos brutos anuales en UIT** (las fuentes mencionan tramos de 500 y 1 500 UIT; confirmar el tramo vigente con el contador).
- Aunque al inicio no sea obligatorio, **guardar desde el primer día** los datos que el registro exige; reconstruirlos después es casi imposible:
  - Establecimiento, código de existencia, **tipo de existencia** (mercadería, producto terminado…), descripción, **unidad de medida** (catálogo SUNAT), método de valuación.
  - Por movimiento: fecha, **tipo de documento**, serie y número, **tipo de operación** (catálogo SUNAT: venta, compra, transferencia, devolución, merma…), entradas/salidas/saldo en cantidad, costo unitario y costo total.
- El kardex es entonces un **reporte** sobre `stock_movements`, no una tabla aparte.
- Además, al **cierre de cada ejercicio** se realiza un **inventario físico** general (§12).

---

## 12. Conteos

### 12.1 Inventario general
Conteo de todo, normalmente al cierre del año. Opciones: congelar movimientos durante el conteo, o tomar una **foto** (snapshot) de lo esperado al iniciar y ajustar por los movimientos ocurridos durante el conteo.

### 12.2 Conteo cíclico (recomendado todo el año)
Contar un subconjunto cada semana según **clasificación ABC**:
| Clase | Criterio (por valor de consumo anual) | Frecuencia |
|-------|---------------------------------------|------------|
| A | ~20 % de SKUs que suman ~80 % del valor | Mensual |
| B | ~30 % de SKUs, ~15 % del valor | Trimestral |
| C | ~50 % de SKUs, ~5 % del valor | Semestral |

Reglas:
- **Conteo ciego**: quien cuenta no ve la cantidad del sistema.
- Diferencia mayor a un umbral → **reconteo** por otra persona.
- Ajuste **aprobado por un supervisor** (rol distinto de quien contó), con motivo.
- Métrica: **exactitud de inventario** (IRA) = ubicaciones/SKUs sin diferencia / contados. Meta > 97 %.

Estados del conteo: `planned` → `counting` → `review` (diferencias, reconteos) → `approved` (genera ajustes) / `cancelled`.

---

## 13. Mermas, desmedros y pérdidas (Perú)

| Concepto | Qué es | Sustento para deducir (resumen — validar) |
|----------|--------|-------------------------------------------|
| **Merma** | Pérdida física en cantidad, peso o volumen, propia de la naturaleza del bien o del proceso | **Informe técnico** de un profesional independiente y colegiado, si SUNAT lo requiere |
| **Desmedro** | Pérdida cualitativa e irrecuperable (vencido, dañado, obsoleto) | **Destrucción ante notario** (o juez de paz) con **comunicación previa a SUNAT** (RS 237-2023/SUNAT regula la comunicación). Para montos acumulados en el año de hasta **10 UIT**, SUNAT acepta un informe en lugar del acta |
| **Robo / hurto** | Pérdida por delito | Denuncia policial y documentación (confirmar requisitos) |
| **Consumo interno / muestras / regalos** | Salida sin venta | Puede constituir **retiro de bienes** gravado con IGV (ver doc 10 §1.4) |

Diseño:
- Lo dañado o vencido pasa primero a estado `damaged`/`expired` (sigue en el inventario, bloqueado) hasta decidir su destino.
- El ajuste de salida exige **motivo** y permite **adjuntar** el informe técnico, el acta notarial o la denuncia.
- Reporte anual de mermas y desmedros por motivo y valor (para el contador y para controlar el umbral de 10 UIT).

> **Implementado (fase 4, `reports`):** `GET /reports/losses?year=` suma las salidas contabilizadas de los documentos `shrinkage` (merma), `damage` (desmedro), `theft` y `internal_consumption` del año (fechas de Lima) a su costo, y compara los desmedros con **10 UIT** (UIT vigente el 1 de enero, de `tax_parameter` `uit`): por encima, `notaryRequired`. `GET /reports/dead-stock?days=` (30–730, por defecto 90) lista lo que tiene stock, entró antes del corte y no se vendió desde entonces, por valor; `GET /reports/inventory-valuation` da la valorización por categoría (actual o al cierre de un día, con el saldo y el promedio del último movimiento) o por almacén (actual). El kardex es `GET /inventory/movements`. **Pendiente:** sobrestock, próximos a vencer, clasificación ABC, los formatos 12.1/13.1 del registro de inventario permanente y la comunicación a SUNAT.

---

## 14. Reposición y planificación

| Concepto | Fórmula / regla |
|----------|----------------|
| **Punto de reorden** (ROP) | demanda diaria promedio × tiempo de entrega del proveedor (días) + stock de seguridad |
| **Stock de seguridad** | Z × desviación estándar de la demanda diaria × √(tiempo de entrega). Z = 1.65 para 95 % de nivel de servicio |
| **Mínimo / máximo** | Al bajar del mínimo, pedir hasta el máximo |
| **Lote económico** (EOQ, opcional) | √(2 × demanda anual × costo por pedido / costo de mantener una unidad al año) |
| **Días de cobertura** | stock disponible / demanda diaria promedio |

- Parámetros por **SKU × almacén** (`stock_policies`).
- **Sugerencia de compra**: SKUs bajo el punto de reorden, considerando lo que ya está por llegar, agrupados por proveedor → borrador de orden de compra.
- Reportes: stock bajo, **sin movimiento** (inventario muerto > 90/180 días), sobrestock, próximos a vencer, clasificación ABC.
- Preventa / backorder: vender contra lo que está por llegar con fecha comprometida (ATP), solo si el producto lo permite.

---

## 15. Compras y recepción (relación con `purchasing`)

```
Orden de compra (aprobada) ──► "por llegar" ──► Recepción (parcial / total)
     │                                              │  inspección de calidad → disponible o cuarentena
     │                                              │  diferencias: faltantes, sobrantes, dañados
     ▼                                              ▼
Factura del proveedor ─────── conciliación de 3 vías: OC ↔ recepción ↔ factura ───► cuenta por pagar
```
- Recepción contra OC: cantidades recibidas, lote/serie/vencimiento, costo (de la OC).
- Sobrantes por encima de la tolerancia requieren aprobación.
- Devolución a proveedor como documento propio.

---

## 16. Flujo completo de un pedido e-commerce

```
1. Checkout            → reserva de red síncrona antes de cobrar (15 min)          [ERP: stock_reservations]
2. OrderPaid           → reserva confirmada → abastecimiento asigna almacén(es)
3. Preparación         → picking por ubicación (FEFO si hay lotes) → packing
4. Despacho            → movimiento de salida al costo promedio, reserva consumida,
                          unitCostAtSale guardado, ShipmentDispatched, StockUpdated
                          (✅ implementado salvo ShipmentDispatched, que llega con `shipping`)
5. Devolución          → entrada a cuarentena al costo de salida → inspección →
                          disponible (vuelve a vender) o dañado (desmedro / proveedor)
```

Proyección al e-commerce: tras cada cambio relevante se publica `StockUpdated` (SKU, disponible online, `version`). Agrupar cambios masivos (una recepción de 500 SKUs) en lotes. El e-commerce ignora eventos con `version` menor a la que ya tiene.

---

## 17. Modelo de datos (erp_db)

| Tabla | Contenido clave |
|-------|-----------------|
| `establishments` | Código de establecimiento SUNAT, dirección, Ubigeo |
| `warehouses` | Código, nombre, tipo, establecimiento, `sellsOnline`, prioridad, zonas que cubre, activo |
| `locations` | Almacén, código, tipo (`receiving/storage/picking/shipping/quarantine/transit`), `isDefault` |
| `variants` (de `products`) | `trackingType`, unidad base, `shelfLifeDays`, tipo de existencia SUNAT |
| `uom_conversions` | Unidades de compra/venta y factor |
| `lots` | SKU, número de lote, fabricación, vencimiento |
| `serial_numbers` | SKU, serie (única), estado, ubicación actual |
| `stock_balances` | (SKU, almacén, ubicación, lote, estado) **únicos**, cantidad `CHECK >= 0`, `version` |
| `stock_valuation` | Por SKU: costo promedio vigente, cantidad y valor total, `version` |
| `inventory_documents` | Cabecera de todo documento que mueve stock: tipo, número, estado, almacén, referencia externa, motivo, adjuntos, aprobado por |
| `stock_movements` | Ledger: documento, SKU, almacén, ubicación, lote/serie, dirección, cantidad, estado origen/destino, costo unitario/total, tipo de operación SUNAT, `occurredAt` |
| `stock_reservations` | SKU, cantidad, almacén (nullable), pedido/línea, estado, `expiresAt` |
| `transfer_orders`, `transfer_order_lines` | Origen, destino, cantidades enviadas/recibidas, guía de remisión |
| `stock_counts`, `stock_count_lines` | Alcance, cantidad esperada (snapshot), contada, reconteo, diferencia, aprobación |
| `stock_policies` | SKU × almacén: mínimo, máximo, punto de reorden, stock de seguridad, clase ABC |
| `sourcing_rules` | Reglas y prioridades de abastecimiento |
| `cost_layers` | Solo si se usa PEPS |
| `kit_components` | Kit, componente, cantidad |

Índices clave: `stock_movements (sku, occurredAt)`, `(document_id)`, `(warehouse, occurredAt)`; `stock_reservations (status, expiresAt)`; índice único en `stock_balances` con lote nullable (usar `NULLS NOT DISTINCT` de PostgreSQL 15+ o lote "sin lote" explícito).

---

## 18. Decisiones (tomadas 2026-11-29)

| # | Tema | Decisión |
|---|------|---------------|
| 1 | Método de costeo | **Promedio ponderado móvil** a nivel empresa (validar con contador; luego no se cambia sin autorización de SUNAT) |
| 2 | Stock negativo | **Prohibido** (restricción en la BD) |
| 3 | Estructura | Almacén + ubicación desde el inicio, con ubicación `GENERAL` por defecto |
| 4 | Reservas | Reserva de red al iniciar el pago; asignación a almacén al confirmar el pago |
| 5 | Abastecimiento | Un solo almacén por pedido si es posible → cercanía → prioridad |
| 6 | Stock de tiendas online | Por almacén (`sellsOnline`) + colchón de 1–2 u. por SKU |
| 7 | Lotes y series | Soportados por configuración del producto; activar solo donde haga falta |
| 8 | Kits | Virtuales en el MVP |
| 9 | Conteos | Cíclicos por ABC, ciegos, con aprobación de supervisor |
| 10 | Kardex | Guardar todos los campos SUNAT desde el primer movimiento |

### Implementación (fase 3, 2026-12)

- Documentos de inventario: `initial_balance` (con costo, solo para SKUs sin movimientos en el almacén), `count_adjustment`, `shrinkage`, `damage`, `theft`, `internal_consumption` (piden aprobación con la política `inventory_adjustment` y se contabilizan al aprobarse; rechazados o retirados se anulan) y `status_change` (disponible ↔ cuarentena/dañado/vencido, sin aprobación). Un documento contabilizado o anulado ya no cambia y nada se borra (triggers).
- **Stock inicial por CSV** (`imports` del ERP, doc 17 §3.9): una fila por SKU, almacén, ubicación y estado con las unidades contadas y el costo unitario **sin IGV**; se simula fila por fila y, sin errores, se ejecuta como un documento `initial_balance` por almacén (varios si pasa de 500 líneas, sin partir un SKU), con el mismo caso de uso del alta manual. Las filas de un mismo SKU en un almacén se cargan o fallan juntas: una carga parcial dejaría el resto sin poder entrar como saldo inicial.
- Tipo de operación SUNAT por documento: saldo inicial `16`, merma `13`, desmedro `14`, consumo interno `12`, robo y ajuste por conteo `99`. ⚠️ Validar con el contador.
- Valorización a nivel empresa en `stock_valuations` (cantidad y valor en céntimos; el promedio se deriva). La salida que deja el saldo en cero se lleva todo el valor (sin residuos de redondeo).
- Disponible online = Σ por almacén activo con `sellsOnline` de (físico − bloqueado − reservado − colchón), menos las reservas de red; estado `low_stock` con 5 u. o menos.

## Fuentes consultadas (noviembre 2026)

- SUNAT — [RS 234-2006/SUNAT, libros y registros vinculados a asuntos tributarios](https://www.sunat.gob.pe/legislacion/superin/2006/234.htm)
- SUNAT — [Anexo RS 042-2018 (estructura de registros de inventario)](https://www.sunat.gob.pe/legislacion/superin/2018/anexo-042-2018.pdf)
- SUNAT — [Ley del Impuesto a la Renta, capítulo de valuación de existencias](https://www.sunat.gob.pe/legislacion/renta/ley/capix.pdf)
- SUNAT — [Oficio 084-2012 sobre cambio de método de valuación](https://www.sunat.gob.pe/legislacion/oficios/2012/informe-oficios/c084-2012.pdf)
- SUNAT Orientación — [Costo de ventas](https://orientacion.sunat.gob.pe/node/2027)
- SUNAT — [RS 237-2023/SUNAT, comunicación de destrucción de existencias](https://emprender.sunat.gob.pe/sites/default/files/inline-files/237-2023-SUNAT.pdf)
- LP Derecho — [Pérdidas de mercadería y existencias: cómo acreditar su deducción ante SUNAT](https://lpderecho.pe/perdidas-de-mercaderia-y-existencias-como-acreditar-su-deduccion-ante-sunat/)
- La Cámara — [Destrucción de existencias y desmedros](https://lacamara.pe/destruccion-de-existencias-y-desmedros/?print=pdf)
