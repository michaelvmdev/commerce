# 09 — Comunicaciones (correos y notificaciones)

## 1. Transaccional vs marketing — la distinción legal

| | Transaccional (de servicio) | Marketing (comercial) |
|---|---|---|
| Propósito | Ejecutar lo que el cliente pidió | Promocionar, vender más |
| Ejemplos | Confirmación de pedido, envío, restablecer contraseña, comprobante | Newsletter, ofertas, carrito abandonado, recomendaciones |
| ¿Requiere consentimiento de marketing? | **No** | **Sí**, previo, expreso y revocable (Ley 29733 + Ley 32323 que prohíbe publicidad no consentida por email/llamadas) |
| ¿Se puede dar de baja? | No (son necesarios) | **Sí, en 1 clic** |
| Contenido promocional | Mínimo o nada | Libre |

Regla: un correo transaccional **no** debe convertirse en publicidad encubierta. Un "carrito abandonado" es **marketing**.

> El primer contacto para pedir consentimiento y los matices del nuevo reglamento son temas discutidos; validar el criterio con el abogado.

## 2. Canales

| Canal | Uso | Notas |
|-------|-----|-------|
| **Email** | Principal para todo | Proveedor: Resend (producción), Mailpit (local) |
| **WhatsApp** | Muy usado en Perú: estado del pedido, entrega | WhatsApp Business API: plantillas aprobadas por Meta, opt-in del cliente, costo por conversación |
| **SMS** | Códigos, avisos críticos | Costo alto, poco uso |
| **Web push / in-app** | Avisos en la cuenta del cliente | Centro de notificaciones en "Mi cuenta" |
| **Interno (ERP)** | Personal: stock bajo, pedido por preparar, reclamo por vencer | Email + panel |

## 3. Catálogo de comunicaciones transaccionales

| Dominio | Comunicación | Disparador |
|---------|-------------|------------|
| Cuenta | Bienvenida + verificar email | Registro |
| | Restablecer contraseña | Solicitud (enlace con expiración corta) |
| | Email/contraseña cambiados | Cambio (aviso de seguridad) |
| | Nuevo inicio de sesión / 2FA | Seguridad (ERP) |
| Pedido | **Confirmación del pedido** | `OrderPaid` (o `OrderPlaced` si el pago es asíncrono, con instrucciones de pago) |
| | Pago pendiente / código de pago por vencer | Pago asíncrono |
| | Pago rechazado (con enlace para reintentar) | `PaymentFailed` |
| | Pedido cancelado / cancelación parcial | `OrderCancelled` |
| Entrega | Pedido enviado (courier + tracking) | `ShipmentDispatched` |
| | En reparto hoy / entrega fallida / listo para recoger | Eventos del courier |
| | Entregado | `ShipmentDelivered` |
| Comprobante | **Comprobante electrónico** (PDF + enlace XML; también las notas de crédito) | `InvoiceIssued` |
| Postventa | Devolución solicitada / aprobada / revisada (monto a reembolsar) / rechazada | Estados del RMA / `ReturnInspected` |
| | Reembolso emitido (monto, medio, plazo de reflejo) | `RefundCompleted` |
| | Cambio enviado | Pedido de reemplazo |
| Reclamos | **Constancia del reclamo** (inmediata, con correlativo) | `ComplaintFiled` |
| | Respuesta al reclamo | Respuesta registrada |
| Opiniones | Solicitud de reseña · reseña publicada · respuesta de la tienda | Entrega + N días / moderación |
| | Encuesta NPS/CSAT | Reglas de encuestas (doc 07) |
| Valor | Gift card recibida · saldo a favor emitido · puntos por vencer | Ledger (doc 08) |
| Solicitudes | **Volvió a stock** · bajó de precio (si el cliente lo pidió explícitamente para ese producto) | `StockUpdated` / `PriceChanged` |

## 4. Marketing y automatizaciones (flujos)

| Flujo | Disparador | Secuencia típica | Sale del flujo si… |
|-------|-----------|------------------|--------------------|
| **Bienvenida** | Suscripción / registro con consentimiento | 0 h (cupón de bienvenida) · +2 d (marca/historia) · +5 d (más vendidos) | Compra |
| **Carrito abandonado** | Carrito inactivo con email y consentimiento | +1 h (recordatorio) · +24 h (prueba social, reseñas) · +72 h (cupón único) | Compra, vacía el carrito, baja |
| **Navegación abandonada** | Vio productos sin agregarlos (cliente identificado) | +4 h · +48 h | Compra |
| **Poscompra** | Pedido entregado | Cómo usarlo · reseña · venta cruzada | — |
| **Reposición** | Consumible comprado hace N días (según duración) | 1 aviso | Recompra |
| **Win-back** | Sin compras en 90–180 días | 3 correos espaciados, el último con incentivo | Compra |
| **Cumpleaños** | Mes del cumpleaños | 1 correo con cupón único | — |
| **VIP / niveles** | Sube de nivel | Bienvenida al nivel | — |
| **Campañas** | Manual (Cyber Wow, Día de la Madre) | Programadas a un segmento | — |

Componentes de un flujo: **disparador** (evento) → **esperas** → **condiciones** (sigue sin comprar) → **acción** (enviar plantilla) → **criterio de salida**.

### 4.1 Reglas de presión
- **Tope de frecuencia**: máximo N correos de marketing por cliente por semana (ej. 3).
- **Horario**: WhatsApp/SMS solo en horario razonable (`America/Lima`).
- **Prioridad**: si coinciden varios flujos, gana el de mayor prioridad (el carrito abandonado sobre el newsletter).
- **Listas de supresión**: rebotes duros, quejas de spam, bajas → nunca más marketing a esa dirección.

## 5. Centro de preferencias

Por canal (email, WhatsApp, SMS) y por tema (ofertas, novedades, recomendaciones, encuestas). Enlace en cada correo de marketing. Baja en **1 clic** (cabeceras `List-Unsubscribe` y `List-Unsubscribe-Post`, exigidas por Gmail y Yahoo para envíos masivos). Cada cambio se registra como evento de consentimiento (doc 08).

### 5.1 Decisiones de la implementación (2026-12-24, `back-ecommerce/marketing`)

- **Flujos implementados:** bienvenida, carrito abandonado, win-back y poscompra. Cada flujo tiene hasta 5 pasos (espera + plantilla de marketing + cupón personal opcional), una prioridad, un tema y un segmento opcional. Navegación abandonada, reposición, cumpleaños y VIP quedan pendientes: faltan los datos (navegación, duración del consumible, fecha de nacimiento, niveles).
- **Inscripción** por Vercel Cron cada 15 min, con una ventana de 7 días desde el disparo y nunca antes de activar el flujo (no se escribe a todo el histórico al activar). Hay una inscripción por flujo y contexto: cliente, carrito, último pedido o pedido.
- **Antes de cada paso** se vuelve a mirar todo: cuenta activa, último consentimiento `marketing_email` otorgado, tema no desactivado, dirección no suprimida y tope semanal (por defecto 3 correos de marketing en 7 días, editable de 0 a 20). Al llegar al tope, el paso **se posterga 24 h** en lugar de perderse.
- **Salidas** del flujo: compra (salvo en poscompra), carrito cerrado o vaciado, flujo desactivado, sin consentimiento, tema desactivado, dirección suprimida, cupón no disponible y anonimización.
- **Campañas:** contenido propio versionado como plantilla `campaign_<código>`. El contenido debe incluir `{{unsubscribeUrl}}`. Las campañas pasan por borrador → programada → en envío → enviada, o se cancelan. Los destinatarios son una **foto** tomada al empezar el envío y se mandan en lotes de 500 con las mismas reglas de audiencia y tope.
- **Baja en un clic:** el enlace lleva un token HMAC con el id del cliente (no el correo), que no vence. Cada correo de marketing trae las cabeceras `List-Unsubscribe` (a `<tienda>/baja?token=…`) y `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. La baja registra un consentimiento revocado con canal `unsubscribe_link` y saca al cliente de sus flujos. ⚠️ El BFF del front debe aceptar el `POST` en `/baja` y reenviarlo a `POST /api/v1/store/unsubscribe`, porque Gmail y Yahoo hacen ese POST sin abrir la página.
- **Avisos de vuelta al stock y de baja de precio:** son **transaccionales**, porque los pidió la persona. Se mandan una sola vez por suscripción, que se puede re-armar suscribiéndose otra vez. Se puede suscribir un invitado (con su correo) o un cliente con sesión. El límite es de 50 avisos por correo.
- **Atribución:** el registro de correos guarda el flujo o la campaña. Los ingresos atribuidos son los pedidos pagados del mismo cliente en los 5 días siguientes al envío.
- ⚠️ Validar con el abogado el criterio de consentimiento (el último hecho de `marketing_email` manda) y el uso de los cupones personales en los flujos.

## 6. Entregabilidad

- Dominio propio con **SPF, DKIM y DMARC** configurados.
- **Subdominios separados**: transaccional (`notificaciones.tienda.pe`) y marketing (`novedades.tienda.pe`), para que una campaña con quejas no afecte la llegada de las confirmaciones de pedido.
- Calentar el dominio de marketing (volumen creciente).
- Procesar webhooks del proveedor: `delivered`, `bounced` (duro → supresión), `complained` (→ supresión y baja), `opened`, `clicked`.
- Versión en texto plano y HTML responsive; remitente reconocible; respuesta a un buzón atendido.

## 7. Arquitectura de envío (conceptual)

```
Evento de dominio (OrderPaid) ──► NotificationRequested (clave de idempotencia: evento + plantilla + destinatario)
        ──► ¿consentimiento / preferencias / supresión / tope? ──► renderizar plantilla (versión, variables, es-PE)
        ──► enviar por proveedor (puerto EmailSender / WhatsAppSender) ──► NotificationLog(sent)
        ──► webhooks del proveedor ──► NotificationLog(delivered/bounced/opened/clicked)
```
- Idempotencia: un evento reprocesado **no** envía dos confirmaciones.
- Reintentos con backoff ante errores del proveedor.
- Plantillas **versionadas**; el log guarda qué versión se envió.

> **Implementado (2026-12-15, `back-ecommerce/notifications`):** los módulos llaman directo a un puerto `Notifier` con la clave de idempotencia (en lugar de un evento `NotificationRequested`); cada plantilla trae una versión integrada en el código que rige hasta que se active una de la BD; los transaccionales solo los bloquea un rebote duro (no una baja de marketing); las variables con enlaces de un solo uso no se guardan, así que esos correos no se reintentan ni se reenvían. Detalle en `back-ecommerce/CLAUDE.md` § «Notificaciones».

## 8. Métricas

Tasa de entrega, rebote, apertura (poco confiable por privacidad de Apple Mail), clics (CTR), conversión e **ingresos atribuidos** por flujo/campaña, bajas y quejas de spam por envío.

## 9. Implicancias para la base de datos

**ecommerce_db** (y equivalente reducido en erp_db para notificaciones internas)
- `notification_templates`, `notification_template_versions` (canal, asunto, cuerpo, variables, idioma).
- `notification_requests` / `notification_log` (destinatario, canal, plantilla+versión, evento origen, clave de idempotencia **única**, estado, id del proveedor, timestamps de entrega/apertura/clic, error).
- `notification_preferences` (cliente × canal × tema).
- `suppression_list` (email/teléfono, motivo, fecha).
- `marketing_flows`, `marketing_flow_steps`, `marketing_flow_enrollments` (cliente en flujo, paso actual, próxima ejecución, motivo de salida).
- `campaigns_marketing` (envíos masivos programados a segmentos) y `campaign_sends`.
- `back_in_stock_subscriptions`, `price_drop_subscriptions`.
- `inbox_notifications` (centro de notificaciones del cliente).
