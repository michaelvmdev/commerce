# 0003. Eventos de integración ERP → e-commerce por HTTP firmado desde el outbox

- Estado: aceptado
- Fecha: 2026-12-13
- Decisores: usuario (+ Claude como asistente)

## Contexto

`CLAUDE.md` preveía publicar los eventos del outbox en **Vercel Queues**, con Vercel Cron como barrido de seguridad. Al implementar el relay de `products`, la documentación de Vercel Queues aclara que los **topics son del proyecto**: un consumidor se declara con `experimentalTriggers` en el `vercel.json` del mismo proyecto. `back-erp` y `back-ecommerce` son **proyectos de Vercel distintos** (cada uno con su *Root Directory*), así que una cola del ERP no puede entregar mensajes a una función del e-commerce. Además, el trigger `queue/v2beta` está en beta.

Restricciones: serverless (sin workers), entrega al menos una vez, consumidores idempotentes y tolerantes al desorden, funcionar igual en local y en pruebas (Testcontainers) sin servicios de Vercel.

## Opciones consideradas

1. **Webhook firmado**: el relay hace un POST por evento al endpoint del e-commerce, firmado con HMAC. Los reintentos los maneja el propio outbox. Pros: una sola pieza, se prueba de punta a punta en local, sin dependencias en beta. Contras: los reintentos son nuestros, no de Vercel.
2. **Vercel Queues en el ERP + reenvío**: el relay publica en una cola del proyecto ERP y una función del ERP la consume y reenvía por HTTP. Pros: reintentos gestionados por Vercel. Contras: más piezas, y al final hay el mismo HTTP entre proyectos.
3. **Un solo proyecto de Vercel con `services`** para compartir topics. Contras: cambia la decisión de 4 proyectos (deploys, variables y dominios compartidos).

## Decisión

Opción 1:

- **Firma** (`packages/contracts`, `integration-webhook.ts`), inspirada en Standard Webhooks.
  - Cabeceras `webhook-id` (= `eventId`), `webhook-timestamp` y `webhook-signature: v1,<base64>`.
  - La firma es un HMAC-SHA256 de `"{id}.{timestamp}.{cuerpo}"` con el secreto compartido `INTEGRATION_EVENTS_SECRET` (≥ 32 caracteres).
  - Tolerancia de 5 min y comparación en tiempo constante.
  - Para rotar el secreto, el consumidor acepta además `INTEGRATION_EVENTS_PREVIOUS_SECRET`.
  - Usa Web Crypto, así que funciona en Node y en el navegador.
- **Relay en back-erp** (módulo `integration`).
  - Toma lotes de 25 eventos con `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`, que mueve `next_attempt_at` como *lease* de 2 min. Así, dos ejecuciones no envían el mismo evento.
  - Arma el sobre y lo valida con `parseIntegrationEvent`. Envía un POST por evento, en orden de `occurred_at`, con timeout de 8 s.
  - Si la respuesta es 2xx, marca `published_at`. Ante otra respuesta o un error de red, reintenta con espera exponencial: 30 s, 1 min, 2 min, … hasta 1 h.
  - A los 10 intentos el evento queda **estacionado** (`attempts = 10`, con `last_error`). Un evento inválido se estaciona de inmediato.
- **Dos disparadores del relay.**
  - Después de cada escritura HTTP exitosa, un interceptor lo lanza con `waitUntil` de `@vercel/functions`. Fuera de Vercel la promesa corre igual.
  - Un **Vercel Cron** llama a `GET /api/v1/internal/outbox/relay` con `Authorization: Bearer $CRON_SECRET`.
- **Endpoint en back-ecommerce**: `POST /api/v1/integration/erp-events` es `@Public()`. Verifica la firma sobre el cuerpo crudo (`rawBody: true`) y reparte el evento a cada `ErpEventHandler`. Responde:

  | Código | Situación |
  |---|---|
  | 200 | `applied`, `duplicate` o `stale` |
  | 401 | firma inválida |
  | 409 | reintentar después (p. ej. el precio llegó antes que el producto) |
  | 422 | evento inválido, o sin consumidor: queda en el outbox para reenviarlo cuando exista |
  | 503 | integración sin configurar |

- **Consumidores** (primero `catalog`):
  - Registran `processed_events (event_id, consumer)` en la misma transacción que el cambio y bloquean la fila afectada (`FOR UPDATE`).
  - Los eventos llevan el **estado completo** y una `version`, así que basta con descartar las versiones ≤ a la aplicada (`products.source_version`, `variant_prices.source_version`). No hace falta orden estricto.
- **Vercel Queues** queda para trabajo interno de cada back (correos, tareas diferidas), detrás del puerto `MessageBus` cuando haga falta.

## Consecuencias

- **Positivas.**
  - La integración se prueba de punta a punta en los e2e de ambos backs, sin servicios externos.
  - El outbox es la única fuente del estado de entrega (`attempts`, `last_error`, `next_attempt_at`).
  - Sin dependencias en beta.
- **Negativas / deuda aceptada.**
  - El ERP necesita conocer la URL del e-commerce (`ECOMMERCE_EVENTS_URL`).
  - No hay pantalla para revisar y reenviar los eventos estacionados. Por ahora se hace con SQL: `attempts = 0, next_attempt_at = now()`.
  - Los eventos del e-commerce hacia el ERP (`OrderPlaced`…) seguirán el mismo esquema en sentido inverso cuando lleguen (fase 2/3).
  - En el plan Hobby, Vercel Cron solo corre una vez al día; con Pro, cada 5 minutos.
- **Cuándo revisarla:**
  - si Vercel Queues permite consumidores en otro proyecto, o los dos backs pasan a un solo proyecto;
  - si aparece un tercer sistema que consuma eventos (entonces conviene un bus en vez de un POST por destino).
