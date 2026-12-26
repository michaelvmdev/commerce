# 21. Atención al cliente (tickets de soporte)

Fase 6. Antes de este módulo, la atención era por correo y WhatsApp con notas en el pedido (doc 06 §9). Aquí se diseña el módulo `support` de `back-ecommerce`: tickets propios, sin un helpdesk externo (doc 17 §3.11). No reemplaza al **Libro de Reclamaciones** (doc 06 §6), que es un registro legal aparte con su propio plazo.

## 1. Principios

- **Un ticket = una conversación** con un cliente (con cuenta o invitado) sobre un tema, con o sin pedido.
- El cliente escribe por la **web** (formulario de contacto o su cuenta) o por **correo**: responder al correo de un ticket agrega el mensaje al ticket. WhatsApp y teléfono los registra el personal a mano.
- **SLA por prioridad en horas hábiles** de Lima (horario de atención y feriados), con dos plazos: **primera respuesta** y **resolución**. Esperar al cliente pausa la resolución.
- La conversación es **inmutable**: un mensaje enviado no se edita ni se borra (registro de lo que se dijo).
- Todo correo sale por `notifications` (plantillas, registro, idempotencia, supresión) y se recibe por el webhook de Resend.

## 2. Ticket

- Número `TCK-000001` (secuencia), canal de origen (`web`, `email`, `whatsapp`, `phone`), asunto (3–150), categoría (`order_status`, `shipping`, `returns`, `payments`, `product`, `invoice`, `account`, `other`), prioridad (`low`, `normal`, `high`, `urgent`; por defecto `normal`), solicitante (cliente o invitado con nombre y correo), pedido opcional (de ese cliente o con el mismo correo), responsable opcional (personal) y `version`.
- **Estados**: `open` (le toca al personal) ⇄ `pending` (esperando al cliente) → `solved` → `closed`.
  - Responder al cliente puede dejarlo `pending` o `solved`, o mantenerlo `open`.
  - Un mensaje del cliente en `pending` o `solved` lo vuelve a `open`.
  - Un `solved` sin respuesta del cliente pasa a `closed` a los **7 días** (Vercel Cron).
  - `closed` es final: un correo a un ticket cerrado abre uno nuevo que enlaza al anterior.
- **Acceso del invitado**: un enlace firmado con HMAC (clave derivada de `CUSTOMER_TOKEN_SECRET`, sin guardar tokens) que llega en cada correo del ticket. Con cuenta, el ticket se ve en «Mis consultas».

## 3. Mensajes

- **Autor**: cliente, personal o sistema. **Visibilidad**: pública (la ve el cliente) o nota interna (solo el personal).
- **Cuerpo**: texto de hasta 10 000 caracteres. Los correos entrantes se guardan en texto plano, sin la parte citada.
- Cada respuesta pública del personal manda el correo `support_reply` al solicitante. El primer mensaje manda el acuse `support_ticket_received`, con el número y el enlace.
- Los cambios de estado, prioridad, categoría y responsable quedan como mensajes de sistema internos (historial).

## 4. Correo entrante

- Los correos del ticket salen con `Reply-To: <buzón>+t<número>-<firma>@<dominio de recepción>` (firma HMAC del ticket) (variable `SUPPORT_INBOUND_ADDRESS`). Resend recibe en ese dominio y avisa con el evento `email.received` del webhook (firma Svix, ya usado para las entregas). El cuerpo se pide después a `GET /emails/receiving/{id}`, porque el webhook solo trae metadatos.
- **Enrutamiento**:
  1. Token del `+` en algún destinatario → ese ticket.
  2. Si no, `[TCK-000123]` en el asunto **y** remitente = correo del solicitante.
  3. Si no, un ticket nuevo de canal `email`, vinculado al cliente si su correo verificado coincide.
- **Seguridad**:
  - Un correo con SPF y DKIM fallidos (o DMARC `fail`) se descarta (`rejected`).
  - Con el token, el remitente puede ser otro (reenvío del cliente), pero queda registrado.
  - Sin token, solo el solicitante agrega mensajes.
  - Lo que envía la propia tienda se ignora (evita bucles).
  - Cada correo recibido queda en `support_inbound_emails` con su resultado. El id de Resend es único: un webhook repetido no duplica el mensaje.
- Adjuntos: fuera de alcance por ahora (se anotan su nombre y tamaño en el mensaje).

## 5. SLA

- **Horario de atención** (`support_business_hours`, política con vigencia del ERP copiada a la tienda): tramos por día de la semana en hora de Lima; los feriados (`holidays`) no cuentan.
  - Por defecto: lunes a viernes de 09:00 a 18:00 y sábado de 09:00 a 13:00.
- **Plazos** (`support_sla_targets`, también con vigencia), en minutos hábiles por prioridad:

  | Prioridad | Primera respuesta | Resolución |
  |---|---|---|
  | `urgent` | 2 h | 8 h |
  | `high` | 4 h | 16 h |
  | `normal` | 8 h | 27 h (3 días de 9 h) |
  | `low` | 16 h | 45 h (5 días) |

- Los plazos se fijan al crear el ticket con la configuración vigente.
- Cambiar la prioridad los recalcula desde la creación.
- Mientras está `pending` o `solved`, la resolución se pausa: al volver a `open`, el plazo de resolución se corre los minutos hábiles que estuvo en espera.
- La **primera respuesta** es el primer mensaje público del personal.
- **Semáforo** de cada plazo: `on_time`, `due_soon` (vence en ≤ 60 min), `overdue`, `met` o `missed`, y `paused` para la resolución mientras espera al cliente.
- **Avisos al personal** (ADR 0005), con el permiso `ecommerce:support.manage`:
  - `support.first_response_overdue` (critical);
  - `support.resolution_overdue` (warning);
  - `support.unassigned` (info).

## 6. Backoffice

- **Bandeja**:
  - Filtros: estado, prioridad, categoría, responsable (`me`, `unassigned`), semáforo (`overdue`, `due_soon`) y búsqueda por número, correo, nombre, asunto o pedido.
  - Orden: los que vencen antes primero.
- **Ticket**: conversación completa con notas, pedido enlazado, otros tickets del cliente y plazos.
- **Acciones**:
  - responder (público, y cambiar el estado en el mismo paso);
  - nota interna;
  - asignar;
  - cambiar prioridad o categoría;
  - resolver, reabrir;
  - registrar un ticket por WhatsApp o teléfono a nombre de un cliente o invitado.
- **Métricas** del mes:
  - tickets creados y resueltos;
  - primera respuesta y resolución en plazo (%);
  - mediana de minutos hábiles de primera respuesta;
  - tickets por categoría y canal.

## 7. Fuera de alcance por ahora

Adjuntos, respuestas predefinidas (macros), encuesta CSAT al resolver (se puede usar `feedback`), WhatsApp por API, chat en vivo, varios buzones o colas por equipo, escalamiento automático, combinar tickets.

## 8. Decisiones (tomadas 2026-12-26)

1. **Tickets propios** en `back-ecommerce` (no un helpdesk externo); un proveedor externo se integraría después detrás de un puerto.
2. **Canales**: web (con o sin cuenta) y correo entrante por el webhook de Resend; WhatsApp y teléfono, registrados por el personal.
3. **SLA por prioridad en horas hábiles** de Lima, con primera respuesta y resolución, pausa al esperar al cliente, configurable como política con vigencia del ERP.

## 9. Implementación (2026-12-26)

- Módulo `support` de `back-ecommerce` (detalle de endpoints, errores y límites en su `CLAUDE.md`, sección «Atención al cliente»). Tablas `support_tickets`, `support_messages` y `support_inbound_emails` (migración `20270103000000_support_tickets`) con CHECK y triggers: el ticket y sus mensajes no se borran, la conversación no se edita y un ticket cerrado solo admite notas internas y la anonimización.
- Horario y plazos: claves `support_business_hours` y `support_sla_targets` de `settings` del ERP (políticas con vigencia), copiadas en la tienda con `SettingsChanged`; sin copia rigen los de fábrica (lunes a viernes 09–18 y sábado 09–13; plazos de la tabla del §5). Cálculo en `@commerce/peru` (`addWorkingMinutes`, `workingMinutesBetween`) con los feriados de la tienda.
- Correo entrante: `SUPPORT_INBOUND_ADDRESS` (buzón de recepción de Resend) y `EMAIL_TRANSPORT=resend`; el webhook `email.received` llega al mismo endpoint firmado de Resend y la tienda pide el cuerpo con `GET /emails/receiving/{id}`. Los adjuntos no se guardan: el mensaje lista sus nombres.
- Cierre automático por Vercel Cron diario (`/internal/support/auto-close`), avisos al personal `support.first_response_overdue`, `support.resolution_overdue` y `support.unassigned`, purga de `support_inbound_emails` al año.
- ARCO: la descarga incluye los tickets con sus mensajes públicos; la anonimización reemplaza nombre y correo del solicitante en los tickets de la cuenta y de invitado con el mismo correo, vacía el texto de sus mensajes (`redacted_at`) y limpia los correos recibidos. Las respuestas de la tienda y las notas internas se conservan.
- Permiso `ecommerce:support.manage` (rol `customer_service` en la semilla del ERP).
