# 15 — Ventas y cobranzas en el ERP

Ciclo de **pedido a cobro** (*Order-to-Cash*, O2C) visto desde el **ERP**: cómo se registran las ventas de todos los canales, cómo se facturan, cómo se convierte cada venta en dinero en el banco y cómo se controla lo que falta cobrar.

Complementa: doc 04 (pagos en la tienda), doc 05 (pedidos y envíos), doc 06 (postventa), doc 10 (comprobantes), doc 13 (inventario), doc 14 (tesorería compartida).

> ⚠️ Lo tributario (§5, §9, §11) resume la investigación de noviembre de 2026; **validar con el contador**. Tasas, montos y plazos se guardan como **configuración con vigencia**.

---

## 1. Canales de venta y cómo llegan al ERP

| Canal | Origen del pedido | Cobro | Comprobante | Fase |
|-------|-------------------|-------|-------------|------|
| **E-commerce (B2C)** | Evento `OrderPaid` desde back-ecommerce | Ya pagado con Culqi → el dinero lo tiene **Culqi** hasta liquidar | Boleta (o factura si el cliente dio RUC) | MVP |
| **Venta directa / B2B** | Pedido creado en el ERP por un vendedor (WhatsApp, teléfono, correo, empresas) | Contado (transferencia) o **crédito** con cuotas | Factura (casi siempre) | Fase 5 |
| Marketplaces (Mercado Libre, Falabella, Ripley…) | Integración futura | El marketplace liquida neto de comisión | Según el marketplace | Futuro |
| Tienda física (POS) | Futuro | Efectivo / POS / Yape | Boleta / factura | Futuro |

Principio: **todos los canales terminan en el mismo modelo** de pedido de venta, comprobante y cuenta por cobrar. Lo que cambia es **quién nos debe** el dinero: el cliente, Culqi o el marketplace.

---

## 2. Clientes en el ERP

- **B2C (e-commerce)**: el dueño de la cuenta del cliente es el e-commerce (doc 08). El ERP guarda solo lo necesario para facturar y reportar: un registro por **documento de identidad** (DNI/CE/RUC) creado o vinculado automáticamente desde los datos del pedido.
- **B2B (comerciales)**: maestro propio del ERP:
  - RUC (validado activo/habido), razón social, dirección fiscal, contactos (compras, pagos).
  - **Lista de precios** y descuentos acordados (doc 01 §5.2).
  - **Condiciones de pago** (contado, crédito 15/30/60) y **límite de crédito** (§7).
  - Si es **agente de retención** del IGV (§9.1) o buen contribuyente.
  - Vendedor asignado, canal, zona.
  - Estado: `active`, `credit_hold` (bloqueado por deuda), `blocked`.

---

## 3. Cotización (proforma) — B2B

- Cliente, líneas (SKU, cantidad, precio de lista, descuento, precio final), condiciones de pago y entrega, **validez** (ej. 15 días), notas.
- **Descuentos con aprobación**: sobre un % o bajo un margen mínimo requieren aprobación (`manager`/`admin`), igual que la matriz de compras (doc 14 §4.3).
- Estados: `draft` → `pending_approval` (solo si un descuento o un precio bajo el mínimo lo exige) → `sent` → `accepted` (se convierte en pedido) · `rejected` · `expired`. Rechazado el descuento, vuelve a `draft` con el motivo.
- Métrica: tasa de conversión de cotizaciones.
- *Implementación (fase 5):* `COT-000001`, precios con IGV de la lista del cliente o la `DEFAULT` (escala por cantidad mínima), IGV por línea, validez de 15 días por defecto (máx. 90) y aprobación `sales_discount` por el mayor % de descuento de las líneas (semilla: > 15 % `manager`/`admin`); una línea bajo el precio mínimo cuenta como descuento desconocido (siempre pide aprobación). El margen mínimo queda pendiente.

---

## 4. Pedido de venta

### 4.1 Contenido
Canal y referencia externa (id del pedido e-commerce), cliente, dirección de entrega, datos del comprobante, líneas con **precio efectivo y descuentos ya prorrateados** (doc 03 §7), regalos, condiciones de pago, vendedor, almacén asignado.

### 4.2 Controles antes de aprobar (B2B)
1. **Crédito** (§7): exposición del cliente + este pedido ≤ límite y sin deuda vencida → si no, `credit_hold`.
2. **Stock**: reserva (doc 13 §6).
3. **Precio y margen**: precio ≥ precio mínimo y margen ≥ mínimo, si no requiere aprobación.

### 4.3 Estados
```
draft ──► pending_approval ──► approved ──► in_fulfillment ──► partially_shipped ──► shipped ──► invoiced ──► closed
                │                                                                                 (B2B crédito: cuando
                └──► credit_hold / rejected / cancelled                                            se cobra completo)
```
Los pedidos e-commerce llegan ya **pagados y aprobados** (saltan los controles de crédito).

*Implementación (fase 5):* el pedido B2B (`VD-000001`) nace al **aceptar la cotización**, con el control de crédito de §4.2: al contado no se controla; con línea activa, exposición + pedido > límite (`over_limit`), deuda vencida hace más de `credit_overdue_grace_days` (`overdue`) o cliente en `credit_hold` dejan el pedido en `credit_hold` con la aprobación excepcional `sales_order_credit` (`manager`/`admin`): aprobada → `approved` y se pide almacén (cualquier almacén activo, no solo los que venden en línea); rechazada o retirada → `rejected`.

---

## 5. Facturación

### 5.1 Cuándo se emite el comprobante
En la venta de bienes muebles el comprobante debe emitirse **cuando se entrega el bien o cuando se recibe el pago, lo que ocurra primero** (Reglamento de Comprobantes de Pago, art. 5). Además, los pagos recibidos antes de la entrega hacen nacer la obligación del IGV por el monto cobrado.

| Caso | Momento de emisión |
|------|--------------------|
| **E-commerce** (paga antes de recibir) | Al confirmarse el pago (`OrderPaid`) → boleta/factura inmediata |
| **B2B contado** (paga antes del despacho) | Al recibir el pago |
| **B2B crédito** | Al despachar (entrega) |
| **Anticipo** (paga una parte antes) | Comprobante por el anticipo al recibirlo; luego el comprobante final descuenta el anticipo |

### 5.2 Factura al crédito
Si se cobra total o parcialmente después de la emisión, la factura electrónica debe indicar **forma de pago "crédito"**, el **monto neto pendiente de pago** y la **fecha de vencimiento y monto de cada cuota**. La omisión afecta la validez del comprobante. Las cuotas del comprobante **son** las cuotas de la cuenta por cobrar (§6): una sola fuente.

*Implementación (fase 5):* cada **despacho** de un pedido B2B emite su factura (serie `F002`, canal `b2b`) con las líneas despachadas, sin envío. Con plazo del cliente > 0 la forma de pago es **crédito** con **una cuota** al vencimiento (emisión + plazo) por el neto pendiente = total − retención anticipada (§9.1); con plazo 0, **contado**. La BD exige: crédito solo en facturas, neto pendiente = total − retención > 0, cuotas que suman el neto al salir de borrador y que no cambian después. Se emite al publicarse el despacho (evento interno) y el Cron de facturación barre lo que haya quedado sin emitir. Pendiente: varias cuotas y acuerdos de pago.

### 5.3 Facturación parcial y series
- Despachos parciales B2B → un comprobante por despacho (o al final, según acuerdo).
- **Series por canal** (ej. `B001`/`F001` e-commerce, `F002` ventas directas) facilita conciliar y reportar.

### 5.4 Notas de crédito
| Motivo | Ejemplo |
|--------|---------|
| Anulación de la operación | Pedido cancelado después de emitir |
| Devolución total / parcial | RMA (doc 06) |
| Descuento posterior | Bonificación por volumen trimestral (*rebate*) |
| Corrección | Error en el monto o en los datos |

Se usan los códigos de motivo del catálogo SUNAT. Una nota de crédito **reduce la cuenta por cobrar** si no está pagada o genera un **reembolso / saldo a favor** si ya lo estaba. Nunca puede superar el comprobante original.

✅ Implementado en `billing` (catálogo 09):

| Origen | Nota |
|--------|------|
| Pedido cancelado sin otras notas (`OrderCancelled`) | **01** Anulación, por el total |
| Reembolso de una devolución (`RefundCompleted` con `returnId`) | **07** Devolución por ítem, con lo reembolsado por línea y el envío si se devolvió |
| Reembolso manual sin devolución ni cancelación (compensación, ajuste de precio) | **04** Descuento global, por el monto: repartido por resto mayor entre lo que queda por acreditar de cada línea cobrada, con el IGV proporcional de cada una (los regalos no entran) |
| Cancelación de un pedido que ya tenía notas | **04** por el saldo que queda (la 01 solo puede ser por el total) |

El reembolso que cancela el pedido viaja con `cancelsOrder: true` y no emite nota propia: la emite `OrderCancelled`. Cada nota es idempotente por `external_reference` (id del reembolso, o `cancel:<pedido>` para el saldo). ⚠️ Validar con el contador 04 (descuento global) frente a 09 (disminución en el valor) y 06 frente a 07 cuando se devuelve todo.

### 5.5 Factura negociable (como vendedor)
Nuestras facturas al crédito B2B pueden **negociarse** (venderlas a un banco o factoring para cobrar antes). El cliente tiene **8 días hábiles** para dar disconformidad; si no, se presume conformidad y la factura gana mérito ejecutivo. SUNAT tiene una plataforma para registrar la conformidad. Registrar: fecha de entrega al cliente, conformidad (expresa/presunta), si fue cedida y a quién (el cliente pagará al factoring).

---

## 6. Cuentas por cobrar

### 6.1 Quién nos debe según el canal
| Canal | Deudor | Monto |
|-------|--------|-------|
| E-commerce con tarjeta / Yape vía Culqi | **Culqi** | Cobrado − comisión (− reembolsos) hasta que liquide al banco |
| B2B crédito | El **cliente** | Total del comprobante − retención (§9.1) − notas de crédito |
| Marketplace (futuro) | El **marketplace** | Venta − comisión |

Tratar a Culqi como un deudor más hace visible el dinero "en camino" y permite conciliar cada liquidación.

### 6.2 Cuenta por cobrar
Una por comprobante (o por cargo de Culqi), con **cuotas** (vencimiento, monto, saldo). Estados:
```
open ──► partially_paid ──► paid
  │
  ├──► overdue        (pasó el vencimiento con saldo)
  ├──► disputed       (cliente objeta: no pagar intereses ni escalar cobranza hasta resolver)
  ├──► written_off    (castigada, §8.5)
  └──► cancelled      (anulada por nota de crédito total)
```

*Implementación (fase 5):* la cuenta por cobrar del cliente B2B nace en la **misma transacción** que la factura (`debtor_kind = customer`), con lo retenido aparte, el saldo = total − retención y las cuotas copiadas del comprobante (al contado, una cuota que vence el día de emisión). `overdue` no se guarda: se ve cuando hay cuotas impagas vencidas. Pendiente: `disputed`, `written_off` y la baja por nota de crédito.

### 6.3 Anticipos de clientes
Pago recibido antes de facturar (B2B). Se registra como **anticipo** (pasivo: le debemos mercadería) y se aplica al comprobante final. Va con su propio comprobante (§5.1).

### 6.4 Saldo a favor del cliente
Sobrepagos o notas de crédito sobre comprobantes pagados → saldo aplicable a futuras compras o reembolsable. En B2C, es el **store credit** del e-commerce (doc 08 §7).

---

## 7. Crédito a clientes (B2B)

| Elemento | Regla |
|----------|-------|
| **Solicitud y evaluación** | RUC activo/habido, antigüedad, referencias comerciales, reporte de centrales de riesgo (con autorización del cliente), estados financieros si el monto lo amerita |
| **Límite de crédito** | Monto máximo de deuda abierta. Aprobado por `admin`, con fecha de revisión |
| **Plazo** | 15 / 30 / 60 días según evaluación |
| **Exposición** | Saldo por cobrar + pedidos aprobados aún no facturados |
| **Bloqueo automático** | Exposición > límite **o** deuda vencida > N días → nuevos pedidos en `credit_hold` |
| **Liberación** | Pago o aprobación excepcional registrada |
| **Revisión periódica** | Según comportamiento de pago (§10) |
| **Garantías** (opcional) | Carta fianza, letras, pagos adelantados |

Empezar conservador: clientes nuevos al **contado** y crédito solo tras historial.

*Implementación (fase 5):* la línea se pide con monto, plazo (15/30/60), fecha de revisión y sustento, y la aprueba `admin` (aprobación `customer_credit`); mientras se decide rige la anterior. Suspenderla devuelve al cliente al contado. El **bloqueo automático** por cobranza lo pone la secuencia de §8.4 (`credit_hold`) y lo quita el cobro que deja al cliente sin deuda en el tramo que bloquea. Pendiente: validar RUC activo/habido en SUNAT.

---

## 8. Cobranza

### 8.1 Medios de cobro
| Medio | Notas |
|-------|-------|
| **Transferencia / depósito** | El más común en B2B. Debe identificarse el pago (§8.2) |
| **Recaudación bancaria** | Servicio del banco: el cliente paga con un código (su RUC o número de comprobante) en ventanilla, app o agente → el banco envía un archivo con la identificación. Muy útil cuando crece el volumen |
| Culqi (link de pago) | Para B2B pequeño o cobros puntuales |
| Cheque | Registrar fecha de depósito y de **disponibilidad** |
| Efectivo | Solo montos bajo el umbral de bancarización (§9.3) |

### 8.2 Aplicación de pagos
El dinero que entra al banco hay que **asignarlo** a comprobantes:
1. Importar el extracto bancario (o archivo de recaudación) — tesorería compartida (doc 14 §8.5).
2. **Identificar** al cliente (RUC en la glosa, código de recaudación, monto exacto, referencia).
3. **Aplicar** a cuotas: según lo que indique el cliente; si no, a la **más antigua primero**.
4. Diferencias:
   - Pago menor → saldo pendiente (o diferencia por **retención** con su comprobante de retención, §9.1).
   - Pago mayor → saldo a favor.
   - Pago no identificado → bandeja de **partidas por identificar** (nunca se pierde).
5. Diferencia de cambio si se factura y cobra en USD con tipos de cambio distintos.

*Implementación (fase 5):* el cobro `COB-000001` se registra con medio (transferencia, depósito, cheque o efectivo), número de operación (obligatorio salvo efectivo), fecha, monto en soles y la cuenta de la empresa donde llegó; sin cliente queda **por identificar** (aviso al personal). Aplicar identifica al cliente si hace falta y reparte a las cuotas indicadas o a la más antigua primero, en una transacción que bloquea el cobro y las cuotas; lo que sobra queda disponible en el cobro (saldo a favor). El cobro no se borra y su monto, número, fecha, medio y operación no cambian. Pendiente: tomarlo de la línea del extracto conciliada (hoy se registra a mano), USD, anticipos, anular un cobro y su asiento contable (banco contra 1212).

### 8.3 Liquidaciones de Culqi (e-commerce)
```
Cargos del día (Culqi) ─► liquidación (neto de comisiones y reembolsos) ─► depósito en nuestra cuenta
        │                              │                                         │
   cuentas por cobrar a Culqi    reporte de liquidación importado          línea del extracto
        └──────────────── conciliación de 3 vías: cargos ↔ liquidación ↔ banco ─────┘
```
- Cada cargo aprobado crea una cuenta por cobrar a Culqi (desde el evento del e-commerce).
- El reporte de liquidación se importa y se aplica: cargos incluidos, **comisiones** (gasto, con su comprobante de Culqi como proveedor), reembolsos y contracargos descontados.
- El depósito en el extracto cierra la liquidación.
- Diferencias (cargo sin liquidar después del plazo esperado, comisión distinta a la pactada) → alerta.

#### 8.3.1 Cómo funciona hoy (fase 3, módulo `receivables` del ERP)
- **Cuenta por cobrar por cargo**: `OrderPaid` crea una fila en `receivables` (deudor `psp`, `culqi`, id del cargo único) con lo cobrado, la comisión que informó Culqi al cobrar (`estimated_fee_cents`, el `total_fee` sin IGV) y el pedido de venta. Saldo = total − reembolsos y contracargos (`credited_cents`) − lo liquidado (`paid_cents`); estados `open` → `partially_paid` / `paid`, o `cancelled` si se devolvió todo antes de liquidar.
- **Reembolsos**: todo reembolso que Culqi confirma llega con `RefundCompleted` (con `returnId` si viene de una devolución; sin él, si es manual o por cancelación) y queda en `receivable_credits`, sin superar lo que queda del cargo. Un reembolso de un cargo ya liquidado deja el saldo **negativo** hasta que Culqi lo descuenta en otra liquidación.
- **Contracargos** (desde la tienda): `ChargeDisputed` acredita la cuenta por lo que Culqi retiene (`receivable_credits` tipo `chargeback`, id `dispute:<id>`); `DisputeResolved` con `won` agrega una **reversión** (`reversal`) que lo resta de lo acreditado, y con `lost` no cambia nada (el dinero se perdió). Un contracargo no anula la venta: no hay nota de crédito.
- **Liquidación**: hoy se registra el reporte a mano (`POST /api/v1/receivables/settlements`, filas `charge` con comisión e IGV, `refund` y `chargeback`); el neto declarado debe cuadrar. Cada fila se cruza en una transacción con su cuenta: el cargo paga lo cobrado (una sola vez y por el mismo monto), el reembolso descuenta lo que la tienda ya devolvió y el contracargo solo descuenta lo que la tienda ya informó con `ChargeDisputed` (si no lo informó, se acredita y descuenta a la vez). Lo que no cruza queda con el motivo (excepción) y se vuelve a cruzar (`…/rematch`) cuando llega lo que faltaba. Sin excepciones, `…/deposit` registra el depósito (fecha y referencia del extracto) y cierra la liquidación.
- **Banco** (fase 4, conciliación en `treasury`, doc 14 §8.5): la línea del extracto con el depósito se concilia con la liquidación; si estaba cruzada y sin depósito, lo registra con la fecha y la referencia de la línea. Así se cierra la conciliación de 3 vías.
- Pendiente: importar el archivo de liquidación de Culqi, la comisión como gasto con el comprobante de Culqi como proveedor (asiento contable) y la devolución de un contracargo ganado que Culqi ya había descontado (hoy queda saldo a favor y el cierre diario lo marca).

### 8.4 Gestión de cobranza (dunning) — B2B
Secuencia configurable por cliente o segmento:

| Momento | Acción | Canal |
|---------|--------|-------|
| −3 días | Recordatorio amable de vencimiento con el comprobante adjunto | Email |
| Día del vencimiento | Aviso | Email / WhatsApp |
| +7 días | Primer aviso de deuda vencida | Email + llamada (registrar) |
| +15 días | Segundo aviso, **bloqueo de crédito** | Email + llamada |
| +30 días | Carta formal; propuesta de **acuerdo de pago** | Carta / email |
| +60 / +90 días | Cobranza externa o judicial (la factura negociable conformada tiene mérito ejecutivo) | Legal |

- Registrar cada **gestión** (fecha, canal, contacto, resultado, **promesa de pago** con fecha). Las gestiones documentadas también son **requisito tributario** para deducir la cobranza dudosa (§8.5).
- **Intereses moratorios** solo si están pactados → se cobran con nota de débito.
- **Acuerdos de pago**: refinanciar en nuevas cuotas con registro del acuerdo.
- Reportar a centrales de riesgo solo con base legal y autorización correspondiente (validar con el abogado).

*Implementación (fase 5):* política `DEFAULT` de `dunning_steps` (semilla −3, 0, +7, +7 llamada, +15 bloqueo, +30 carta). Un **Vercel Cron** diario toma por cada cuenta del cliente la cuota impaga más antigua y aplica solo el **último tramo** que corresponde y aún no se hizo (una vez por cuenta y tramo, índice único): si es por correo, envía el aviso al correo del cliente (clave de idempotencia por cuenta y tramo) y registra la gestión sin autor; los tramos que no son por correo (llamadas) quedan para que el personal registre la gestión (llamada, correo, WhatsApp, visita, carta o nota, con contacto, resultado y **promesa de pago** con fecha y monto). Un cliente con deuda en un tramo que bloquea queda `credit_hold`; sin ella, vuelve a `active`. Gestiones inmutables. Pendiente: secuencia por cliente o segmento, WhatsApp, intereses, acuerdos de pago y cobranza externa.

### 8.5 Cobranza dudosa y castigo
- **Estimación** (contable): por antigüedad (ej. 50 % de lo vencido > 180 días, 100 % > 360 días) o análisis por cliente.
- **Tributario** (resumen — validar): para deducir la provisión de cobranza dudosa SUNAT y la Corte Suprema exigen acreditar la **morosidad** (en la práctica, más de **12 meses** vencida), haber realizado **gestiones de cobro documentadas** después del vencimiento, y que la deuda esté registrada contablemente, entre otros requisitos. Un certificado de incobrabilidad de Indecopi no basta por sí solo.
- **Castigo** (*write-off*): baja definitiva de la cuenta por cobrar, aprobada por `admin`, con motivo y soporte.

---

## 9. Obligaciones tributarias en las cobranzas (Perú)

### 9.1 Retenciones de IGV que nos practican
Si el cliente es **agente de retención** designado por SUNAT, al pagarnos retiene el **3 %** del importe total (IGV incluido) de operaciones mayores a **S/ 700** (no se puede evadir fraccionando comprobantes), y nos entrega un **comprobante de retención electrónico**. No aplica si somos **buenos contribuyentes** ni en operaciones exoneradas/inafectas.
- Cobramos el **97 %**; el 3 % es un **crédito** contra nuestro IGV a pagar.
- Registrar el comprobante de retención y aplicarlo a la cuenta por cobrar (cierra la diferencia).
- Marcar en el cliente si es agente de retención para **anticipar** el monto a cobrar.

*Implementación (fase 5):* con un cliente **agente de retención**, la factura anticipa la retención (`igv_withholding_rate` sobre el total si supera `igv_withholding_min_amount`, parámetros con vigencia; solo con IGV) y la cuenta por cobrar la separa del saldo. Pendiente: registrar el comprobante de retención, nuestra condición de buen contribuyente y la retención en el IGV del periodo.

### 9.2 Detracciones que nos depositan
La venta de mercadería minorista normalmente **no** está sujeta a detracciones, pero si vendemos algún bien/servicio sujeto, el cliente deposita un % en **nuestra** cuenta de detracciones del Banco de la Nación. Esos fondos solo sirven para pagar tributos (o se solicita su liberación). Registrar el depósito recibido y aplicarlo a la cuenta por cobrar.

### 9.3 Bancarización
Las operaciones de **S/ 2 000 o US$ 500 a más** deben pagarse por medios del sistema financiero también cuando somos el vendedor. No aceptar efectivo desde ese umbral y guardar el número de operación de cada cobro.

*Implementación (fase 5):* un cobro en efectivo se rechaza si alcanza el umbral vigente (`bancarizacion_pen`) o si se aplica a una factura cuyo total lo alcanza (422 `receivables.bancarizacion_required`); sin umbral configurado, no se acepta efectivo.

### 9.4 Registro de Ventas (SIRE)
SUNAT arma la propuesta del **Registro de Ventas** con los comprobantes electrónicos que emitimos (vía PSE). Conciliar: todo comprobante emitido en el ERP debe estar en la propuesta y viceversa. Periodos declarados se **cierran**.

---

## 10. Cierre diario de ventas (control clave)

Cada día, un reporte de conciliación que debe dar **cero excepciones**:

| Control | Detecta |
|---------|---------|
| Pedido pagado (e-commerce) ↔ cargo en Culqi | Pedidos sin cobro real o cobros sin pedido |
| Pedido pagado ↔ **comprobante emitido** | Ventas sin boleta/factura (infracción tributaria) |
| Comprobante ↔ aceptado por SUNAT/OSE | Comprobantes rechazados u observados |
| Reembolso / cancelación ↔ nota de crédito | Devoluciones sin nota de crédito |
| Cargos ↔ liquidación de Culqi ↔ banco | Dinero no recibido |
| Despachos ↔ comprobantes (B2B crédito) | Entregas sin facturar |

### 10.1 Cómo funciona hoy (fase 3)
`receivables` calcula el cierre de una **fecha de Lima** (`POST /api/v1/receivables/closings`; Vercel Cron a las 06:00 calcula el día anterior) y lo guarda en `daily_sales_closings` con un resumen (pedidos pagados, ventas, cobros, reembolsos, comprobantes, notas y neto liquidado) y la lista de excepciones:

| Control | Excepción |
|---------|-----------|
| Pedido pagado ese día ↔ cuenta por cobrar a Culqi | `order_without_charge` |
| Pedido pagado ↔ boleta/factura vigente | `order_without_invoice` |
| Comprobante del día ↔ aceptado (pendiente, observado o rechazado sin reemplazo) | `invoice_not_accepted` |
| Reembolso del día ↔ nota de crédito (la de la devolución, la del reembolso manual o la anulación del pedido) | `refund_without_credit_note` |
| Cargo sin liquidar pasado el plazo (`business_policies.psp_settlement_days`, 7) | `charge_not_settled` |
| Fila de liquidación sin cruzar | `settlement_item_unmatched` |
| Liquidación sin depósito pasado el plazo (`psp_deposit_days`, 3) | `settlement_not_deposited` |
| Comisión liquidada ≠ la informada al cobrar | `fee_mismatch` |

Se recalcula cuantas veces haga falta hasta **cerrarlo** (`…/closings/:date/close`, solo días que terminaron); cerrar con excepciones exige explicar por qué (queda en el resumen). Cerrado, no cambia. Un reembolso cuenta con nota si tiene la suya (07 o 04, por el id del reembolso) o, si no viene de una devolución, si el pedido tiene su anulación (la 01 o la nota del saldo).

---

## 11. Monedas

Ventas e-commerce en **PEN**. B2B puede facturarse en USD: tipo de cambio del día de emisión según la norma (confirmar con el contador), cuenta por cobrar en USD y **diferencia de cambio** al cobrar. Tabla `exchange_rates` compartida (doc 14 §10).

---

## 12. Comisiones de vendedores (opcional, B2B)

Regla por vendedor/categoría (% sobre venta o sobre margen), calculada sobre lo **cobrado** (no lo facturado) para no pagar comisiones de ventas incobrables; ajustes por devoluciones y notas de crédito.

---

## 13. Indicadores

| Indicador | Fórmula / uso |
|-----------|---------------|
| **DSO** (días promedio de cobro) | Cuentas por cobrar / ventas a crédito × días del periodo |
| **Antigüedad de saldos** | Por vencer, 1–30, 31–60, 61–90, > 90 días vencido, por cliente y vendedor |
| **CEI** (efectividad de cobranza) | Cobrado en el periodo / (saldo inicial + ventas a crédito − saldo final no vencido) |
| % cartera vencida | Vencido / total por cobrar |
| Incobrables | Castigos / ventas a crédito |
| Tiempo de liquidación de Culqi | Días entre cargo y depósito |
| Comisión efectiva de la pasarela | Comisiones / monto cobrado |
| Conversión de cotizaciones | Aceptadas / emitidas |
| Ventas y margen | Por canal, vendedor, cliente, categoría, producto (con `unitCostAtSale`, doc 11) |
| Excepciones del cierre diario | Debe ser 0 |

---

## 14. Eventos de integración

| Evento | Emisor → receptor | Uso en el ERP |
|--------|-------------------|---------------|
| `OrderPaid` (incluye id del cargo, medio, monto, cuotas, comisión estimada) | e-commerce → ERP | Crea pedido de venta, emite comprobante, crea cuenta por cobrar a Culqi. ✅ Hoy: crea el pedido de venta `WEB-<número>` aprobado con su cliente B2C (creado o actualizado por documento) y lo abastece desde un almacén; `billing` emite la **boleta o factura** (serie del canal, correlativo sin huecos, envío al PSE en segundo plano y por Cron) y `receivables` crea la **cuenta por cobrar a Culqi** del cargo (§8.3.1) |
| `RefundCompleted` (incluye id del reembolso) | e-commerce → ERP | Nota de crédito + ajuste de la cuenta por cobrar a Culqi. ✅ Hoy: todo reembolso confirmado baja la cuenta por cobrar; si viene de una devolución, `billing` emite la nota de crédito parcial (07); si es manual, la nota por el monto (04); si cancela el pedido (`cancelsOrder`), la nota la emite `OrderCancelled` |
| `ChargeDisputed` / `DisputeResolved` | e-commerce → ERP | ✅ Contracargo acreditado en la cuenta por cobrar a Culqi; ganado, se revierte |
| `OrderCancelled` (con `wasPaid`) | e-commerce → ERP | ✅ Anula el pedido de venta y, si ya tenía comprobante, emite la **nota de crédito total** (motivo 01, serie `BC01`/`FC01`); aceptada, el comprobante original queda `voided` |
| `InvoiceIssued` | ERP → e-commerce | Envío del comprobante al cliente. ✅ Hoy se publica cuando el PSE lo acepta u observa (boletas, facturas y notas) y el e-commerce lo guarda en el pedido (`order_documents`, `GET …/orders/:id/documents`); el correo al cliente queda pendiente |

El e-commerce sigue siendo dueño de la **operación** con Culqi (cobrar, reembolsar); el ERP es dueño de la **conciliación financiera** (liquidaciones y banco).

---

## 15. Modelo de datos (erp_db)

**`sales`**
| Tabla | Contenido clave |
|-------|-----------------|
| `customers` | Documento (único por tipo+número), tipo B2C/B2B, razón social, dirección fiscal, flags tributarios (agente de retención, buen contribuyente), vendedor, estado |
| `customer_contacts` | |
| `customer_credit_profiles` | Límite, plazo, aprobado por, revisión, estado (`active`/`credit_hold`) |
| `quotes`, `quote_lines` | Validez, estado, versión |
| `sales_orders`, `sales_order_lines` | Canal, referencia externa (**única** por canal), precios efectivos, ajustes prorrateados, `unitCostAtSale`, estado |
| `sales_order_approvals` | Crédito, descuento, margen |
| `sales_commissions` | Opcional |

**`billing`** (amplía doc 12)
| Tabla | Contenido clave |
|-------|-----------------|
| `invoices` | + forma de pago (contado/crédito), monto neto pendiente, serie por canal, anticipos aplicados, negociable (conformidad, cedida a) |
| `invoice_installments` | Cuotas declaradas en el comprobante (vencimiento, monto) |
| `credit_note_reasons` | Catálogo SUNAT de motivos |

**`receivables`**
| Tabla | Contenido clave |
|-------|-----------------|
| `receivables` | Deudor (cliente / Culqi / marketplace), comprobante o cargo, moneda, total, saldo, estado |
| `receivable_installments` | Vencimiento, monto, saldo, estado |
| `customer_receipts` | Cobro: fecha, medio, cuenta destino, número de operación, monto, moneda, tipo de cambio |
| `receipt_applications` | Cobro ↔ cuota (muchos a muchos) |
| `unidentified_receipts` | Partidas por identificar |
| `customer_advances`, `advance_applications` | Anticipos |
| `customer_credit_balances` | Saldos a favor (B2B) |
| `withholdings_received` | Comprobantes de retención recibidos (3 %) |
| `detraction_deposits_received` | Depósitos en nuestra cuenta del Banco de la Nación |
| `dunning_policies`, `dunning_steps`, `collection_actions` | Gestiones de cobranza, promesas de pago |
| `payment_agreements` | Refinanciaciones |
| `bad_debt_provisions`, `write_offs` | Estimaciones y castigos con soporte |

**`treasury`** (compartida con compras, doc 14 §16)
| Tabla | Contenido clave |
|-------|-----------------|
| `psp_settlements`, `psp_settlement_items` | Liquidaciones de Culqi: cargos, comisiones, reembolsos, contracargos, neto, depósito |
| `bank_statements`, `bank_reconciliations` | Ya definidas; ahora concilian también cobros y liquidaciones |
| `daily_sales_closings` | Resultado del cierre diario y excepciones |

---

## 16. Decisiones (tomadas 2026-11-29)

| # | Tema | Decisión |
|---|------|---------------|
| 1 | Canales del MVP | E-commerce B2C. Ventas directas B2B en **fase 5** (movida desde la 4 en la revisión del doc 17); marketplaces y POS en la fase 6 |
| 2 | Emisión del comprobante e-commerce | Inmediata al confirmarse el pago (`OrderPaid`) |
| 3 | Culqi como deudor | Cuenta por cobrar a Culqi por cada cargo, conciliada con liquidación y banco |
| 4 | Crédito B2B | Clientes nuevos al contado; crédito tras historial, con límite aprobado por `admin` y bloqueo automático por vencidos |
| 5 | Aplicación de pagos | A la cuota indicada por el cliente; si no, la más antigua primero |
| 6 | Cobranza | Secuencia −3 / 0 / +7 / +15 (bloqueo) / +30 días, con cada gestión registrada |
| 7 | Series | Separadas por canal |
| 8 | Cierre diario | Reporte de conciliación obligatorio con cero excepciones como meta |
| 9 | Recaudación bancaria | Cuando el volumen B2B lo justifique; al inicio, identificación manual asistida |
| 10 | Comisiones de vendedores | Fuera del MVP; si se implementan, sobre lo cobrado |

## Fuentes consultadas (noviembre 2026)

- SUNAT — [Reglamento de Comprobantes de Pago, capítulo I](https://www.sunat.gob.pe/legislacion/comprob/regla/capituloI.pdf)
- SUNAT — [Informe 110-2011 sobre nacimiento de la obligación del IGV](https://www.sunat.gob.pe/legislacion/oficios/2011/informe-oficios/i110-2011.pdf)
- SUNAT — [Informe 017-2014 sobre pagos anticipados](https://www.sunat.gob.pe/legislacion/oficios/2014/informe-oficios/i017-2014-5D0000.pdf)
- SUNAT — [RS 193-2020/SUNAT (factura al crédito: forma de pago y cuotas)](https://www.sunat.gob.pe/legislacion/superin/2020/193-2020.pdf) y [anexo](https://www.sunat.gob.pe/legislacion/superin/2020/anexo1-193-2020.pdf)
- SUNAT — [Informe 092-2021 (datos obligatorios de la factura al crédito)](https://www.sunat.gob.pe/legislacion/oficios/2021/informe-oficios/i092-2021-7T0000.pdf)
- SUNAT — [RS 165-2021/SUNAT (plataforma de conformidad de la factura)](https://www.sunat.gob.pe/legislacion/superin/2021/165-2021.pdf)
- SUNAT — [¿Qué es el régimen de retenciones del IGV?](https://emprender.sunat.gob.pe/principales-impuestos/impuesto-general-las-ventas-igv/regimen-retencion-igv)
- SUNAT — [Excepciones a la obligación de retener](https://www.sunat.gob.pe/orientacion/regimenEspIGV/agentesRetencion/excepcion.htm)
- B&B Consultores — [Retención del 3 % del IGV y el importe de S/ 700](https://bybconsultores.pe/?p=11088)
- SUNAT — [Informe 025-2020 sobre cobranza dudosa](https://www.sunat.gob.pe/legislacion/oficios/2020/informe-oficios/i025-2020-7T0000.pdf)
- El Peruano — [Corte Suprema fija cómo acreditar la morosidad para deducir provisiones](https://elperuano.pe/noticia/305004-cobranza-dudosa-corte-suprema-fija-como-acreditar-la-morosidad-para-deducir-provisiones-tributarias)
- Gestión — [Certificados de incobrabilidad de Indecopi no bastan para deducir deudas incobrables](https://gestion.pe/economia/tributario-sunat-certificados-de-incobrabilidad-de-indecopi-no-bastan-para-deducir-deudas-incobrables-noticia/)
