# 0004. Verificar el webhook de Culqi consultando el cargo y devolver solos los cobros que no corresponden

- Estado: aceptado
- Fecha: 2026-12-14
- Decisores: usuario (+ Claude como asistente)

## Contexto

`CLAUDE.md` pide confirmar los pagos de Culqi por **webhook con firma verificada e idempotente**. Al implementar `payments` (doc 04), la documentación de Culqi consultada (API v2: `POST /v2/charges`, `GET /v2/charges/{id}`, `POST /v2/refunds`; webhooks configurados en el CulqiPanel) **no documenta una firma HMAC** del cuerpo del webhook. Sí permite configurar usuario y contraseña (autenticación básica) en el webhook.

Restricciones:
- Serverless: el cobro puede quedar sin respuesta (timeout, la función muere), el cliente puede pagar dos veces (dos pestañas, doble clic con tokens distintos) y el pedido puede vencer o cancelarse mientras Culqi cobra.
- El cuerpo del webhook no se puede tomar como prueba de pago: cualquiera que conozca la URL podría enviarlo.

## Opciones consideradas

1. **Confiar en el cuerpo si trae una firma propia de Culqi.**
   - Pros: un solo paso, sin llamadas extra.
   - Contras: la firma no está documentada, así que no hay nada que verificar.
2. **Autenticación básica, y además consultar el cargo a Culqi con la llave secreta.** El cuerpo solo aporta el id del cargo (`chr_…`). El estado, el monto y la metadata (`order_id`, `payment_id`, `attempt_id`) salen de `GET /v2/charges/{id}`.
   - Pros: un webhook falso no puede marcar nada como pagado, y los datos vienen de la fuente.
   - Contras: una llamada más a Culqi por evento; si Culqi no responde, el webhook falla y Culqi lo reintenta.
3. **Solo sondear Culqi (Cron) sin webhook.**
   - Pros: no depende de la entrega del webhook.
   - Contras: el pago se confirma tarde y hay más llamadas. El plan Hobby solo admite Cron diario.

## Decisión

Elegimos la opción 2:
- **Autenticación básica.** Si están configurados `CULQI_WEBHOOK_USERNAME` y `CULQI_WEBHOOK_PASSWORD`, sin ellos la respuesta es 401.
- **Consulta del cargo.** Siempre se consulta el cargo con la llave secreta.
- **Deduplicación.** Los eventos se deduplican por id en `payment_webhook_events` (sin id, se usa el SHA-256 del cuerpo). Los repetidos responden `duplicate`; lo que no es un cargo nuestro se marca `ignored` con el motivo.

Reglas para los cobros que no corresponden, en `PaymentSettlement`:
- **Un pago principal por pedido.** Lo garantiza un índice único parcial en `payments`.
- **Cargo aprobado sobre un pago ya pagado, o por otro monto.** Se registra como un pago aparte (`metadata.stray`) y se **devuelve completo** con motivo `duplicado`.
- **Cargo aprobado con el pedido ya cancelado o vencido.** Se registra y se **devuelve completo**, y la devolución queda en el historial del pedido.
- **Cobro sin respuesta de la pasarela.** El intento queda `pending`: el Cron de vencimiento no cancela el pedido durante 2 min y otro intento espera 90 s. Lo resuelven el webhook o `POST /backoffice/payments/:id/sync`.

## Consecuencias

- **Positivas:**
  - Ningún cuerpo de webhook basta para confirmar un pedido.
  - Los cobros dobles y los tardíos se devuelven sin intervención manual.
  - Todo se prueba en local con una pasarela simulada.
- **Negativas / deuda aceptada:**
  - Cada evento hace una llamada extra a Culqi.
  - Si Culqi rechaza la devolución automática, queda `failed` y hay que resolverla a mano en el backoffice. Aún no hay alerta.
  - Falta la conciliación diaria Culqi ↔ BD (doc 04 §6).
- **Cuándo revisarla:** si Culqi publica una firma verificable del webhook, agregarla como primera barrera. Revisarla también si el volumen hace costosa la consulta por evento.
