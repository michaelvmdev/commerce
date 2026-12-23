# 07 — Reseñas, valoraciones, preguntas y NPS

Dos mundos distintos que suelen confundirse:
- **Reseñas y valoraciones**: opinión **pública** sobre un **producto**. Sirven para vender (prueba social) y SEO.
- **NPS / CSAT / CES**: opinión **privada** sobre la **experiencia con la tienda**. Sirven para mejorar el negocio.

---

## 1. Reseñas de producto

### 1.1 Contenido de una reseña
| Campo | Obligatorio | Notas |
|-------|-------------|-------|
| Calificación 1–5 estrellas | Sí | Entero |
| Título | No | Corto |
| Texto | Recomendado | Longitud mínima razonable (ej. 20 caracteres) |
| Fotos / videos | No | Aumentan mucho la confianza; moderar |
| Variante comprada | Automático | "Compró: Rojo, M" |
| Calificaciones por aspecto | No | Calidad, relación precio-calidad, comodidad |
| **Ajuste de talla** | No | "Pequeño / Normal / Grande" → se agrega como indicador en la ficha ("La mayoría dice: talla normal") |
| Recomendaría | No | Sí/No |
| Nombre visible | Automático | "Juan P." (no exponer apellido completo ni datos de contacto) |

### 1.2 Quién puede reseñar
| Política | Pros | Contras |
|----------|------|---------|
| **Solo compradores verificados** (recomendada) | Confiable, poco fraude | Menos volumen al inicio |
| Cualquiera con cuenta, con insignia "Compra verificada" para compradores | Más volumen | Más moderación y riesgo de spam |

**Compra verificada** = existe una línea de pedido **entregada** de ese producto para ese cliente. Se guarda la referencia `orderLineId`.

Regla: **una reseña por cliente por producto** (editable; la edición vuelve a moderación).

### 1.3 Cuándo pedirla
Después de la **entrega + tiempo de uso** (3–7 días para la mayoría; más para productos de uso prolongado). Email con enlace directo y estrellas clicables (doc 09). Un recordatorio como máximo.

### 1.4 Moderación
Estados: `pending` → `approved` · `rejected` · `flagged` (reportada por usuarios) → revisión.

- **Filtros automáticos**: groserías, datos personales (teléfonos, emails, DNI), enlaces, spam, texto repetido. Marcan para revisión, no rechazan solos.
- **Guía de contenido pública**: qué se publica y qué no. Rechazar **solo** por esa guía (contenido ofensivo, datos personales, spam, contenido no relacionado), con motivo registrado.
- **Nunca** ocultar reseñas negativas por ser negativas, ni publicar reseñas falsas o creadas por la tienda: es publicidad engañosa y manipulación de la elección del consumidor (DL 1044, DL 1729).
- **Reseñas incentivadas** (ej. puntos por reseñar): el incentivo debe darse **sin importar si la opinión es positiva o negativa**, y la reseña debe marcarse como incentivada.

### 1.5 Interacción
- **Respuesta pública de la tienda** (una por reseña, editable). Responder especialmente las negativas.
- **Votos de utilidad** ("¿Te fue útil?" Sí/No), uno por usuario.
- **Reportar** reseña inapropiada.

### 1.6 Agregados y ordenamiento
Guardar **desnormalizado** en el producto (recalculado al aprobar/rechazar/editar):
- `ratingCount`, `ratingAverage`, **distribución** por estrella (5★: 120, 4★: 30…).
- `ratingBayesian` para **ordenar** productos por valoración.

**Promedio bayesiano** — evita que un producto con 1 reseña de 5★ supere a uno con 300 reseñas de 4.7★:
```
              C × m + Σ calificaciones
bayesiano = ─────────────────────────
                    C + n
m = promedio global (de la categoría o del catálogo)
C = peso de confianza (ej. la mediana de cantidad de reseñas por producto)
n = cantidad de reseñas del producto
```
Guardar `m` y `C` como configuración; si cambian, recalcular todos los productos.

Ordenar **reseñas** dentro del producto: "más útiles" usando el **límite inferior del intervalo de Wilson** sobre votos sí/no (no la resta simple), "más recientes", "con fotos", por estrellas.

### 1.7 SEO
Publicar `AggregateRating` y `Review` (schema.org) **solo con reseñas reales** del producto.

### 1.8 Decisiones de implementación (2026-12-23, módulo `reviews` de `back-ecommerce`)
- **Solo compradores verificados** (§1.2, la recomendada): hace falta una línea **entregada** (despacho `delivered` de `ShipmentDelivered`), sin regalos, de un pedido no cancelado de la cuenta. Un trigger de la BD exige que `order_line_id` sea de ese producto y de ese cliente.
- **Toda reseña nueva o editada espera moderación** (`pending`), también las que no tienen marcas: los filtros automáticos (§1.4) solo dicen dónde mirar (`moderation_flags`: `personal_data`, `link`, `profanity`, `spam`). La lista de groserías **no** incluye palabras de una queja legítima («basura», «estafa»).
- **Rechazo** solo con un código de la guía (`offensive`, `personal_data`, `spam`, `unrelated`, `other` con nota), visible para el autor, que puede editarla y vuelve a moderación.
- **Reportada** (`flagged`) **sigue visible** hasta que se revisa: publicarla de nuevo descarta los reportes (conserva su fecha de publicación) y rechazarla los da por ciertos. Un reporte por cliente y reseña.
- **Respuesta de la tienda**: columnas de `reviews` (una por reseña, reemplazable), no una tabla aparte.
- **Agregados** (§1.6) en columnas de `products`, recalculados en la misma transacción que cada decisión, edición o retiro, con la fila del producto bloqueada. `m` y `C` en `rating_settings` (global o por categoría principal); el backoffice muestra los sugeridos (promedio del catálogo y mediana de reseñas por producto) y recalcula todo al cambiarlos.
- **Solicitud por correo** (§1.3): Vercel Cron diario, a los **5 días** de la última entrega y hasta los 30, **un correo por pedido** con lo que aún no reseñó (`review_requests`); **sin recordatorio** por ahora.
- **ARCO**: la anonimización deja la reseña con el nombre visible «Cliente» (es opinión sobre el producto); la descarga de datos incluye las reseñas.
- Pendiente: fotos y videos (`review_media`), orden «con fotos», reseñas incentivadas, recordatorio, JSON-LD (§1.7, en el front), preguntas y respuestas (§2) y encuestas (§3–6).

---

## 2. Preguntas y respuestas (Q&A)

- Cualquier usuario autenticado pregunta; responde la tienda y, opcionalmente, compradores verificados.
- Moderación igual que reseñas.
- Notificar al que preguntó cuando hay respuesta.
- Las preguntas frecuentes de un producto indican información faltante en la ficha → mejorar la descripción.

### 2.1 Decisiones de implementación (2026-12-23, módulo `reviews` de `back-ecommerce`)

- **Quién pregunta**: cualquier cliente con cuenta, sobre una ficha publicada (10 a 500 caracteres). Se muestra con el mismo nombre visible que las reseñas («Marta R.»).
- **Moderación**: la pregunta nace `pending` con las marcas de los filtros automáticos (los mismos de §1) y se publica cuando la aprueba el personal. Se rechaza con un código de la guía de contenido y el cliente ve el motivo. No hay estado «reportada»: las preguntas no se reportan por ahora.
- **Respuesta de la tienda**: se publica al darla y, si la pregunta esperaba moderación, la publica también (quien responde ya la leyó). Se puede quitar, pero no rechazar.
- **Respuesta de compradores**: solo quien recibió el producto (misma línea entregada que exige una reseña), una por persona, nunca a su propia pregunta, sobre una pregunta ya publicada. Queda `pending` hasta moderarla. Hasta 20 respuestas por pregunta.
- **Aviso al que preguntó**: correo `question_answered` (no obligatorio) por cada respuesta que queda publicada, con clave `question_answered:<respuesta>`, solo si su cuenta sigue activa.
- **Orden en la tienda**: preguntas por fecha de publicación (o las más respondidas) y, en cada una, la respuesta de la tienda primero y después las de compradores por fecha.
- **Aviso al personal** `questions.to_handle`: preguntas por moderar, publicadas sin respuesta y respuestas de compradores por moderar.
- **ARCO**: la descarga incluye las preguntas y las respuestas; la anonimización las deja con el nombre «Cliente».
- **Pendiente**: votos de utilidad en las respuestas, reportes de preguntas, búsqueda dentro de las preguntas y el informe de preguntas frecuentes por producto para merchandising.

---

## 3. Valoración de la experiencia de compra (tienda)

Separada de la reseña de producto: "¿Cómo fue tu experiencia comprando con nosotros?" (entrega, empaque, atención). Normalmente **privada** (se usa como CSAT) o pública como "opiniones de la tienda".

---

## 4. NPS — Net Promoter Score

### 4.1 La pregunta y el cálculo
> "Del 0 al 10, ¿qué tan probable es que recomiendes [Tienda] a un amigo o familiar?"

| Puntaje | Grupo |
|---------|-------|
| 9–10 | **Promotores** |
| 7–8 | **Pasivos** |
| 0–6 | **Detractores** |

```
NPS = % promotores − % detractores        (rango −100 a +100; los pasivos no suman ni restan)
Ej.: 200 respuestas → 110 promotores (55 %), 50 pasivos, 40 detractores (20 %) → NPS = 35
```
Siempre con pregunta abierta de seguimiento: **"¿Cuál es la principal razón de tu puntaje?"**.

### 4.2 Tipos
| Tipo | Cuándo | Mide |
|------|--------|------|
| **Transaccional** | Tras un evento: entrega (+7 días), cierre de devolución, caso de soporte | La experiencia puntual |
| **Relacional** | Periódico (cada 6 meses) a clientes activos | La relación general con la marca |

### 4.3 Reglas de envío
- **No sobre-encuestar**: máximo una encuesta NPS por cliente cada 90 días (configurable).
- No encuestar si hay un reclamo abierto (se encuesta al cerrarlo).
- Enlace con token único (respuesta en 1 clic desde el email: los números 0–10 son enlaces).

### 4.4 Cerrar el ciclo (lo más importante)
- **Detractor** → alerta al equipo, contacto en < 48 h, registrar acción tomada.
- **Pasivo** → analizar motivos.
- **Promotor** → invitar a dejar reseña o al programa de referidos.
- Clasificar comentarios por **temas** (entrega, precio, calidad, atención, web) — manual al inicio, luego con etiquetado automático.

### 4.5 Análisis
NPS por: periodo, zona de envío, categoría comprada, cliente nuevo vs recurrente, con/sin promoción, courier. Con pocas respuestas el NPS es muy variable: mostrar **cantidad de respuestas** junto al valor.

---

## 5. CSAT y CES

| Métrica | Pregunta | Escala | Cálculo |
|---------|----------|--------|---------|
| **CSAT** | "¿Qué tan satisfecho estás con [la entrega / la atención]?" | 1–5 | % de respuestas 4 y 5 |
| **CES** | "Fue fácil [hacer la devolución / encontrar lo que buscabas]" | 1–7 (de acuerdo) | Promedio o % ≥ 5 |

Uso: CSAT para puntos de contacto concretos (entrega, soporte), CES para procesos (checkout, devoluciones). NPS para la relación general.

---

## 6. Modelo genérico de encuestas

En vez de tablas por tipo de encuesta, un motor simple:
- `Survey` (tipo `nps/csat/ces/custom`, disparador, reglas de frecuencia, activa).
- `SurveyQuestion` (tipo de escala, texto, orden).
- `SurveyInvitation` (cliente, contexto: pedido/devolución/ticket, token, enviada, expira).
- `SurveyResponse` (invitación, puntaje, comentario, temas, respondida en).
- `SurveyFollowUp` (acción de cierre de ciclo: responsable, nota, estado).

### 6.1 Decisiones de implementación (2026-12-23, módulo `feedback` de `back-ecommerce`)

- **Tipos**: NPS (0–10), CSAT (1–5) y CES (1–7), con una pregunta con escala y una abierta opcional. `custom` queda en el modelo pero no se implementa. CSAT = % de 4–5 y CES = % de 5–7, con un decimal; NPS entero. Las métricas siempre traen la cantidad de respuestas y la tasa de respuesta (§4.5).
- **Disparador**: por ahora solo la entrega (`order.delivered+Nd`, N de 1 a 60): pedido confirmado o completado con **todos** sus despachos entregados, contando desde la última entrega. Se invita hasta 14 días después del disparador (más tarde la experiencia ya está lejos). Relacional y por devolución quedan pendientes.
- **No sobre-encuestar** (§4.3): una invitación por pedido entre **todas** las encuestas; un mismo correo no recibe otra encuesta **del mismo tipo** antes de `frequencyDays` (90 en la semilla) ni dos invitaciones en una corrida; se respeta la baja de encuestas (`notification_preferences`, canal `email`, tema `surveys`). Con un reclamo **abierto** (`filed`/`in_review`) con ese correo no se encuesta; si se cierra dentro de la ventana, el pedido se invita después.
- **Invitados** también reciben la encuesta (correo del pedido); el correo es transaccional (plantilla `nps_survey`, no obligatoria: la supresión por rebote se respeta).
- **Enlace**: token aleatorio de 32 bytes (en la BD solo su SHA-256) que vence a los **30 días**; cada número de la escala es un enlace con el puntaje preseleccionado y la página permite sumar el comentario. Una sola respuesta por invitación (también lo exige un trigger).
- **Cerrar el ciclo** (§4.4): un detractor NPS, un CSAT ≤ 2 o un CES ≤ 3 abren un **seguimiento** con plazo de **48 h**, visible como aviso al personal (`feedback.follow_ups_open`, permiso `ecommerce:feedback.manage`); se toma y se cierra con la nota de lo hecho (≥ 5 caracteres). Un promotor (o el máximo de CSAT/CES) **con cuenta** recibe `nextStep: 'review'` para que el front lo invite a reseñar; referidos, cuando exista fidelización.
- **Temas**: los clasifica el personal a mano con una lista cerrada (`delivery`, `packaging`, `price`, `quality`, `product`, `service`, `web`, `returns`, `other`) en `survey_responses.themes`; no hace falta la tabla `survey_themes`. El etiquetado automático queda para después.
- **ARCO**: la descarga incluye las respuestas; la anonimización cambia el correo de las invitaciones y **conserva** las respuestas (miden la tienda, no identifican).

---

## 7. Implicancias para la base de datos (ecommerce_db)

- `reviews` (producto, variante, cliente, `orderLineId`, rating, título, texto, ajuste de talla, recomendaría, estado, motivo de rechazo, incentivada, `publishedAt`, `version`).
- `review_aspect_ratings`, `review_media`, `review_votes` (único por usuario y reseña), `review_reports`, `review_responses`.
- `product_rating_summary` (o columnas en `products`): count, average, bayesian, histograma, fit summary.
- `rating_settings` (m y C por categoría).
- `review_requests` (una solicitud de reseña por pedido, con el resultado del envío).
- `product_questions`, `product_answers` (nombre visible, marcas, motivo de rechazo, moderador, `publishedAt`; la pregunta con `version` y `answers_count` de las publicadas).
- `surveys`, `survey_questions`, `survey_invitations`, `survey_responses` (con `themes`), `survey_follow_ups` (ver §6.1: sin `survey_themes`).
- Índice único `(customerId, productId)` en reseñas; índice por `(productId, status, publishedAt)`.
