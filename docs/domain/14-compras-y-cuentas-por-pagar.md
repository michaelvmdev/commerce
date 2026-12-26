# 14 — Compras, facturas de proveedores, cuentas por pagar y pagos

Ciclo completo de **compra a pago** (*Procure-to-Pay*, P2P) en el **ERP**: desde que se detecta la necesidad de comprar hasta que el pago al proveedor se concilia con el banco.

> ⚠️ Las partes tributarias (§7, §9, §11, §12) resumen la investigación de noviembre de 2026 a partir de fuentes oficiales y secundarias. **Validar con el contador** montos, tasas y plazos antes de implementarlas; deben guardarse como **configuración con vigencia**, nunca fijas en el código.

---

## 1. El ciclo completo

```
 Necesidad ──► Solicitud ──► Cotización ──► Orden de compra ──► Aprobación ──► Envío al proveedor
 (reorden,      (opcional)    (opcional,        (OC)              (por monto)
  manual)                      montos altos)
                                                     │
                                                     ▼
 Conciliación ◄── Pago ◄── Programación ◄── Cuenta por ◄── Factura del ◄── Recepción
 bancaria                  de pagos         pagar          proveedor        (bienes) /
                           (aprobada)       (cuotas)       + match 3 vías   conformidad
                                                                            (servicios)
```

### 1.1 Separación de funciones (el control más importante)
Ninguna persona debe poder hacer sola todo el ciclo. Mínimo:

| Rol | Puede | No puede |
|-----|-------|----------|
| Comprador | Crear OC, gestionar proveedores | Aprobar sus propias OC, registrar pagos |
| Aprobador | Aprobar OC y pagos según su nivel | Crear la OC que aprueba |
| Almacén | Registrar recepciones | Modificar precios de OC |
| Cuentas por pagar | Registrar facturas, preparar pagos | Aprobar pagos, cambiar cuentas bancarias sin verificación |
| Tesorería | Ejecutar y conciliar pagos | Crear proveedores |

En una empresa pequeña una persona tiene varios roles; el sistema igual debe **impedir aprobar lo propio** y registrar quién hizo cada paso.

---

## 2. Proveedores (maestro)

| Dato | Notas |
|------|-------|
| **RUC** | Validar formato y dígito verificador; consultar en SUNAT que esté **activo y habido** al crear y periódicamente |
| Razón social, nombre comercial, dirección fiscal | Desde la consulta de RUC |
| Tipo | Bienes, servicios, importación, persona natural (recibos por honorarios), **no domiciliado** (extranjero: Vercel, Google, Meta) |
| Contactos | Ventas, cobranzas, soporte |
| Condiciones de pago | Contado, crédito 15/30/60 días; descuento por pronto pago |
| Moneda habitual | PEN / USD |
| **Cuentas bancarias** | Banco, tipo, moneda, número, **CCI**. Cambios con verificación (§2.1) |
| **Cuenta de detracciones** | Cuenta del proveedor en el Banco de la Nación (§9.2) |
| Condiciones tributarias | ¿Es agente de percepción? ¿de retención? ¿buen contribuyente? |
| Catálogo | SKUs que provee: código del proveedor, precio, **cantidad mínima** de compra, unidad de compra, **tiempo de entrega** |
| Documentos | Ficha RUC, contrato, certificados |
| Estado | `prospect` → `active` · `blocked` (no se le puede comprar ni pagar) · `inactive` |
| Evaluación | Puntualidad, calidad, cumplimiento (§14) |

### 2.1 Fraude por cambio de cuenta bancaria
Es el fraude más común en pagos: alguien suplanta al proveedor por email y pide "pagar a una nueva cuenta". Regla:
- Todo alta o cambio de cuenta bancaria queda **pendiente** hasta que un segundo usuario lo **verifica por un canal independiente** (llamada al teléfono registrado, no al del email).
- Los pagos a una cuenta modificada en los últimos N días requieren aprobación adicional.
- La cuenta debe estar a nombre del proveedor (RUC). Pagar a un tercero tiene implicancias tributarias (§9.1).

> **Implementado (fase 4, `purchasing` del ERP):** maestro con documento validado (RUC con dígito verificador, DNI, CE, pasaporte o identificación tributaria extranjera solo si el país no es Perú; `non_domiciled` exige proveedor extranjero), contactos con un solo principal, condiciones de pago (0–365 días), moneda habitual, flags tributarios y estados `prospect` → `active` ⇄ `blocked` → `inactive` (solo se compra a uno `active`). Cada cuenta bancaria nace `pending` y pide la aprobación `supplier_bank_account` del motor común (`approvals`, con 2FA en la semilla): quien decide la verifica llamando al teléfono registrado y nunca es quien la registró (también CHECK en la BD); sin política aplicable queda verificada al instante. Cuenta de detracciones solo en el Banco de la Nación y en soles. Una cuenta pendiente no se desactiva (se retira la solicitud). **Pendiente:** consulta del RUC en SUNAT (activo y habido), catálogo por proveedor (`supplier_products`), documentos, evaluación y la aprobación adicional de pagos a cuentas recién cambiadas (llega con `treasury`).

---

## 3. Solicitud de compra y cotizaciones (opcionales)

- **Solicitud** (*requisición*): alguien pide comprar algo (manual) o el sistema la genera desde las **sugerencias de reposición** (doc 13 §14). Se aprueba y se convierte en OC.
- **Cotización** (*RFQ*): para montos sobre un umbral, pedir precio a 2–3 proveedores y registrar la comparación y la elegida. Útil para control y para negociar.

Para el MVP: las sugerencias de reposición generan **borradores de OC** directamente.

---

## 4. Orden de compra (OC)

### 4.1 Contenido
**Cabecera**: número (correlativo propio), proveedor, almacén de destino, moneda, condiciones de pago, fecha de entrega esperada, dirección de entrega, contacto, notas, incoterm (importaciones).

**Líneas**: SKU (o descripción si es servicio), cantidad, **unidad de compra** y factor de conversión a unidad base (doc 13 §9), precio unitario **sin IGV**, descuento, afectación del IGV, fecha esperada por línea.

**Totales**: subtotal, IGV, total. Se guardan calculados (snapshot) como en ventas.

### 4.2 Estados
```
draft ──► pending_approval ──► approved ──► sent ──► partially_received ──► received ──► closed
  │              │                                         │
  └──────────────┴──► cancelled                            └──► closed_short (se cierra con faltante aceptado)
```
- Mientras está `approved`/`sent`, sus cantidades pendientes cuentan como **"por llegar"** en el inventario (doc 13 §2).
- Cambiar una OC enviada genera una **revisión** (versión 2, 3…) con historial; si sube el monto, vuelve a aprobación.

### 4.3 Matriz de aprobación
Reglas por monto total (convertido a PEN), tipo de compra y categoría. Ejemplo:

| Monto | Aprueba |
|-------|---------|
| < S/ 5 000 | `manager` |
| ≥ S/ 5 000 | `admin` |
| Proveedor nuevo o bloqueado recientemente | `admin` siempre |

Cada aprobación se registra (quién, cuándo, versión aprobada, comentario).

> **Implementado (fase 4):** OC de bienes con número `OC-000001` (secuencia; puede tener huecos), precios sin IGV con hasta 6 decimales, descuento por línea, afectación del IGV, unidad de compra y factor a la unidad base; totales con la tasa de IGV vigente de `settings` (IGV por línea gravada). En dólares guarda el tipo de cambio (el indicado o el último **venta SUNAT** registrado en `exchange_rates`) y la aprobación usa el total con IGV convertido a soles. Enviar a aprobación usa la política `purchase_order` (semilla: < S/ 5 000 `manager`, ≥ S/ 5 000 `admin`); aprobada → `approved`; rechazada o retirada → vuelve a `draft` con el motivo. Luego `sent`, `partially_received`/`received` con las recepciones, `cancelled` (sin recepciones, con motivo) o `closed_short` (con faltante aceptado y motivo). Solo el borrador se edita. **Pendiente:** revisiones de una OC enviada, regla «proveedor nuevo → `admin`», PDF y correo al proveedor, «por llegar» en inventario, OC de servicios y conformidad (§4.4), solicitudes y cotizaciones (§3).

### 4.4 OC de servicios
Sin stock. En lugar de recepción de mercadería se registra una **conformidad del servicio** (acta: qué se recibió, cuándo, quién da conformidad). Es lo que habilita pagar la factura.

---

## 5. Recepción

Detalle de inventario en doc 13 §15. Desde el lado de compras:
- Recepción **contra OC**: cantidades recibidas, aceptadas y rechazadas por línea; lote/serie/vencimiento.
- Registrar la **guía de remisión del proveedor** (serie y número) con la que llegó la mercadería.
- Faltantes: quedan pendientes en la OC o se cierran con faltante. **Sobrantes** sobre la tolerancia: requieren aprobación o se devuelven.
- Rechazados por calidad: devolución al proveedor → su **nota de crédito** (§6.5).

> **Implementado (fase 4):** recepción `REC-000001` contra una OC aprobada o enviada, con guía de remisión del proveedor opcional (serie y número juntos), recibido, rechazado (con motivo) y estado de entrada (`available` o `quarantine`) por línea. En una transacción bloquea la OC, valida que lo aceptado no supere lo pendiente (**sin sobrantes**: `purchasing.over_receipt`), contabiliza un documento de inventario `purchase_receipt` (**SUNAT 02**) en la ubicación por defecto del almacén con lo aceptado en unidades base y al costo de la OC en soles por unidad base (con descuento, sin IGV), y actualiza la OC. Lo rechazado no entra al stock y sigue pendiente. La recepción contabilizada es inmutable (trigger). Permiso `erp:inventory.move`. **Pendiente:** lotes, series y vencimientos, sobrantes con tolerancia y aprobación, devolución al proveedor y su nota de crédito.

---

## 6. Factura del proveedor (registro de compras)

### 6.1 Cómo ingresan
**No tipear facturas.** Los comprobantes electrónicos se reciben como **XML** (por email, desde el portal del proveedor o desde la propuesta del Registro de Compras de SUNAT, §11). El sistema:
1. Lee el XML: RUC emisor, tipo, serie, número, fecha, moneda, líneas, base imponible, IGV, total, **forma de pago** (contado/crédito) y **cuotas** con vencimientos.
2. **Valida**:
   - El RUC receptor es el nuestro y el emisor es un proveedor registrado (si no, propone crearlo).
   - El comprobante es **válido en SUNAT** (consulta de validez de comprobantes electrónicos).
   - **No está duplicado**: único por (RUC emisor, tipo, serie, número).
   - Los cálculos de IGV y totales cuadran.
3. Guarda **XML, PDF y CDR** como adjuntos.

Los comprobantes no electrónicos o especiales se registran manualmente con los mismos controles.

### 6.2 Tipos de comprobante de compra
| Tipo | ¿Da crédito fiscal (IGV)? | Notas |
|------|---------------------------|-------|
| **Factura** | Sí (si cumple requisitos) | El caso normal |
| Boleta de venta | No | Evitarlas en compras de la empresa |
| **Nota de crédito** | Reduce el crédito | Devoluciones, descuentos posteriores |
| Nota de débito | Aumenta | Intereses, cargos adicionales |
| **Recibo por honorarios** | No lleva IGV | Persona natural; posible **retención de renta** (§9.5) |
| Declaración de importación (DAM) | Sí (IGV de importación) | Importaciones (§12) |
| Comprobantes de no domiciliados | Régimen especial | Servicios del extranjero (§12) |
| Tickets / otros | Según el caso | |

### 6.3 Conciliación (matching)
| Tipo | Compara | Para |
|------|---------|------|
| **3 vías** | OC ↔ recepción ↔ factura | Bienes con stock |
| **2 vías** | OC ↔ factura (+ conformidad del servicio) | Servicios |
| Sin OC | Factura ↔ aprobación del gasto | Gastos recurrentes (luz, internet, alquiler, SaaS) |

Por línea: **cantidad facturada ≤ cantidad recibida** y **precio facturado = precio de la OC** dentro de una tolerancia (ej. ±1 % o S/ 1 por línea).
- Si todo cuadra → **match automático**, la factura queda lista para pagar.
- Si no → **excepción**: la factura queda `on_hold` en una bandeja de revisión con el motivo (precio distinto, cantidad no recibida, OC inexistente). **No se puede pagar** hasta resolver.

### 6.4 Factura negociable — plazo de 8 días
Cuando el proveedor emite una factura **al crédito**, esta puede convertirse en **factura negociable** (el proveedor puede venderla a un banco o factoring). Según la Ley 29623, el comprador tiene **8 días hábiles** desde que la recibe para manifestar **disconformidad** por escrito (monto, bienes o servicios); si no lo hace, se presume la **conformidad** y la factura gana mérito ejecutivo (se puede cobrar judicialmente).

Implicancias:
- Registrar la **fecha de recepción** de cada factura al crédito.
- Alertar facturas al crédito con **excepciones de match** antes de que venza el plazo de 8 días hábiles (usar el calendario de feriados).
- Registrar la disconformidad (fecha, motivo, medio) cuando corresponda.
- Si la factura fue cedida a un factoring, **pagar a quien corresponda** según el registro de la factura negociable, no automáticamente al proveedor.

> **Implementado (fase 4, `payables` del ERP):** solo **facturas electrónicas** (tipo 01) desde su **XML UBL 2.1** subido por la persona de cuentas por pagar (`POST /payables/invoices`, multipart). Lector XML propio sin DTD ni entidades externas (UTF-8 o ISO-8859-1); el XML se guarda como archivo **fiscal** (no se borra antes de 10 años; ⚠️ plazo por validar con el contador). Valida que el receptor sea nuestro RUC, que el emisor sea un proveedor `active`, que no esté registrada (único por proveedor, tipo, serie y número) y que **sumas, IGV, totales, cuotas y detracción cuadren** (tolerancia S/ 1). **Match de 3 vías** por línea contra la OC elegida: la línea de la OC se toma por código (GTIN = código de barras, o código del vendedor = SKU), por la que indique el usuario o por la única libre con el mismo precio; resultados `match`, `price_diff`, `qty_diff` (facturado > recibido − ya facturado), `no_po_line` y `currency_diff`, con la tolerancia de la política `invoice_match_tolerance` (±1 % o S/ 1). Sin OC = **gasto**. Un gasto o una excepción piden la aprobación `supplier_invoice` (semilla: `manager`/`admin`) y la factura queda `on_hold` hasta aprobarse; rechazada sigue retenida y se puede volver a pedir. La cantidad facturada de la OC se suma al registrar (con bloqueo y verificación de que la OC no cambió) y vuelve al anular. Al crédito = **negociable**: plazo de disconformidad de 8 días hábiles (feriados de `holidays`); la disconformidad se registra con motivo y retiene el pago, y pasado el plazo se muestra la **conformidad presunta**; las negociables con excepción en el match cuyo plazo vence en 2 días aparecen en los avisos al personal (`payables.conformity_deadline`). **Pendiente:** consulta de validez en SUNAT, PDF y CDR, boletas, notas de crédito y débito, recibos por honorarios, registro manual, factoring y categoría de gasto / cuenta contable.

### 6.5 Notas de crédito y débito del proveedor
- Se vinculan a la factura original.
- Reducen (o aumentan) la cuenta por pagar.
- Las devoluciones a proveedor (doc 13 §4.2) deberían terminar en una nota de crédito: el sistema controla las **devoluciones sin nota de crédito** pendientes.

### 6.6 Datos tributarios por factura
Periodo en que se registra · base imponible gravada · IGV · valor no gravado · ISC · ICBPER (impuesto a las bolsas) · otros tributos · total · moneda · **tipo de cambio** (§10) · ¿da crédito fiscal? · detracción (§9.2) · percepción (§9.3) · retención (§9.4–9.5) · categoría de gasto / cuenta contable / centro de costo (§13).

---

## 7. Cuentas por pagar

Una factura validada crea una **obligación de pago** con una o más **cuotas** (las cuotas vienen del XML si la factura es al crédito, o una sola cuota según las condiciones de pago).

### 7.1 Monto a pagar al proveedor
```
Total de la factura (con IGV)
− detracción          (se deposita aparte en el Banco de la Nación, §9.2)
− retenciones         (si somos agentes de retención o es un recibo por honorarios, §9.4–9.5)
− notas de crédito aplicadas
− anticipos aplicados
= neto a pagar al proveedor
```

### 7.2 Estados de una cuenta por pagar
```
open ──► scheduled ──► partially_paid ──► paid
  │
  ├──► on_hold   (excepción de match, disputa, disconformidad, proveedor bloqueado)
  └──► cancelled (anulada por nota de crédito total)
```

### 7.3 Anticipos a proveedores
Pago antes de recibir la factura (ej. 50 % adelantado). Se registra como **anticipo** (saldo a favor con el proveedor) y se **aplica** luego a la factura. El proveedor emite su comprobante por el anticipo; validar el tratamiento con el contador.

### 7.4 Reportes
- **Antigüedad de saldos** (*aging*): por vencer, vencido 1–30, 31–60, 61–90, > 90 días, por proveedor.
- **Estado de cuenta por proveedor** y conciliación con el estado de cuenta que envía el proveedor.
- **Vencimientos** de la semana/mes (para planificar caja).

> **Implementado (fase 4):** cada factura crea su cuenta por pagar con el **neto a pagar** (total − detracción) y sus **cuotas** (las del XML si es al crédito; una al vencimiento o a la emisión si es al contado). Estados `open` y `on_hold` (por aprobar, rechazada o con disconformidad, con el motivo) y `cancelled` al anular la factura (sin pagos, sin detracción depositada y sin aprobación pendiente). Consultas: `GET /payables` (saldo y próximo vencimiento; `status`, `supplierId`, `currency`, `overdue`, `dueTo`) y `GET /payables/aging` (por vencer, 1–30, 31–60, 61–90, > 90 días y retenido, por moneda). Los pagos de `treasury` (§8) las pasan a `partially_paid`/`paid`. **Pendiente:** `scheduled`, notas de crédito y anticipos aplicados, retenciones, estado de cuenta por proveedor.

---

## 8. Pagos

### 8.1 Programación de pagos (*payment run*)
1. Seleccionar cuotas por vencer (y descuentos por pronto pago convenientes).
2. Excluir las `on_hold`, proveedores bloqueados y cuentas bancarias no verificadas.
3. Revisar **caja disponible** (§8.5).
4. **Aprobar** el lote (control dual: quien prepara ≠ quien aprueba).
5. Ejecutar: en el MVP, el pago se hace en la **banca por internet** y se registra en el sistema con el número de operación; más adelante, generar el **archivo de pagos masivos** del banco.
6. Registrar el resultado: pagado / rechazado por el banco.

### 8.2 Datos de un pago
Fecha, cuenta bancaria **de origen** (nuestra), cuenta de **destino** (del proveedor), medio (transferencia, cheque, depósito), **número de operación**, monto, moneda, tipo de cambio, comisión bancaria, cuotas que paga (**un pago puede cubrir varias cuotas/facturas** y una factura puede pagarse en varios pagos → tabla de asignación).

### 8.3 Estados del pago
`draft` → `approved` → `sent` (ejecutado en el banco) → `confirmed` (visto en el extracto) · `failed` / `voided`.

### 8.4 Pagos en otra moneda
Si se compra en USD y se paga en USD, el tipo de cambio del día del pago difiere del día de la factura → **diferencia de cambio** (ganancia o pérdida) que se registra.

### 8.5 Tesorería y conciliación bancaria
- **Cuentas bancarias** de la empresa (banco, moneda, número, CCI, saldo).
- **Importar el extracto** bancario (CSV/Excel del banco) y **conciliar** cada movimiento con un pago, un cobro (liquidaciones de Culqi, doc 04 §6), una comisión o una transferencia entre cuentas propias.
- Movimientos sin conciliar → bandeja de revisión.
- **Flujo de caja proyectado**: saldo actual + liquidaciones esperadas de Culqi − cuentas por pagar por vencimiento.

> **Implementado (fase 4, conciliación en `treasury`):** el extracto se importa por cuenta en JSON (el front o el BFF leen el archivo del banco), **en orden** (empieza después del último y su saldo inicial es el final de ese) y **cuadrado** (inicial + movimientos = final, y el saldo de cada línea si el banco lo da); luego no cambia y solo se borra si nada está conciliado. Cada línea se concilia una vez con partidas que suman su monto: un **pago** hecho de esa cuenta (pasa a `confirmed`), una **liquidación de Culqi** cruzada (si aún no estaba depositada, se deposita con la fecha y referencia de la línea, cerrando la conciliación de 3 vías del doc 15 §8.3), un **depósito de detracción**, o un concepto sin documento: comisión, ITF, intereses, transferencia entre cuentas propias u otro (con nota). Al importar se cruza **solo lo que no deja dudas** (la línea menciona el número de operación, la referencia o la constancia y el monto coincide —también con la comisión del pago incluida—, o un monto exacto único en la ventana de días); lo demás va a la bandeja con sugerencias. El detalle del extracto muestra las **partidas en tránsito** (registradas y aún no vistas en el banco) y las líneas sin conciliar son un aviso para tesorería. Se puede deshacer una línea. **Pendiente:** lectores del formato de cada banco, cobros B2B, transferencias entre cuentas propias enlazadas línea a línea, la cuenta de detracciones de la empresa, flujo de caja proyectado y el asiento de comisiones e ITF.

> **Implementado (fase 4, `treasury` del ERP):** cuentas bancarias de la empresa (banco, tipo corriente/ahorros/detracciones —esta solo en soles—, moneda, número único, CCI de 20 dígitos y cuenta contable 10xx; número, tipo y moneda no cambian). **Lote de pagos** `LP-000001` desde una cuenta propia activa (define la moneda) con fecha programada (no pasada) y hasta 200 cuotas `open`/`partially_paid` de la misma moneda, de proveedores `active` con una **cuenta verificada** en esa moneda (la más reciente); cada cuota por su saldo libre o por un monto menor. Se arma **un pago `PG-000001` por proveedor**, que puede cubrir varias cuotas y facturas (`payment_allocations`). Lo que toma un lote vigente queda **reservado** (no entra en otro lote) hasta pagarse, fallar o anularse; al crear se bloquean las cuotas y se vuelve a verificar el saldo. **Control dual**: enviar pide la aprobación `payment_batch` (semilla: `manager`/`admin` con 2FA; quien prepara no aprueba) por el total —en dólares, convertido con el tipo de cambio venta SUNAT del día si existe—; **sin política aplicable se rechaza** (`treasury.approval_policy_missing`), un lote de pagos nunca se aprueba solo. Rechazado o retirado → vuelve a borrador con el motivo; anulable en borrador o aprobado. **Ejecución** (MVP, banca por internet): por pago, fecha (entre la aprobación y hoy), medio, número de operación (obligatorio salvo efectivo) y comisión; en dólares guarda el tipo de cambio del día. En la misma transacción baja las cuotas y la cuenta por pagar (`partially_paid`/`paid`) y sube la versión de la factura. O se registra como fallido (libera sus cuotas). Con todos los pagos hechos o fallidos, el lote queda `completed`. Un pago hecho no cambia monto, proveedor, cuentas, fecha ni número de operación (trigger); las asignaciones son solo de inserción. **Pendiente:** confirmar el pago con el extracto (`confirmed`) y la conciliación bancaria, anular un pago hecho, archivo de pagos masivos del banco, editar un lote en borrador (hoy se anula y se arma otro), pagar en otra moneda y la diferencia de cambio (§8.4), flujo de caja proyectado, depósito de detracciones en lote, aprobación adicional de pagos a cuentas recién cambiadas (§2.1), comprobante del pago adjunto y asiento contable.

---

## 9. Obligaciones tributarias en los pagos (Perú)

### 9.1 Bancarización
- Las obligaciones de **S/ 2 000 o US$ 500 a más** deben pagarse usando **medios de pago del sistema financiero** (transferencia, depósito en cuenta, cheque "no negociable", etc.). Si no, se pierde el derecho a usar el gasto/costo y el **crédito fiscal** de esa operación. (Umbral reducido a esos montos desde abril de 2022.)
- El pago debe ir a una cuenta **del proveedor** (pagar a un tercero no cumple, salvo designación previa ante SUNAT).
- Implementación: bloquear pagos en efectivo cuando el **monto total de la operación** alcanza el umbral (aunque se pague en partes), exigir número de operación bancaria y guardar el comprobante del pago.

> **Implementado (fase 4):** al registrar un pago en **efectivo**, `treasury` lo rechaza (`treasury.bancarizacion_required`) si el **total de alguna factura** que cubre alcanza el umbral vigente de su moneda (`tax_parameter` `bancarizacion_pen` 2 000 y `bancarizacion_usd` 500, configuración con vigencia) o si no hay umbral configurado; los demás medios exigen número de operación y el destino es siempre la cuenta verificada del proveedor. **Pendiente:** adjuntar el comprobante del pago.

### 9.2 Detracciones (SPOT)
Para ciertos bienes y servicios (muchos servicios gravados con IGV, construcción, transporte de bienes, etc.) cuando la operación supera un monto mínimo (las fuentes señalan **S/ 700** para la mayoría), **el comprador** debe **depositar un porcentaje** (según el anexo vigente; 4 %, 10 % y 12 % son los más comunes) en la **cuenta de detracciones del proveedor en el Banco de la Nación**, dentro del plazo establecido. El resto se paga al proveedor normalmente.

- Consecuencias de no depositar a tiempo: **multa** y posible pérdida/postergación del **crédito fiscal**.
- Implementación:
  - Tabla de **tipos de bien/servicio sujetos** (código SUNAT, % , monto mínimo, vigencia) — configuración mantenida por el contador.
  - Al registrar la factura: detectar si está sujeta (el XML del proveedor suele indicarlo), calcular el monto (redondeo según la norma), generar una **obligación de depósito** separada con fecha límite.
  - Registrar el depósito: fecha, **número de constancia**, monto. Estado: `pending` → `deposited` / `overdue`.
  - Alertas de detracciones por vencer.

> **Implementado (fase 4):** tipos sujetos en `detraction_types` (código SUNAT, %, monto mínimo y vigencia; semilla con los más comunes, ⚠️ por validar con el contador). La detracción viene del XML (código, %, monto y cuenta del Banco de la Nación): se valida contra el % vigente (±S/ 1) y crea la obligación de depósito con fecha límite = **N días hábiles** del mes siguiente (política `detraction_deposit_business_days`, 5). `GET /payables/detractions` (`pending`, `overdue` derivado, `deposited`) y `POST /payables/detractions/:id/deposit` (fecha y número de constancia). Las vencidas y las que vencen en 3 días aparecen en los avisos al personal (`payables.detractions_overdue`, `payables.detractions_due_soon`). **Pendiente:** detectar la detracción si el XML no la trae, el monto mínimo, detracciones en dólares (hoy se rechazan) y el pago masivo al Banco de la Nación.

### 9.3 Percepciones
Algunos proveedores son **agentes de percepción**: al vendernos ciertos bienes nos cobran un **monto adicional** (tasa general 2 %; 0.5 % en ciertos casos; régimen propio para combustibles). Para nosotros es un **pago adelantado de IGV** que se descuenta del IGV a pagar.
- Registrar la percepción (comprobante de percepción del proveedor, monto) como **crédito tributario**, no como costo.
- La cuenta por pagar incluye el monto percibido.

### 9.4 Retenciones de IGV
Solo si SUNAT nos designa **agente de retención** (no es el caso al inicio): retendríamos un porcentaje del pago a ciertos proveedores. Dejar el flag en la configuración de la empresa; no implementar en el MVP.

### 9.5 Recibos por honorarios (renta de cuarta categoría)
Al pagar servicios de personas naturales con recibo por honorarios electrónico, si el recibo supera el monto establecido, la empresa debe **retener** un porcentaje del impuesto a la renta y pagarlo a SUNAT (salvo que el emisor tenga suspensión de retenciones). Configurar montos y tasa con el contador.

---

## 10. Moneda y tipo de cambio

- Compras en PEN y USD (importaciones, algunos proveedores locales).
- Tabla `exchange_rates` (fecha, moneda, compra, venta, fuente: SUNAT/SBS). Se carga diariamente.
- Para el registro de compras se usa el tipo de cambio **que indique la norma** para la fecha del comprobante (habitualmente el publicado por SUNAT, venta) — confirmar con el contador.
- El pago guarda su propio tipo de cambio → diferencia de cambio (§8.4).

---

## 11. Registro de Compras electrónico (SIRE)

- SUNAT lleva los registros de compras y ventas a través del **SIRE**: con los comprobantes electrónicos que recibe, arma una **propuesta** del Registro de Compras que el contribuyente revisa, completa (DAM, comprobantes no electrónicos, etc.) y acepta. El calendario de obligatoriedad se ha ido ampliando por tipo de contribuyente durante 2025–2026; los no obligados podían seguir con el PLE hasta septiembre de 2026 (RS 000125-2026/SUNAT). Confirmar la situación de la empresa con el contador.
- Para el **crédito fiscal**, el comprobante debe estar **anotado en el Registro de Compras** dentro del plazo que fija la norma (verificar el plazo vigente) y cumplir los demás requisitos (comprobante válido, IGV discriminado, bancarización, detracción depositada cuando corresponda).

Implementación recomendada:
- Guardar en cada factura el **periodo tributario** en que se registra.
- **Conciliar** periódicamente la propuesta del SIRE con las facturas registradas en el ERP:
  - Facturas que SUNAT tiene y nosotros no → posible compra no registrada (o factura a nuestro RUC que no reconocemos: alerta de fraude).
  - Facturas que tenemos y SUNAT no → comprobante posiblemente inválido.
- **Cierre de periodo**: una vez declarado, los documentos de ese periodo no se modifican; las correcciones van en periodos posteriores.

---

## 12. Casos especiales (fase posterior)

### 12.1 Servicios de proveedores extranjeros (no domiciliados)
Vercel, Neon, Resend, Google Ads, Meta Ads, etc. Facturan desde el extranjero, sin comprobante peruano. En Perú, la **utilización de servicios prestados por no domiciliados** está gravada con IGV que **paga el usuario** (la empresa) y luego puede usar como crédito fiscal; además puede haber retenciones de renta según el servicio y los convenios. Registrarlos como facturas de proveedor tipo `non_domiciled` con estos campos; **definir el tratamiento con el contador** porque estos gastos existen desde el primer día del proyecto.

### 12.2 Importaciones
OC con **incoterm**, documentos de embarque, **DAM** (declaración aduanera), IGV y percepción de importación, derechos arancelarios, flete, seguro, agente de aduanas. Todos los costos de importación se **prorratean** a los productos (por valor, peso o cantidad) y suben su costo (revaloración, doc 13 §10.2). Requiere un documento de **liquidación de importación**.

---

## 13. Relación con la contabilidad

El ERP no será (por ahora) un sistema contable completo. Pero cada documento debe llevar lo necesario para que el contador lo registre sin volver a tipear:
- **Categoría de gasto** → mapeada a una **cuenta del Plan Contable General Empresarial (PCGE)**.
- **Centro de costo** (opcional: tienda, marketing, logística).
- **Exportación** periódica (CSV/Excel) de compras, pagos, detracciones y percepciones en el formato que pida el contador o su sistema.
- Más adelante: generación de **asientos contables** desde los documentos.

---

## 14. Indicadores

| Indicador | Fórmula / uso |
|-----------|---------------|
| **DPO** (días promedio de pago) | Promedio de días entre factura y pago |
| Pagos a tiempo | Cuotas pagadas hasta su vencimiento / total |
| Descuentos por pronto pago aprovechados | S/ ahorrados vs disponibles |
| **Match automático** | Facturas sin excepción / total |
| Ciclo OC → recepción | Días reales vs prometidos por proveedor |
| **OTIF del proveedor** | Entregas completas y a tiempo / entregas |
| Calidad del proveedor | Unidades rechazadas / recibidas |
| Gasto por proveedor y categoría | Concentración y negociación |
| Variación de precio de compra | Precio actual vs anterior por SKU |
| Detracciones vencidas | Debe ser 0 |

---

## 15. Controles internos (resumen)

- Separación de funciones y prohibición de aprobar lo propio (§1.1).
- Aprobación por montos de OC y de lotes de pago.
- Match de 3 vías antes de pagar; excepciones bloquean el pago.
- Verificación independiente de cuentas bancarias (§2.1).
- Duplicados imposibles (índice único por comprobante).
- Bancarización y detracciones validadas antes de marcar como pagado.
- Periodos cerrados no editables.
- **Auditoría** de cada cambio (`audit_log`).
- Revisión de proveedores vinculados a empleados (conflicto de interés).

---

## 16. Modelo de datos (erp_db)

**`purchasing`**
| Tabla | Contenido clave |
|-------|-----------------|
| `suppliers` | RUC, razón social, tipo, estado SUNAT (activo/habido, fecha de consulta), condiciones de pago, moneda, flags tributarios, estado |
| `supplier_contacts`, `supplier_documents` | |
| `supplier_bank_accounts` | Banco, moneda, número, CCI, tipo (`regular`/`detraction`), estado de verificación, verificado por/cuándo |
| `supplier_products` | SKU, código del proveedor, precio, moneda, cantidad mínima, unidad de compra, tiempo de entrega |
| `purchase_requisitions`, `purchase_requisition_lines` | Opcional |
| `rfqs`, `rfq_quotes` | Opcional |
| `purchase_orders`, `purchase_order_lines`, `purchase_order_revisions` | Snapshot de totales, estado, versión |
| `approval_rules`, `approvals` | Matriz y registro de aprobaciones (reutilizable para pagos) |
| `service_acceptances` | Conformidad de servicios |
| `goods_receipts`, `goods_receipt_lines` | (doc 13) + guía de remisión del proveedor |
| `supplier_returns` | Devoluciones a proveedor, con nota de crédito esperada |
| `supplier_evaluations` | Métricas por periodo |

**`payables`**
| Tabla | Contenido clave |
|-------|-----------------|
| `supplier_invoices` | Tipo, serie, número (**único** por RUC emisor), fechas (emisión, recepción, vencimiento), moneda, tipo de cambio, totales e impuestos, forma de pago, periodo tributario, crédito fiscal, estado de validación SUNAT, estado de match, disconformidad, cedida a factoring |
| `supplier_invoice_lines` | Línea, vínculo a línea de OC y de recepción, categoría de gasto, centro de costo |
| `supplier_invoice_files` | XML, PDF, CDR |
| `invoice_matches` | Resultado del match por línea, diferencias, excepción, resuelto por |
| `payables` / `payable_installments` | Cuotas con vencimiento, monto, saldo, estado |
| `supplier_advances`, `advance_applications` | Anticipos y su aplicación |
| `detraction_types` | Código SUNAT, %, monto mínimo, vigencia |
| `detractions` | Factura, tipo, monto, fecha límite, constancia, fecha de depósito, estado |
| `perceptions`, `withholdings` | Percepciones recibidas y retenciones practicadas |

**`treasury`**
| Tabla | Contenido clave |
|-------|-----------------|
| `company_bank_accounts` | Cuentas propias |
| `payment_batches` | Lote, estado, preparado/aprobado por |
| `supplier_payments` | Origen, destino, medio, número de operación, monto, moneda, tipo de cambio, comisión, estado |
| `payment_allocations` | Pago ↔ cuota (muchos a muchos) |
| `bank_statements`, `bank_statement_lines` | Extractos importados |
| `bank_reconciliations` | Línea del extracto ↔ pago / cobro / comisión |
| `exchange_rates` | Fecha, moneda, compra, venta, fuente |
| `fx_differences` | Diferencias de cambio registradas |

**Contabilidad / SUNAT**
| Tabla | Contenido clave |
|-------|-----------------|
| `expense_categories`, `cost_centers`, `account_mappings` (PCGE) | |
| `tax_periods` | Periodo, estado (`open`/`closed`) |
| `sire_purchase_proposals`, `sire_proposal_lines` | Propuesta importada y resultado de la conciliación |

---

## 17. Decisiones (tomadas 2026-11-29)

| # | Tema | Decisión |
|---|------|---------------|
| 1 | Alcance del MVP de compras (fase 4 — operación interna) | Proveedores, OC con aprobación por monto, recepción, registro de facturas con match de 3 vías, cuentas por pagar con cuotas, pagos registrados, detracciones y validación de bancarización |
| 2 | Para después | Solicitudes, cotizaciones, archivo de pagos masivos, conciliación SIRE automática, importaciones (hechas en la fase 6: doc 20), asientos contables |
| 3 | Ingreso de facturas | Importar **XML** (no tipear) y validar en SUNAT |
| 4 | Tolerancias del match | Cantidad exacta; precio ±1 % o S/ 1 por línea |
| 5 | Aprobaciones | OC: < S/ 5 000 `manager`, ≥ S/ 5 000 `admin`. Pagos: siempre control dual |
| 6 | Ejecución de pagos | Pagar en la banca por internet y registrar con número de operación |
| 7 | Monedas | PEN y USD con tipo de cambio diario |
| 8 | Contabilidad | ~~Sin módulo contable~~ **Reemplazada** por doc 16 §15: asientos automáticos desde los módulos + exportación al sistema del contador (fase A); mayor, estados financieros y libros electrónicos en el ERP (fase B). Las categorías de gasto siguen mapeadas al PCGE |
| 9 | Cuentas bancarias de proveedores | Verificación independiente obligatoria antes de pagar |
| 10 | Servicios extranjeros (Vercel, etc.) | Registrarlos desde el inicio como proveedores no domiciliados; tratamiento definido por el contador |

## Fuentes consultadas (noviembre 2026)

- El Peruano — [SUNAT extiende plazo del SIRE para empresas con ingresos superiores a 2 300 UIT](https://elperuano.pe/noticia/299237-sunat-extiende-plazo-del-sire-para-empresas-con-ingresos-superiores-a-2300-uit)
- SUNAT — [RS 000125-2026/SUNAT](https://www.sunat.gob.pe/legislacion/superin/2026/000125-2026.pdf)
- Gestión — [SUNAT ajusta cronograma del SIRE](https://gestion.pe/economia/sunat-ajusta-cronograma-del-sistema-integrado-de-registros-electronicos-noticia/)
- SUNAT — [RSNATI 000032-2026](https://www.sunat.gob.pe/legislacion/superAdjunta/rsnati/2026/rsnati-000032-2026.pdf)
- Modelo.pe — [Cómo funcionan las detracciones (SPOT) en 2026](https://modelo.pe/blog/como-funcionan-las-detracciones-spot-sunat-2026/)
- Perú Gestiona — [Detracciones SUNAT 2026](https://perugestiona.pe/tramites-sunat/detracciones-sunat/)
- Perú Gestiona — [Bancarización en Perú 2026](https://perugestiona.pe/?p=1268)
- Modelo.pe — [Disconformidad del adquirente sobre factura negociable](https://modelo.pe/comunicacion-de-disconformidad-del-adquirente-sobre-factura-negociable/)
- CMS — [Cómo cobrar una factura negociable](https://cms.law/en/per/publication/como-cobrar-una-factura-negociable)
- El Peruano — [Factura electrónica negociable: pasos y requisitos para su cobranza](https://elperuano.pe/noticia/223368-factura-electronica-negociable-revisa-aqui-cuales-son-los-pasos-y-requisitos-para-su-cobranza)
- SUNAT Orientación — [Régimen de Percepciones - Venta Interna](https://orientacion.sunat.gob.pe/02-regimen-de-percepciones-venta-interna)
- SUNAT — [¿Qué es el régimen de percepciones?](https://emprender.sunat.gob.pe/principales-impuestos/impuesto-general-las-ventas-igv/regimen-percepciones-igv)
- SUNAT — [RS 058-2006 Régimen de percepciones del IGV](https://www.sunat.gob.pe/legislacion/superin/2006/058.htm)
