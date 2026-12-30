# 08 — Clientes y fidelización

## 1. Cliente

### 1.1 Datos
| Dato | Notas |
|------|-------|
| Email | Único, normalizado (minúsculas). Verificado sí/no |
| Teléfono | Formato E.164 (`+51 9XX XXX XXX`). Clave en Perú (WhatsApp, courier) |
| Nombres y apellidos | |
| Tipo y número de documento | DNI / CE / pasaporte / RUC (persona con negocio). Necesario para boleta y reclamos |
| Fecha de nacimiento | **Opcional**, solo si se usa (promoción de cumpleaños) |
| Libreta de direcciones | Varias, con predeterminada de envío y de facturación |
| Datos de empresa | Para facturas recurrentes: RUC, razón social, dirección fiscal |
| Estado | `active`, `blocked` (fraude), `anonymized` (eliminado) |
| Origen | Registro, checkout invitado, importación, referido |

**Minimización de datos** (Ley 29733): no pedir lo que no se usa (ej. género, si no hay un fin concreto).

### 1.2 Invitados
Un pedido como invitado guarda email y datos en el pedido, sin cuenta. Si luego se crea una cuenta con **ese email verificado**, se le vinculan los pedidos anteriores (y sus devoluciones): al verificar el correo, al restablecer la contraseña y en cada login con el correo ya verificado, así también entran los pedidos que hizo después sin iniciar sesión. Queda en el historial del pedido (`order.linked_to_account`, solo para el personal) y el enlace de invitado deja de servir. Mientras no se vincule, el invitado sigue su pedido con el enlace firmado de sus correos o buscándolo por número y correo (doc 05 §6.5).

### 1.3 B2B (más adelante)
Clientes empresa con RUC, varios usuarios, lista de precios propia, crédito/plazo de pago. Dejar `customerType` (`person`/`company`) preparado.

## 2. Protección de datos personales (Ley 29733 y reglamento DS 016-2024-JUS)

### 2.1 Consentimientos
Registrar cada consentimiento como un **hecho** (no un booleano que se sobreescribe):

| Campo | Ejemplo |
|-------|---------|
| Finalidad | `terms`, `privacy`, `marketing_email`, `marketing_whatsapp`, `marketing_sms`, `profiling`, `third_party_sharing` |
| Acción | `granted` / `revoked` |
| Versión del texto | `privacy-v3` |
| Fecha, canal, IP, user-agent | Prueba ante la autoridad |

Estado actual = último evento por finalidad. El consentimiento de marketing es **separado, libre y no premarcado**.

### 2.2 Derechos ARCO
| Derecho | Implementación |
|---------|----------------|
| **Acceso** | Exportar los datos del cliente (JSON/PDF) |
| **Rectificación** | Editar perfil; solicitudes al soporte |
| **Cancelación** | "Eliminar cuenta" → **anonimizar** datos personales; conservar pedidos, comprobantes y reclamos con datos mínimos por obligaciones legales/tributarias |
| **Oposición** | Revocar marketing en 1 clic, centro de preferencias |

Registrar las solicitudes ARCO (`DataSubjectRequest`: tipo, fecha, plazo, estado, respuesta).

**Implementación actual (2026-12-17)** (`customers` del e-commerce y `sales` del ERP):
- **Desde la cuenta:** «Descargar mis datos» (JSON con perfil, direcciones, empresas, consentimientos, pedidos, devoluciones, reclamos y solicitudes ARCO; se registra como acceso atendido) y «Eliminar mi cuenta» (pide la contraseña; se registra como cancelación atendida y anonimiza al instante).
- **Desde el backoffice** (`ecommerce:customers.data_requests`): solicitudes que llegan por otro canal (correo, carta), vinculadas a la cuenta por correo si existe; estados `received` → `in_progress` → `completed`/`rejected` con respuesta obligatoria, concurrencia con `version` y semáforo de vencidas. Atender una **cancelación** anonimiza; la rectificación y la oposición se atienden con las herramientas que ya existen (perfil, consentimientos) y la solicitud deja constancia.
- **Plazos:** días hábiles desde el día siguiente a la recepción (fecha de Lima, sin feriados): **20** para acceso y **10** para los demás. ⚠️ Validar con el abogado contra el reglamento vigente (DS 016-2024-JUS).
- **No se cancela mientras haya algo en curso:** pedidos sin pagar, pagados y no entregados, o devoluciones abiertas (409 con el detalle). El titular puede volver a pedirlo al terminar.
- **Qué se anonimiza** (pedidos de la cuenta **y** los de invitado con el mismo correo): correo (`anonimizado+<id>@anonimizado.invalid`), nombre, teléfono, documento y fecha de nacimiento del perfil; contacto, dirección exacta, nota, IP y user agent de los pedidos; correo de carritos, canjes y suscripciones; variables y destinatario del registro de correos (los pendientes se cancelan). Se **borran** credencial, sesiones, verificaciones, direcciones, empresas, preferencias, listas de deseos, segmentos y notas internas.
- **Qué se conserva** por obligación legal o como prueba: datos fiscales del comprobante (documento, nombre o razón social, domicilio fiscal), el distrito de entrega, las hojas del Libro de Reclamaciones y sus correos, los consentimientos (evidencia solo de inserción), la propia solicitud ARCO con el correo del titular (prueba de que se atendió) y la lista de supresión.
- **ERP:** si había pedidos pagados, `CustomerAnonymized@1` lleva sus ids; el ERP anonimiza la dirección de entrega (queda el Ubigeo), el correo y teléfono del comprobante y de los clientes B2C, quién recibió los despachos, las recepciones de devolución y el correo de los comprobantes emitidos (no es dato fiscal). Si vuelve a comprar, el cliente B2C se reactiva con los datos nuevos. El mismo correo puede registrarse de nuevo.
- **Deuda conocida:** los eventos ya publicados del outbox (ambos backends) llevan datos personales hasta que la purga diaria los borra, a los 30 días de entregados (módulo `retention`, §3.10 del doc 17); el JWT de acceso emitido antes de anonimizar vale hasta 15 min, pero el perfil ya responde 404; reseñas, fidelización y marketing se cubrirán al implementarlos (fase 5).

### 2.3 Otras obligaciones a verificar con el abogado
- Política de privacidad: finalidades, plazo de conservación, destinatarios, **transferencias internacionales** (los datos se alojan en Vercel/Neon/Resend fuera de Perú → informarlo).
- Inscripción del banco de datos ante la Autoridad Nacional de Protección de Datos Personales, si corresponde.
- Medidas de seguridad (cifrado en tránsito y reposo, control de accesos, logs).

## 3. Segmentación

### 3.1 Segmentos
- **Estáticos**: lista manual (clientes de un evento).
- **Dinámicos**: reglas sobre métricas (`totalSpent > 1000 AND lastOrderAt < hoy − 90 días`). Se recalculan periódicamente (job nocturno) y se guardan las membresías para consultas rápidas.

Los segmentos alimentan: elegibilidad de promociones (doc 03), campañas (doc 09) y listas de precios (doc 01).

### 3.2 Métricas por cliente (desnormalizadas)
`ordersCount`, `totalSpent`, `averageOrderValue`, `firstOrderAt`, `lastOrderAt`, `returnsCount`, `returnRate`, `lifetimeMargin`, `npsLastScore`, `rfmSegment`. Se actualizan por eventos (pedido pagado, devolución) y un job de recálculo.

### 3.3 RFM
| Dimensión | Mide | Puntaje |
|-----------|------|---------|
| **R**ecencia | Días desde la última compra | 1–5 (quintiles; 5 = más reciente) |
| **F**recuencia | Número de pedidos en el periodo | 1–5 |
| **M**onetario | Gasto en el periodo | 1–5 |

Segmentos típicos: **Campeones** (5-5-5), **Leales**, **Potenciales leales**, **Nuevos**, **Prometedores**, **Necesitan atención**, **En riesgo** (antes buenos, ya no compran), **No se pueden perder**, **Hibernando**, **Perdidos**. Cada segmento tiene una acción (VIP, win-back, bienvenida).

### 3.4 CLV (valor de vida del cliente)
Histórico: margen bruto acumulado del cliente. Predictivo (más adelante): `AOV × frecuencia anual × años esperados × margen`. Sirve para decidir cuánto invertir en recuperar o adquirir clientes.

### 3.5 Decisiones (2026-12-24, módulo `segments`)
- **Perfilamiento con consentimiento** (Ley 29733): las métricas y el RFM se calculan para todos los clientes no anonimizados (análisis interno), pero **solo entran a un segmento dinámico** —que alimenta promociones y, más adelante, campañas— los clientes activos cuyo último consentimiento `profiling` es otorgado. Al retirarlo, salen en la siguiente corrida. Los segmentos **estáticos** (listas manuales, p. ej. asistentes a una feria) no lo exigen. ⚠️ Validar el criterio con el abogado.
- **Métricas** (`customer_metrics`, Vercel Cron diario 06:15 de Lima): pedidos pagados no cancelados, gasto neto (total − devuelto − contracargos perdidos), ticket promedio, primera y última compra, pedidos y gasto de los últimos 365 días, devoluciones vigentes y último puntaje NPS. El margen (`lifetime_margin_cents`) queda vacío: el costo vive en el ERP.
- **RFM**: recencia = fecha de Lima de la última compra; frecuencia y monto = pedidos y gasto de los últimos 365 días. Puntaje 1–5 por posición entre los clientes que alguna vez compraron: `1 + ⌊5 × (puesto − 1) / N⌋` con empates en el mismo puesto (`RANK()`), así el valor más bajo es 1 y dos clientes iguales nunca quedan en quintiles distintos. El segmento sale de la recencia y de `fm = ⌊(F + M + 1) / 2⌋` con la tabla de 10 segmentos de §3.3 (Campeones, Leales, Potenciales leales, Nuevos, Prometedores, Necesitan atención, No se pueden perder, En riesgo, Hibernando, Perdidos), que cubre las 25 combinaciones.
- **Reglas de los dinámicos**: `all`/`any` de 1 a 10 condiciones sobre pedidos, gasto (total y del año), ticket promedio, devoluciones, días desde la última y la primera compra y desde el registro, último NPS, saldo de puntos, segmento RFM, tipo de cliente y consentimiento de correos de marketing. Se recalculan cada noche (después de las métricas), al cambiar las reglas o reactivarse y a pedido; la vista previa cuenta cuántos cumplirían hoy sin guardar nada.
- **Promociones por segmento** (doc 03): la elegibilidad admite hasta 20 segmentos (implica cuenta); el cliente debe ser miembro de alguno **activo**. Un segmento inactivo no da acceso ni se recalcula; los segmentos no se borran.
- Permisos: ver con `ecommerce:customers.read`, crear y editar con `ecommerce:marketing.write` (rol `marketing`).
- **ARCO**: la descarga trae las métricas y los segmentos; la anonimización borra métricas y membresías.
- Pendiente: segmentar banners y listas de precios, CLV predictivo y cumpleaños (el perfil aún no deja cargar la fecha de nacimiento).

## 4. Programa de puntos (fidelización)

### 4.1 Reglas
| Aspecto | Ejemplo | Decisión a documentar |
|---------|---------|----------------------|
| Acumulación | 1 punto por cada S/ 1 **pagado** | ¿Sobre total con o sin envío? ¿Antes o después de descuentos? Recomendado: sobre lo pagado en productos, sin envío |
| Estado del punto | `pending` hasta que vence el plazo de devolución → `available` | Evita ganar puntos y devolver |
| Canje | 100 puntos = S/ 1 | Mínimo de canje, máximo % del pedido |
| Expiración | 12 meses desde que se ganaron | Por **lotes** (FIFO): se consumen primero los que vencen antes |
| Acciones extra | Registro, reseña, cumpleaños, referido | Puntos fijos por acción |
| Niveles | Bronce / Plata / Oro por gasto anual | Beneficios: multiplicador, envío gratis, acceso anticipado |
| Reversión | Devolución → se revierten los puntos ganados por esas unidades | Si ya los gastó: saldo negativo o descontar del reembolso (definir) |

### 4.2 Libro mayor (ledger) — patrón obligatorio
**Nunca** guardar solo un "saldo" que se actualiza. Cada movimiento es una fila inmutable:
```
PointsTransaction: customer, tipo (earn | redeem | expire | revert | adjust | bonus),
                   puntos (+/−), lote de origen, pedido/devolución, fecha de vencimiento, motivo, creado por
```
Saldo = suma de transacciones (cacheado en la cuenta y verificable). Ajustes manuales con motivo y usuario.

Los puntos son un **pasivo** para el negocio (deuda con el cliente): reportar puntos emitidos, canjeados, vencidos y vigentes. Tratamiento contable/tributario con el contador.

### 4.3 Decisiones (2026-12-23, módulo `loyalty`)
- **Acumulación**: 1 punto por S/ 1 (configurable, hasta 4 decimales) sobre lo **pagado en productos**: total − (envío − descuento de envío) − lo devuelto − contracargos perdidos, hacia abajo. Los descuentos ya están restados (se paga menos, se gana menos).
- **Pendiente → disponible**: no se guardan puntos `pending`. Los puntos se **escriben al cerrarse el pedido** (`completed`, pasado el plazo de devolución tras la entrega; Cron de `orders`): un Cron diario de `loyalty` da el `earn` de cada pedido cerrado, una sola vez (índice único por cuenta y pedido). Mientras tanto, la cuenta muestra «por llegar» con los pedidos pagados sin cerrar. Solo acumulan los pedidos pagados desde la **primera activación** del programa (`started_at`). La columna `pending_days` de `loyalty_programs` queda sin uso.
- **Canje**: por un **cupón personal** de monto fijo (doc 03), no como medio de pago: el cliente elige uno de los montos del programa (p. ej. 500/1 000/2 000/5 000 puntos; 100 puntos = S/ 1) y recibe un código `PTS…` de un solo uso, solo para su cuenta, que aplica en el carrito. Es un **descuento de pedido**, así que baja la base del IGV y no toca Culqi, pagos ni el ERP. El tope «% máximo del pedido» se vuelve la **compra mínima** del cupón (valor × 100 / %). El cupón vence a los `coupon_valid_days` (90 por defecto); si vence sin usarse, el Cron **devuelve los puntos**, y el cliente puede anular uno sin usar. Máximo 10 cupones sin usar a la vez. Las promociones del canje (`PUNTOS_<valor>_<mínimo>`, `managed_by = loyalty`) no se ven ni se editan en el backoffice de promociones y no pasan por la aprobación del ERP (es el dinero del cliente, no un descuento de la tienda). ⚠️ Confirmar con el contador que el canje como descuento es el tratamiento correcto en la boleta.
- **Expiración por lotes**: cada crédito es un lote con su vencimiento (`expiration_months`, 12 por defecto, o nunca); los débitos consumen **primero los que vencen antes** y **cada débito apunta a su lote** (`source_transaction_id`; un canje que toma de dos lotes son dos filas), así el Cron sabe en SQL qué queda de cada lote. Los puntos que vuelven de un cupón vencen cuando vencía el primero de sus lotes, pero al menos en 30 días.
- **Reversión**: si después del cierre se devuelve dinero (reembolso confirmado o contracargo perdido, en los últimos 90 días), el Cron revierte la diferencia, primero del lote del pedido y luego de los demás. **El saldo nunca queda negativo** ni se descuenta del reembolso: si ya se gastaron, se revierte lo que haya y el resto se condona.
- **Ajustes** del personal (`ecommerce:loyalty.manage`, roles `marketing` y `customer_service`) con motivo y autor; una resta no baja de cero.
- **Pasivo**: reporte de puntos por tipo en un periodo, saldo vigente con su valor al canje de hoy y puntos en cupones sin usar.
- **ARCO**: la cancelación de la cuenta pierde el saldo con un ajuste en el libro, cierra la cuenta y desactiva sus cupones sin usar; la descarga incluye los movimientos.
- Pendiente: acciones extra (registro, reseña, cumpleaños), niveles, referidos, correos (puntos ganados, por vencer), gift cards y saldo a favor (tratamiento tributario con el contador).

## 5. Referidos

- Cada cliente tiene un **código/enlace de referido**.
- El referido recibe un beneficio en su **primera compra** (cupón, doc 03).
- Quien refiere recibe la recompensa (puntos o saldo) **cuando la primera compra del referido se completa** y pasa el plazo de devolución.
- Antifraude: no autorreferirse (mismo email normalizado, teléfono, dirección, tarjeta), tope de recompensas por mes.
- Tabla `referrals` (referente, referido, código, estado `pending/qualified/rewarded/rejected`).

## 6. Tarjetas de regalo (gift cards)

| Aspecto | Regla |
|---------|-------|
| Emisión | Se **vende** como producto digital (o se emite como compensación/promoción) |
| Código | Largo, aleatorio, no adivinable; opcional PIN. Mostrar solo los últimos 4 caracteres en la interfaz |
| Saldo | Ledger de movimientos (`issue`, `redeem`, `refund`, `expire`, `adjust`) |
| Uso | Como **medio de pago**, parcial, en varios pedidos |
| Restricciones | No comprar gift cards con gift cards; no canjear por efectivo |
| Vencimiento | Definir y comunicar; verificar normativa vigente |
| Entrega | Email al destinatario con mensaje y fecha programada |

**Tributario**: vender una gift card no es vender un bien; el comprobante suele emitirse cuando se **canjea** por productos. Definirlo con el contador antes de activarlas (doc 10).

## 7. Saldo a favor (store credit)

Dinero del cliente dentro de la tienda: por devoluciones (si lo elige), compensaciones o ajustes. Mismo patrón de **ledger**. Se usa como medio de pago. Recomendado: sin vencimiento o con vencimiento largo y comunicado.

## 8. Patrón común: cuentas de valor

Puntos, gift cards y saldo a favor comparten estructura:
```
ValueAccount (tipo: points | gift_card | store_credit, dueño, moneda/unidad, saldo cacheado, estado)
  └─ ValueTransaction (inmutable: tipo, monto ±, referencia, lote, vence, creado por, creado en)
```
Uso concurrente seguro: bloquear la cuenta (`SELECT … FOR UPDATE`) o concurrencia optimista (`version`) al debitar.

## 9. Implicancias para la base de datos (ecommerce_db)

- `customers`, `customer_addresses`, `customer_companies`.
- `consents` (eventos; referencian la versión del texto en `legal_document_versions` del módulo `content`, doc 17 §3.3), `data_subject_requests`. La anonimización emite `CustomerAnonymized` hacia el ERP (doc 17 §3.10).
- `customer_metrics`, `segments`, `segment_rules`, `segment_memberships`.
- `loyalty_programs`, `loyalty_tiers`, `loyalty_rules`, `loyalty_accounts`, `loyalty_transactions`.
- `referral_codes`, `referrals`.
- `gift_cards` (código **hasheado** + últimos 4), `gift_card_transactions`.
- `store_credit_accounts`, `store_credit_transactions` (o tablas genéricas `value_accounts` / `value_transactions`).
- `customer_notes`, `customer_tags`.
