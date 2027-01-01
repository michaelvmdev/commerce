# 02 — Carrito de compras

## 1. Qué es el carrito

Un **borrador de pedido** mutable, sin compromiso legal ni de stock (salvo reserva explícita). Es el lugar donde se **calculan** precios, promociones, envío e impuestos antes de pagar. Todo cálculo del carrito es **provisional**; el pedido congela los valores al confirmarse.

## 2. Tipos de carrito y ciclo de vida

| Situación | Identificación | Persistencia |
|-----------|----------------|--------------|
| **Invitado** | `cartToken` aleatorio en cookie `httpOnly` (vía BFF) | En BD, expira (ej. 30 días sin actividad) |
| **Autenticado** | `customerId` | En BD, un carrito **activo** por cliente |

Estados: `active` → `converted` (se creó el pedido) · `abandoned` (inactividad, para campañas) · `expired` / `merged`.

### Fusión al iniciar sesión (merge)
Cuando un invitado con carrito inicia sesión y ya tenía un carrito guardado:
1. Por cada línea del carrito invitado: si el SKU existe en el del cliente, **sumar cantidades** (respetando máximos) o quedarse con la mayor (decidir una regla y documentarla). Recomendado: **sumar con tope**.
2. Cupones: conservar los del carrito invitado si siguen siendo válidos para ese cliente (ej. "primera compra" puede dejar de aplicar).
3. El carrito invitado pasa a `merged`.

## 3. Líneas del carrito

Cada `CartLine` guarda:
- `variantId`, `quantity`.
- `unitPriceSnapshot` al agregar (para mostrar "el precio cambió desde que lo agregaste").
- `addedAt`, origen (`manual`, `promotion_gift`, `reorder`).
- Si es **regalo de promoción**: `isGift = true`, `promotionId`, no editable por el cliente (o editable solo para elegir entre opciones de regalo).
- Personalización opcional (texto grabado, envoltura de regalo, mensaje).

Reglas de cantidad: mínimo/máximo por SKU (`maxPerOrder` para evitar acaparamiento en ofertas), múltiplos (venta por pack de 6), stock disponible.

## 4. Recálculo (pricing pipeline)

Cada cambio dispara el **recálculo completo** del carrito, siempre en el servidor y siempre en el mismo orden:

```
1. Validar líneas (SKU activo, vendible, stock disponible, límites)
2. Resolver precio unitario vigente (lista de precios del cliente/canal)
3. Promociones de LÍNEA / producto   (ej. 20 % en polos, 2x1, segunda unidad 50 %)
4. Promociones de PEDIDO              (ej. S/ 30 off desde S/ 200, cupón 10 %)
5. Agregar regalos automáticos        (si alguna promoción lo indica)
6. Envío: cotizar métodos y aplicar promociones de ENVÍO (envío gratis)
7. Gift cards / saldo a favor / puntos (son MEDIOS DE PAGO, no descuentos)
8. Desglose de IGV (los precios ya lo incluyen; se calcula base imponible)
9. Totales + mensajes al cliente (qué se aplicó, qué falta, qué no aplicó y por qué)
```

Puntos clave:
- **El cliente nunca envía precios**; solo SKU y cantidad. El servidor calcula todo.
- El resultado del cálculo puede guardarse en caché (snapshot del carrito) pero **se recalcula al entrar al checkout y al confirmar el pago**.
- Mostrar **mensajes de progreso**: "Te faltan S/ 23.10 para envío gratis", "Agrega 1 polo más y llévate el 3.º gratis". Aumentan el ticket promedio.
- Si una promoción deja de aplicar (expiró, se agotó el presupuesto), informarlo explícitamente.

## 5. Reserva de stock

Opciones (de menos a más estricta):
| Estrategia | Cuándo se reserva | Pros / contras |
|-----------|-------------------|----------------|
| Sin reserva | Nunca; se valida al pagar | Simple; riesgo de vender sin stock en picos |
| **Reserva en checkout** (recomendada) | Al iniciar el pago, por 10–15 min | Equilibrio; libera si no paga |
| Reserva al agregar al carrito | Al agregar | Bloquea stock de carritos abandonados; solo para lanzamientos muy limitados |

Con la arquitectura elegida el **ERP gestiona la reserva** (`StockReservation` con expiración). Decidido (doc 17 §3.4): el e-commerce **llama de forma síncrona** a la API del ERP (`POST /reservations`) **antes de cobrar**. Si no hay stock, se informa al cliente sin cobrar; si el ERP no responde, tampoco se cobra (error recuperable). Confirmar, liberar y despachar siguen por eventos.

## 6. Carrito abandonado

Un carrito se considera **abandonado** tras N horas sin actividad con al menos una línea y un email conocido (cliente autenticado o email capturado en el checkout).

- Solo se pueden enviar recordatorios si el cliente **dio consentimiento** para comunicaciones comerciales (Ley 29733 + Ley 32323, doc 10). Sin consentimiento → no hay campaña.
- Secuencia típica (doc 09): 1 h · 24 h · 72 h; la última puede incluir un cupón con código **único y de un solo uso**.
- Enlace de recuperación con **token firmado** que restaura el carrito (sin exponer el id interno).
- Detener la secuencia si compra, vacía el carrito o se da de baja.

## 7. Funcionalidades relacionadas

- **Guardar para después**: mueve la línea a una lista separada dentro del carrito.
- **Lista de deseos (wishlist)**: entidad independiente, puede tener varias listas, compartibles por enlace. Dispara alertas de "bajó de precio" y "volvió a stock".
  - **Implementado (2027-01-01)**, en el módulo `cart`. Solo con cuenta.
  - Límites: hasta 10 listas con nombres únicos y 100 productos por lista.
  - Una lista **predeterminada** («Mi lista», la primera), que no se borra.
  - Cada variante guarda el **precio al guardarla**, para mostrar cuánto bajó.
  - Se comparte con un enlace aleatorio que se puede revocar. La vista compartida no muestra datos de quien armó la lista y solo muestra productos publicados.
  - **Decisión:** los avisos de precio y stock **no se activan solos** al guardar un producto. Desde cada producto de la lista, el cliente pide el aviso del módulo `marketing`. Así no recibe correos que no pidió: tienen su dirección y se mandan una vez.
- **Volver a comprar (reorder)**: crea un carrito a partir de un pedido anterior con precios actuales.
- **Carrito compartido / enlace de carrito**: para campañas ("compra este look") — un enlace que precarga SKUs.
- **Mini-carrito**: resumen ligero (cantidad de ítems y subtotal), servido desde caché.

## 8. Anti-patrones a evitar (DL 1729 — patrones oscuros)

- Agregar productos, seguros o donaciones **preseleccionados** sin acción del cliente.
- Contadores de urgencia **falsos** ("tu carrito expira en 5:00" si no es real).
- Mostrar costos (envío, comisiones) **recién en el último paso**: el costo total debe ser visible lo antes posible.

## 9. Implicancias para la base de datos

- `carts` (token, customerId nullable, estado, moneda, canal, `lastActivityAt`, email capturado).
- `cart_lines` (variantId, cantidad, snapshot de precio, isGift, promotionId, personalización JSONB).
- `cart_coupons` (códigos ingresados y su estado de validación).
- `cart_snapshots` opcional (último resultado de cálculo, para depuración).
- `wishlists`, `wishlist_items`, `saved_for_later`.
- `abandoned_cart_campaigns` / registros de envío (ver doc 09).
- Índices por `customerId` activo único (índice parcial `WHERE status = 'active'`) y por `lastActivityAt` para el job de abandono.
