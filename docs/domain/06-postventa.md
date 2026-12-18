# 06 — Postventa

La postventa decide si el cliente vuelve. Incluye: devoluciones, cambios, reembolsos, garantías, reclamos, soporte y el seguimiento comercial después de la entrega.

## 1. Marco en Perú (resumen, detalle en doc 10)

- El Código de Protección y Defensa del Consumidor (Ley 29571) protege la **idoneidad**: si el producto es defectuoso o no corresponde a lo ofrecido, el cliente tiene derecho a **reparación, reposición o devolución del dinero**.
- No hay un "derecho de arrepentimiento" general amplio para compras online como en otros países; por eso la **política de cambios y devoluciones voluntaria** (ej. 30 días por "no me gustó") es una decisión comercial, pero **una vez publicada es obligatoria** y debe ser clara y accesible.
- El **Libro de Reclamaciones virtual** es obligatorio y visible permanentemente (§6).
- El DL 1729 (2026) exige mecanismos de reclamo **accesibles, efectivos y operativos** en el comercio electrónico.

> Validar la política de devoluciones con un abogado antes de publicarla.

## 2. Tipos de garantía

| Garantía | Origen | Ejemplo |
|----------|--------|---------|
| **Legal** | La ley: el producto debe ser idóneo | Falla de fábrica al llegar |
| **Explícita** | Lo que la tienda o el fabricante ofrece por escrito | "12 meses de garantía" |
| **Implícita** | Lo que razonablemente se espera del producto | Una mochila debe soportar uso normal |

Modelar en el producto: `warrantyMonths`, `warrantyProvider` (tienda/fabricante), `warrantyTerms`.

## 3. Devoluciones (RMA — Return Merchandise Authorization)

### 3.1 Flujo
```
requested ──► approved ──► awaiting_shipment ──► in_transit ──► received ──► inspected ──► resolved ──► closed
    │             │                                                              │
    └► rejected   └► cancelled (cliente desiste)                                └► rejected_after_inspection
```
1. **Solicitud** (e-commerce): el cliente elige pedido, **líneas y unidades**, motivo, comentario y fotos. Ve el reembolso estimado.
2. **Aprobación**: automática (reglas: dentro del plazo, motivo "talla", producto no excluido) o manual.
3. **Logística inversa**: el cliente lleva a agencia/tienda o se programa recojo; se genera guía.
4. **Recepción e inspección** (ERP): estado del producto (`resellable`, `damaged`, `defective`), decisión de stock (vuelve a inventario, merma, cuarentena, a proveedor).
5. **Resolución**: reembolso, saldo a favor, cambio, reparación o rechazo justificado.
6. **Cierre** con comunicación al cliente.

### 3.2 Motivos (catálogo)
Política decidida: **30 días desde la entrega** (doc 12 §6). Es la política `return_window_days` del ERP (`settings`, con vigencia): rige la que estaba vigente **cuando el cliente compró**, aunque luego cambie (doc 17 §3.6).

| Motivo | ¿Quién paga el envío de retorno? | ¿Vuelve a stock? |
|--------|----------------------------------|------------------|
| Producto defectuoso | Tienda | No (defectuoso → proveedor/merma) |
| Producto equivocado / no coincide con la descripción | Tienda | Sí, si está intacto |
| Llegó dañado | Tienda (reclamar al courier) | No |
| Talla / no le quedó | Cliente | Sí |
| Cambió de opinión | Cliente | Sí |
| Llegó tarde | Tienda | Sí |

### 3.3 Reglas de elegibilidad
- Plazo desde la **entrega** (no desde la compra).
- Exclusiones declaradas: ropa interior, productos de higiene abiertos, personalizados, digitales descargados, perecibles.
- Condición: con etiquetas, sin uso, empaque original (para devoluciones voluntarias; no aplica a defectos).
- Límite de cantidad: no devolver más unidades de las compradas menos las ya devueltas.

### 3.4 Monto a reembolsar
```
Σ precio efectivo de las unidades devueltas   (precio − descuentos prorrateados, doc 03)
+ envío original    (solo si el motivo es responsabilidad de la tienda o se devuelve todo el pedido, según política)
− cargo por reposición (si la política lo establece y está informado)
− valor referencial del regalo no devuelto (si la política de la promoción lo establece)
```
Todo en céntimos, mismo redondeo que el pedido.

### 3.5 Cómo funciona hoy (fase 3)

- **Solicitud** (`back-ecommerce`, módulo `returns`): el cliente (o el invitado con el token del pedido) ve qué puede devolver por línea —lo entregado según `ShipmentDelivered`, menos lo ya pedido en devoluciones vigentes, dentro de **30 días desde la entrega** (fecha de Lima); los regalos no se devuelven— y pide líneas y unidades con un motivo del catálogo (`return_reasons`) y un comentario, **obligatorio** si el motivo es un defecto o no es reponible. `Idempotency-Key` obligatoria. Número correlativo por tienda y correo de constancia.
- **Monto**: precio efectivo prorrateado de las unidades (total e IGV de la línea por unidad, el resto al último) más el **envío cobrado, una sola vez por pedido**, si el motivo es responsabilidad de la tienda. Sin cargos de reposición ni descuento de regalos por ahora.
- **Aprobación**: automática si el motivo es reponible (talla, cambio de opinión, producto equivocado, llegó tarde); si no (defectuoso, llegó dañado), la decide atención al cliente (`ecommerce:returns.manage`) aprobando o rechazando con motivo. El cliente puede desistir mientras esté `requested`. Aprobada → `ReturnRequested@1` al ERP y correo con las instrucciones.
- **Recepción e inspección** (`back-erp`, módulo `returns`): `ReturnRequested` abre la recepción `DEV-<n>` (`awaiting`) con el almacén del despacho y el **costo con que salió** cada línea. El almacén (`erp:returns.inspect`) registra la llegada y, por ítem, la condición (`resellable`/`damaged`/`defective`), si se acepta y el destino (`stock` solo si es revendible, `quarantine`, `scrap` → dañado, `supplier` → cuarentena); lo rechazado exige nota. Lo aceptado entra al inventario con un documento `customer_return` (**SUNAT 05**) al costo de salida, sube `quantity_returned` del pedido de venta y sale `ReturnInspected@1`.
- **Resolución**: la tienda fija el monto aprobado (solo lo aceptado, más el envío si corresponde). Sin nada aceptado queda `rejected_after_inspection` (correo `return_rejected`); con algo aceptado, el cliente recibe el resultado con el monto a reembolsar y lo que no se aceptó con su nota (`return_inspected`). El personal reembolsa con `ecommerce:payments.refund` (Culqi, reembolso parcial vinculado a la devolución); confirmado el reembolso, la devolución queda `resolved` y sale `RefundCompleted@1` con lo reembolsado por línea e IGV.
- **Nota de crédito** (`back-erp`, módulo `billing`): `RefundCompleted` emite una **nota de crédito parcial motivo 07** (devolución por ítem) sobre la boleta o factura, con los montos que reembolsó la tienda; idempotente por reembolso. Un reembolso manual desde el backoffice (sin devolución ni cancelación) emite una nota **por el monto** (motivo 04, doc 15 §5.4).
- **Pendiente**: exclusiones por producto, fotos (`return_media`), logística inversa con courier (guía, recojo), desistir después de aprobada, saldo a favor y cambios, notas de crédito de reembolsos sin devolución, confirmar con el contador **06 vs 07** cuando se devuelve todo, costo del retorno redondeado al céntimo y almacén tomado del despacho de la primera línea.

## 4. Reembolsos

| Medio | Cuándo |
|-------|--------|
| **Al medio de pago original** (reembolso Culqi total/parcial) | Por defecto para pagos con tarjeta; el banco puede tardar días en reflejarlo — informarlo |
| **Saldo a favor** (store credit) | Si el cliente lo elige (incentivo: +5 % extra); se queda el dinero en la tienda |
| **Transferencia bancaria** | Para pagos que no admiten reembolso automático (efectivo). Los datos bancarios los ingresa el cliente; tratarlos como dato sensible |
| **Gift card / puntos** | Se devuelven al mismo medio interno |

Si el pedido se pagó con varios medios (gift card + tarjeta), el reembolso sigue un **orden definido** (recomendado: primero a la tarjeta hasta su monto, luego al medio interno).

Cada reembolso:
- Se vincula a la devolución/cancelación que lo originó.
- Dispara en el ERP una **nota de crédito electrónica** que referencia la boleta/factura original (doc 10).
- Se concilia (doc 04).

## 5. Cambios

Un cambio = **devolución + nuevo envío**:
- **Mismo precio** (otra talla/color): se crea un pedido de reemplazo a S/ 0 vinculado a la devolución. Se puede **despachar antes de recibir** lo devuelto para clientes confiables (riesgo controlado).
- **Distinto precio**: el cliente paga la diferencia (nuevo pago) o se reembolsa la diferencia.
- Si no hay stock del reemplazo: ofrecer reembolso o saldo a favor.

## 6. Libro de Reclamaciones virtual

Obligatorio para la tienda online, con **enlace visible y permanente** en el sitio.

### 6.1 Reclamo vs queja
| Tipo | Definición | Ejemplo |
|------|-----------|---------|
| **Reclamo** | Disconformidad relacionada con los **productos o servicios** | "El producto llegó roto" |
| **Queja** | Malestar o descontento con la **atención** al público, no relacionado con el producto | "Me atendieron mal por WhatsApp" |

### 6.2 Datos de la hoja de reclamación
- Datos del proveedor (razón social, RUC, dirección) — fijos en la hoja.
- **Número correlativo** y **fecha**.
- Consumidor: nombre, documento de identidad, domicilio, teléfono, email; padre/madre o apoderado si es menor de edad.
- Bien contratado: producto o servicio, **monto reclamado**, número de pedido (opcional).
- Detalle del reclamo/queja y **pedido del consumidor**.
- Respuesta y acciones del proveedor, con fecha.

### 6.3 Reglas de operación
- **No exigir requisitos indebidos**: no obligar a tener cuenta, iniciar sesión ni ingresar el número de pedido para registrar un reclamo (Indecopi ha sancionado esto).
- Al registrar: **copia inmediata** al email del consumidor con el correlativo.
- Respuesta en un plazo de **15 días hábiles improrrogables** (sin sábados, domingos ni feriados) — calcular `dueDate` con el calendario de feriados.
- Conservar los registros el plazo que exija la norma (verificar plazo vigente).
- En el ERP: bandeja con semáforo de vencimiento, responsable asignado, historial de acciones, respuesta enviada por el medio que eligió el consumidor.
  - **Implementación actual (2026-12-17):** la **hoja y la respuesta son de la tienda** (única e inmutable; el correo sale de ahí): la revisión, la respuesta y el cierre se registran en el backoffice del e-commerce (`ecommerce:complaints.manage`). El ERP abre la gestión interna con `ComplaintFiled` (`complaint_cases`) y recibe cada cambio de estado con `ComplaintUpdated` (foto con respuesta y versión; las atrasadas se descartan). En el ERP (`erp:complaints.manage`): bandeja con semáforo (vencidas, por vencer ≤ 3 días, respondidas a tiempo o tarde), **responsable** (usuario activo que gestiona reclamos) e **historial de acciones** solo de inserción (notas internas, contactos con el consumidor, remedios ofrecidos, asignaciones y los cambios de estado de la tienda).
- Un reclamo **no reemplaza** a la devolución: el agente puede iniciar un RMA, reembolso o cupón de compensación desde el reclamo.

## 7. Contracargos (chargebacks)

El cliente desconoce el cobro ante su banco. Registrar la disputa (`disputed`), adjuntar evidencia (prueba de entrega, IP, comunicaciones) en el plazo del procesador y registrar el resultado. Muchos contracargos → revisar antifraude.

## 8. Seguimiento postventa (relación)

Secuencia típica después de la entrega (requiere consentimiento si es comercial, doc 09):

| Momento | Acción | Tipo |
|---------|--------|------|
| Entrega | Confirmación de entrega + cómo usar / cuidar el producto | Transaccional |
| +3–7 días | **Solicitud de reseña** del producto (doc 07) | Transaccional/relacional |
| +7–14 días | **Encuesta NPS** (doc 07) | Relacional |
| Según consumo | Recordatorio de **reposición** (consumibles: "tu café se está acabando") | Marketing |
| +30 días | Recomendaciones / **venta cruzada** | Marketing |
| +90–180 días sin compra | **Win-back** (recuperar al cliente) | Marketing |

## 9. Soporte

Para el MVP: contacto por email/WhatsApp y notas internas en el pedido. Más adelante, un módulo de **tickets** (`SupportTicket`: canal, pedido, categoría, prioridad, SLA, conversación) o integración con un helpdesk externo.

## 10. Implicancias para la base de datos

**ecommerce_db**
- `return_requests` (pedido, cliente, estado, motivo, comentario, método de retorno, reembolso estimado, `version`).
- `return_request_items` (línea del pedido, cantidad, motivo por ítem, condición declarada).
- `return_media` (fotos).
- `refunds` (doc 04), `store_credit_transactions` (doc 08).
- `complaints` (correlativo **único y secuencial**, tipo `claim/grievance`, datos del consumidor, monto, detalle, pedido del consumidor, `filedAt`, `dueAt`, estado, respuesta, `respondedAt`).
- `disputes` (pago, motivo, montos, plazos, evidencia, resultado).

**erp_db**
- `return_receipts` (recepción física, inspección por ítem, decisión de stock).
- `credit_notes` (en `billing`).
- `complaint_cases` (gestión interna: responsable, acciones, notas).
- `warranty_claims` (opcional más adelante).
