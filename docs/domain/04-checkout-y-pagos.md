# 04 — Checkout y pagos

## 1. Objetivo del checkout

Convertir el carrito en un **pedido pagado** con la menor fricción posible y con datos **correctos para despachar y facturar**. Cada paso extra pierde clientes; cada dato mal capturado genera un problema de despacho o un comprobante inválido.

## 2. Pasos

```
1. Identificación   → email + teléfono (invitado) o iniciar sesión
2. Entrega          → dirección (Ubigeo) o recojo en tienda / agencia
3. Envío            → método y costo (con fecha estimada)
4. Comprobante      → boleta (DNI/CE) o factura (RUC + razón social + dirección fiscal)
5. Pago             → tarjeta / Yape / otros vía Culqi
6. Revisión         → resumen completo, aceptación de T&C, confirmar
7. Confirmación     → número de pedido, email, próximos pasos
```

En la práctica: una sola página con secciones (*one-page checkout*) o 3 pasos (datos · envío · pago). El total con envío debe verse **desde el inicio** (no sorpresas al final — DL 1729).

### 2.1 Compra como invitado
Permitirla siempre. Exigir cuenta reduce la conversión. Al final ofrecer "crea tu cuenta con un clic" (solo pedir contraseña). Si el email ya tiene cuenta, sugerir iniciar sesión sin bloquear.

### 2.2 Dirección (Perú)
| Campo | Notas |
|-------|-------|
| Departamento / Provincia / Distrito | Selectores encadenados con **Ubigeo INEI** (6 dígitos). Determinan zona y costo de envío |
| Dirección | Av./Jr./Calle, número, interior/dpto. |
| **Referencia** | Muy importante en Perú ("frente al parque", "puerta verde") |
| Destinatario y teléfono | Puede ser distinto del comprador (regalos) |
| Coordenadas (opcional) | Si se usa mapa; mejora la entrega |

Guardar en la libreta del cliente (`CustomerAddress`) y **copiar** al pedido (snapshot).

### 2.3 Datos del comprobante
- **Boleta**: nombre + tipo y número de documento (DNI 8 dígitos, CE, pasaporte). Para montos bajos SUNAT permite boleta sin identificar al cliente, pero en e-commerce siempre lo tendremos.
- **Factura**: **RUC** (11 dígitos, validar dígito verificador) + razón social + dirección fiscal. Idealmente **consultar el RUC** (padrón SUNAT, vía API del proveedor PSE u otro servicio) para autocompletar y verificar que esté activo/habido.
- Se elige **antes de pagar**; cambiarlo después implica nota de crédito y nuevo comprobante.

### 2.4 Consentimientos
- Aceptación de **T&C** y **política de privacidad**: obligatoria, registrar **versión aceptada** y fecha.
- **Marketing**: casilla **opcional y desmarcada** por defecto (Ley 29733, Ley 32323). Separada de la anterior.

## 3. Momento de creación del pedido

Patrón recomendado: **crear el pedido antes de cobrar**.

```
[Confirmar] ──► Recalcular carrito (precios, promociones, stock, envío)
               │  ¿cambió algo vs lo que vio el cliente? → mostrar y pedir confirmación
               ▼
            Crear Order(status = pending_payment) con snapshot completo
            Reservar canjes de cupones · emitir OrderPlaced (ERP reserva stock)
               ▼
            Cobrar con Culqi (token de tarjeta o orden de pago)
               ├─ aprobado   → Payment(paid) → Order(paid) → OrderPaid
               ├─ requiere acción (3DS) → el front completa la autenticación
               ├─ rechazado  → Payment(failed), el cliente puede reintentar (mismo pedido)
               └─ asíncrono (Yape/efectivo según el método) → Payment(pending) → webhook
```

- Un pedido `pending_payment` **expira** (ej. 30 min para tarjeta; lo que dure el código de pago para métodos en efectivo). Al expirar: `cancelled`, liberar stock y cupones.
- Reintentos de pago crean **nuevos `PaymentAttempt`** sobre el mismo pedido.

## 4. Idempotencia

El botón "Pagar" se presiona dos veces, la red falla, el BFF reintenta. Sin protección = **doble cobro**.

- El front genera un **`Idempotency-Key`** (UUID) por intento de confirmación.
- El back guarda `(key, hash del request, respuesta, estado)` en `idempotency_keys`. Si llega la misma clave: devuelve la misma respuesta; si llega con otro cuerpo: error 422.
- La llamada a Culqi también usa una clave/identificador único por intento cuando la API lo permite.
- Los **webhooks** se deduplican por id de evento del proveedor.

## 5. Pagos con Culqi (conceptual)

| Concepto | Descripción |
|----------|-------------|
| **Token** | Culqi Checkout tokeniza la tarjeta en el navegador. Nuestro sistema solo ve el token, marca, últimos 4 dígitos y BIN |
| **Cargo** (`charge`) | Cobro creado desde el back con la llave secreta usando el token |
| **Orden de pago** | Para métodos asíncronos (billeteras, efectivo): se crea una orden y se confirma por webhook |
| **3-D Secure** | Autenticación adicional del banco; el flujo puede requerir un paso más en el front |
| **Cuotas** | Algunas tarjetas permiten pagar en cuotas; se guarda el número de cuotas |
| **Reembolso** | Total o parcial sobre un cargo |
| **Webhook** | Notificación de eventos (cargo exitoso, orden pagada, expirada). Verificar autenticidad e idempotencia |
| **Comisión** | Lo que cobra la pasarela; guardarla para calcular el margen real |

> Validar los detalles exactos (nombres de endpoints, métodos disponibles, 3DS, cuotas) contra la documentación vigente de Culqi al implementar el adaptador.

**Nunca** almacenar número de tarjeta, CVV ni fecha de vencimiento. Solo: id de token/cargo, marca, últimos 4, BIN (para promociones bancarias), cuotas.

### 5.1 Estados del pago
```
pending ──► requires_action ──► paid ──► partially_refunded ──► refunded
   │              │               │
   ├──► failed    └──► failed     └──► disputed (contracargo) ──► won / lost
   └──► expired
```

### 5.2 Contracargos
El banco del cliente objeta un cargo (no lo reconoce, no recibió el producto…) y Culqi **retiene** el monto mientras se resuelve. Culqi avisa por correo y en su panel; el personal lo registra en el backoffice (monto, motivo, id en Culqi, fecha límite de la defensa), anota la defensa presentada (guía firmada, fotos, conversación) y, al final, el resultado:

- Mientras está abierto, pago y pedido quedan `disputed` y **no se puede devolver** (se perdería dos veces).
- **Ganado**: Culqi devuelve lo retenido; el pago vuelve a como estaba.
- **Perdido**: el monto cuenta como devuelto (`partially_refunded`/`refunded`). No hay nota de crédito: la venta existió.
- Alta y resultado viajan al ERP (`ChargeDisputed`, `DisputeResolved`) para la cuenta por cobrar a Culqi (doc 15 §8.3).

> Pendiente: confirmar con Culqi si informa los contracargos por webhook o API para registrarlos solos, y el plazo para presentar la defensa.

### 5.3 Medios que no son pasarela
- **Gift card / saldo a favor / puntos**: se aplican como **medios de pago internos** (no descuentos) — un pedido puede tener varios `Payment` (ej. S/ 50 de gift card + resto con tarjeta). Ver doc 08.
- **Contraentrega** (pago al recibir): popular en Perú pero con riesgo alto de rechazo y manejo de efectivo. Dejar el modelo preparado (`Payment.method = cash_on_delivery`), activarlo solo si el negocio lo decide.

## 6. Conciliación

Dos niveles con dueños distintos:
- **Operativa (e-commerce, job diario)**: cargos exitosos en Culqi ↔ pagos `paid` en nuestra BD (detecta webhooks perdidos o cobros sin pedido); reembolsos en Culqi ↔ reembolsos registrados.
- **Financiera (ERP, doc 15 §8.3)**: cada cargo es una cuenta por cobrar a Culqi; las **liquidaciones** (cargos − comisiones − reembolsos − contracargos) se concilian contra el **depósito en el banco**. El e-commerce envía los datos en `OrderPaid`, `RefundCompleted` y `ChargeDisputed`.

Discrepancias → alerta y bandeja de revisión en el ERP.

> **Hoy (fase 3):** la financiera está implementada en el ERP (`receivables`, doc 15 §8.3.1 y §10.1): cuenta por cobrar por cargo, reembolsos con `RefundCompleted` (todos, con o sin devolución), liquidaciones cruzadas fila por fila, depósito y cierre diario con excepciones. Los contracargos también: se registran en el backoffice de la tienda y viajan con `ChargeDisputed`/`DisputeResolved` (ver §5.2).

> **Operativa implementada (2026-12-18):** cada mañana (Vercel Cron, 05:00 de Lima) la tienda lista en Culqi los cargos y devoluciones del día anterior (`GET /v2/charges` y `GET /v2/refunds` filtrados por fecha de creación) y los cruza con sus pagos y devoluciones en `payment_reconciliations` (un reporte por fecha de Lima). Diferencias que detecta:
>
> | Control | Qué significa | Qué hacer |
> |---|---|---|
> | `charge_not_recorded` | Cargo aprobado en Culqi sin pago en la tienda (webhook perdido o cobro sin pedido) | Sincronizar el pago si la metadata lo identifica; si no, devolverlo en Culqi |
> | `charge_not_applied` | Culqi lo aprobó y el pago sigue pendiente o fallido | Sincronizar el pago |
> | `charge_amount_mismatch` | Montos distintos | Revisar el cargo |
> | `charge_missing_in_gateway` | Pago cobrado en la tienda que Culqi no lista (o no aprobó) | Revisar con Culqi |
> | `refund_not_recorded` / `refund_missing_in_gateway` | Devolución en un lado y no en el otro | Sincronizar el pago o revisar con Culqi |
> | `refund_amount_mismatch` / `refund_status_mismatch` | Monto distinto o Culqi la completó y la tienda no | Sincronizar el pago |
> | `refund_stuck` | Devolución sin confirmar hace más de 1 h | Sincronizar el pago |
> | `refund_failed` | Devolución fallida (también las automáticas de cobros duplicados o tardíos) | Devolver a mano |
>
> El reporte se vuelve a calcular cada vez que corre (tras sincronizar, la diferencia desaparece) hasta que tesorería lo **revisa**; con diferencias, revisar exige explicar qué se hizo. Revisado, ya no cambia. ⚠️ Validar con las llaves de prueba que los filtros de fecha de Culqi van en segundos.

## 7. Fraude

- Usar el antifraude de la pasarela + reglas propias: muchos intentos fallidos por tarjeta/IP/email (*velocity*), dirección de envío inusual, montos altos de clientes nuevos.
- Estado `on_hold` / revisión manual antes de despachar pedidos sospechosos.
- Registrar IP, user-agent y resultado del antifraude en el intento de pago.

## 8. Página de confirmación y después

- Número de pedido legible (`#10458`), resumen, fecha estimada de entrega, próximos pasos.
- Email de confirmación inmediato (doc 09).
- **No** volver a mostrar el formulario de pago si se recarga la página (usar el estado del pedido).

## 9. Implicancias para la base de datos

- `orders` (ver doc 05) creada en `pending_payment` con `expiresAt`.
- `payments` (pedido, método, proveedor, monto, moneda, estado, ids externos, marca, últimos 4, BIN, cuotas, comisión).
- `payment_attempts` (cada intento: request/response resumidos, código de error, IP, antifraude).
- `refunds` (pago, monto, motivo, estado, id externo, devolución asociada).
- `payment_webhook_events` (id de evento externo **único**, payload, procesado en, resultado).
- `payment_reconciliations` (fecha de Lima, estado `clean`/`exceptions`/`reviewed`, resumen, diferencias, corridas, quién revisó y la explicación).
- `idempotency_keys` (clave, endpoint, hash, respuesta, expiración).
- Las liquidaciones de Culqi (`psp_settlements`) viven en el **ERP** (`treasury`, doc 15 §15).
- `consents` (ver doc 08) con versión de T&C aceptada en el pedido.
