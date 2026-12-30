# 03 — Promociones, cupones, ofertas y regalos

Es la parte más compleja del e-commerce. Un mal diseño aquí produce: descuentos que se acumulan sin control, devoluciones mal calculadas, comprobantes SUNAT incorrectos y pérdidas de margen. El principio rector: **una promoción es una regla declarativa (condiciones + acciones) evaluada por un motor determinista**, no código a medida por cada campaña.

---

## 1. Conceptos base

| Concepto | Qué es | Ejemplo |
|----------|--------|---------|
| **Promoción** (`Promotion`) | La regla de negocio: a quién, cuándo, con qué condiciones, qué beneficio | "20 % en polos del 1 al 15 de diciembre" |
| **Disparador** (`trigger`) | Cómo se activa: `automatic` o `coupon` | Automática: se aplica sola. Cupón: requiere código |
| **Cupón** (`Coupon`) | Mecanismo de activación con código(s) | `VERANO20` |
| **Código** (`CouponCode`) | El texto concreto. Un cupón puede tener 1 código público o miles únicos | `VERANO20` (genérico) · `VRN-7KQ2-M9XP` (único) |
| **Canje** (`Redemption`) | El uso efectivo en un pedido | Pedido #1043 usó `VERANO20` con S/ 25 de descuento |
| **Ajuste** (`Adjustment`) | El efecto monetario aplicado a una línea, al envío o al pedido | −S/ 9.98 en la línea "Polo rojo M" |

Separar **promoción** de **cupón** es clave: la misma promoción puede activarse automáticamente para clientes VIP y por cupón para el resto, o tener 5 000 códigos únicos que comparten una regla y un límite global.

---

## 2. Anatomía de una promoción

```
Promotion
 ├─ Identidad:      nombre interno, nombre público, descripción, términos y condiciones (versionados)
 ├─ Vigencia:       startsAt, endsAt (obligatorio si se publicita), zona horaria America/Lima
 ├─ Disparador:     automatic | coupon
 ├─ Elegibilidad:   ¿quién? (todos, segmento, primera compra, clientes específicos, canal, método de pago)
 ├─ Condiciones:    ¿sobre qué carrito? (monto mínimo, cantidad, productos/categorías/colecciones, combinación)
 ├─ Acciones:       ¿qué beneficio? (% , monto, precio fijo, unidad gratis, regalo, envío gratis, puntos)
 ├─ Objetivo:       ¿a qué se aplica el beneficio? (líneas que cumplen, producto específico, pedido, envío)
 ├─ Límites:        usos totales, por cliente, por código, aplicaciones por pedido, presupuesto en S/
 ├─ Combinabilidad: clase (producto/pedido/envío), exclusiva sí/no, con qué se combina, prioridad
 ├─ Legal:          unidades mínimas disponibles, texto legal, "no acumulable con…"
 └─ Estado:         draft → scheduled → active → paused → expired / archived
```

### 2.1 Elegibilidad (quién)
- Todos los clientes / solo autenticados.
- **Primera compra** (no tiene pedidos pagados previos).
- Segmentos (VIP, RFM "en riesgo", cumpleañeros del mes, B2B con RUC).
- Lista de clientes específicos (cupón de compensación por un reclamo).
- Canal (web, app), ubicación de envío (Lima Metropolitana / provincias por Ubigeo).
- **Método de pago** (ej. "15 % pagando con tarjeta del banco X" — muy común en Perú). Se identifica por el **BIN/IIN** de la tarjeta tokenizada; solo se puede evaluar en el paso de pago, por lo que el total puede cambiar al elegir tarjeta y hay que mostrarlo claramente.

### 2.2 Condiciones (sobre el carrito)
Combinables con lógica `ALL` / `ANY`:
- Subtotal mínimo (con o sin otras promociones ya aplicadas — **definirlo explícitamente**; recomendado: subtotal **después** de promociones de línea).
- Cantidad mínima de unidades (total o de un conjunto de productos).
- Contiene producto / variante / categoría / colección / marca / etiqueta.
- **No** contiene (exclusiones: "no aplica a productos en liquidación").
- Combinación requerida (A **y** B en el carrito).

### 2.3 Acciones (beneficio)
Ver taxonomía en §3.

### 2.4 Objetivo del beneficio
- **Línea / producto**: el descuento se aplica a las unidades que cumplen el filtro.
- **Pedido**: descuento sobre el subtotal → se **prorratea** entre líneas (§7).
- **Envío**: descuento sobre el costo de envío.
- **Regalo**: agrega una línea nueva.

---

## 3. Taxonomía de promociones

### 3.1 Descuentos simples
| Tipo | Acción | Ejemplo | Notas |
|------|--------|---------|-------|
| **Porcentaje en productos** | `percentage_off` sobre líneas objetivo | 20 % en la colección Verano | Tope opcional de descuento ("hasta S/ 50") |
| **Monto fijo por unidad** | `amount_off_each` | S/ 10 menos en cada zapatilla | Nunca dejar precio < 0 ni < precio mínimo |
| **Precio fijo** | `fixed_price` | Todos los polos a S/ 29.90 | Si el precio ya es menor, no se aplica |
| **Porcentaje en pedido** | `percentage_off_order` | 10 % en toda la compra | Se prorratea |
| **Monto fijo en pedido** | `amount_off_order` | S/ 30 de descuento desde S/ 200 | Se prorratea; requiere mínimo para no regalar dinero |

### 3.2 Escalonados (tiered)
| Tipo | Ejemplo |
|------|---------|
| **Por monto gastado** | Gasta S/ 200 → S/ 20 · S/ 400 → S/ 50 · S/ 600 → S/ 90 |
| **Por cantidad** | 2 u. → 10 % · 3 u. → 15 % · 5+ u. → 25 % |
| **Precio por volumen** | 1–5 u. S/ 10 c/u · 6–11 u. S/ 9 · 12+ u. S/ 8 (suele modelarse en la lista de precios, doc 01) |

Regla: se aplica **solo el escalón más alto alcanzado**, no la suma de escalones.

### 3.3 Compra X, lleva Y (BXGY) — 2x1, 3x2, NxM
Es la familia más pedida y la más delicada.

| Variante | Definición | Parámetros |
|----------|-----------|------------|
| **2x1** | Lleva 2, paga 1 | buy=1, get=1, getDiscount=100 % |
| **3x2** | Lleva 3, paga 2 | buy=2, get=1, getDiscount=100 % |
| **NxM** general | Lleva N, paga M | buy=M, get=N−M, 100 % |
| **2.ª unidad al 50 %** | La segunda con descuento | buy=1, get=1, getDiscount=50 % |
| **Compra A, lleva B gratis** | X e Y son productos distintos | buyFilter=A, getFilter=B |
| **Compra A, B con 30 %** | Producto complementario rebajado | buyFilter=A, getFilter=B, 30 % |

Parámetros que hay que definir siempre:
1. **Conjunto "compra"** (`buyFilter`) y **conjunto "lleva"** (`getFilter`). Pueden ser el mismo conjunto (2x1 en polos) o distintos.
2. **¿Mismo SKU o mezcla?** "2x1 en polos" ¿permite un polo rojo + un polo azul? (Recomendado: sí, mezcla dentro del filtro — *mix & match*.)
3. **¿Qué unidad es la gratis?** Estándar del mercado: **la de menor precio** del grupo. Así el comercio protege margen y es lo que el cliente espera.
4. **Repetición**: ¿se aplica una vez o por cada grupo? (4 polos en 2x1 → 2 gratis). Parámetro `maxApplicationsPerOrder` (null = sin límite).
5. **Agrupación**: ordenar unidades por precio descendente y formar grupos de tamaño buy+get; en cada grupo, las `get` más baratas reciben el beneficio. Alternativa "más barato del total": las N más baratas de todo el conjunto (más generoso para el cliente). Elegir una y documentarla en los T&C.

Ejemplo — 3x2 en polos, el más barato gratis, mezcla permitida, repetible:
```
Carrito: Polo A S/ 60 · Polo B S/ 50 · Polo C S/ 40 · Polo D S/ 45 · Polo E S/ 30
Orden desc:  60, 50, 45 | 40, 30
Grupo 1 (60, 50, 45) → gratis el de S/ 45
Grupo 2 (40, 30)     → incompleto, sin beneficio
Descuento total: S/ 45
```

### 3.4 Packs promocionales (mix & match)
"Arma tu pack: 3 polos por S/ 99". Acción `bundle_price`: cuando se completa el conjunto, el grupo cuesta un precio fijo; la diferencia se reparte entre las unidades del grupo. Distinto del **bundle de catálogo** (doc 01), que tiene SKU propio.

### 3.5 Regalos (Gift With Purchase — GWP)
| Variante | Ejemplo |
|----------|---------|
| **Regalo automático** | Por compras mayores a S/ 150, llévate un tomatodo |
| **Regalo a elección** | Elige 1 de estos 3 regalos |
| **Regalo por producto** | Por la compra de la cafetera, llévate 250 g de café |
| **Muestra gratis** | Muestras de perfume en todos los pedidos |

Reglas de diseño:
- El regalo es una **línea separada** con `isGift = true`, precio cobrado 0, y **valor referencial** (`referenceUnitPrice`) — necesario para SUNAT (bonificación / transferencia gratuita, doc 10) y para la contabilidad del costo.
- Tiene **SKU y stock propios en el ERP** (puede ser `isSellable = false`).
- **Stock del regalo limitado** y publicitado ("primeras 200 unidades"). Si se agota: la promoción termina o el cliente es informado **antes** de pagar.
- Se agrega automáticamente cuando se cumple la condición y se **retira** si deja de cumplirse.
- No se puede devolver el regalo por dinero. Si el cliente devuelve el producto principal, la política (en T&C) define si debe devolver el regalo o se descuenta su valor referencial.

### 3.6 Envío
| Tipo | Ejemplo |
|------|---------|
| Envío gratis total | Envío gratis en todo el sitio este fin de semana |
| Envío gratis desde monto | Envío gratis desde S/ 149 |
| Envío gratis por zona / método | Gratis en Lima Metropolitana con envío estándar |
| Descuento en envío | S/ 10 menos en envío express |

Clase de combinación propia (**envío**): normalmente sí se combina con descuentos de producto/pedido.

### 3.7 Otras mecánicas
| Mecánica | Descripción |
|----------|-------------|
| **Flash sale / ofertas relámpago** | Ventana corta (horas), suele ir con stock limitado y límite por cliente. Cuidado con contadores: deben ser reales |
| **Eventos (Cyber Wow, Black Friday, Día de la Madre)** | Agrupar promociones bajo una **campaña** (`Campaign`) para reportar y activar/desactivar juntas |
| **Primera compra / bienvenida** | Cupón al suscribirse (con consentimiento) |
| **Cumpleaños** | Cupón único enviado el mes del cumpleaños |
| **Referidos** | Cupón para el referido y recompensa para quien refiere tras la primera compra pagada (doc 08) |
| **Compensación** | Cupón único emitido por servicio al cliente (reclamo, retraso) |
| **Puntos multiplicados** | "Doble puntos este fin de semana" — acción sobre fidelización, no sobre precio |
| **Por método de pago** | Descuento con tarjeta de un banco (BIN) o billetera |
| **Precio por segmento** | VIP ve otros precios: mejor como lista de precios (doc 01) |

---

## 4. Cupones y códigos

### 4.1 Tipos de código
| Tipo | Uso | Riesgo |
|------|-----|--------|
| **Genérico / público** (`VERANO20`) | Campañas masivas, influencers | Se filtra a sitios de cupones; poner límites |
| **Único de un solo uso** (`VRN-7KQ2-M9XP`) | Emails personalizados, carritos abandonados, compensaciones | Bajo |
| **Único por cliente** (asignado a `customerId`) | Cumpleaños, VIP | Muy bajo |
| **De referido** (`JUAN-REF-5K2`) | Programa de referidos | Autorreferidos, cuentas falsas |
| **Por enlace** (`/?coupon=VERANO20`) | Se guarda en el carrito al entrar | Igual al genérico |

### 4.2 Generación de códigos únicos
- Alfabeto **sin caracteres ambiguos** (sin `0/O`, `1/I/L`): ej. `ABCDEFGHJKMNPQRSTUVWXYZ23456789`.
- Prefijo de campaña + aleatorio suficiente (≥ 8 caracteres aleatorios) para que no sean adivinables.
- Generación en **lotes** (`CouponBatch`: cantidad, prefijo, fecha, quién lo generó), con unicidad garantizada por índice.
- **Normalización**: guardar y comparar en mayúsculas, sin espacios ni guiones de formato.
- Exportables (CSV) para enviar por email o imprimir.

### 4.3 Límites
| Límite | Descripción |
|--------|-------------|
| `usageLimitTotal` | Usos máximos de la promoción (todos los códigos) |
| `usageLimitPerCode` | Usos por código (1 para códigos únicos) |
| `usageLimitPerCustomer` | Usos por cliente (identificado por cuenta **y** por email normalizado) |
| `maxApplicationsPerOrder` | Cuántas veces se repite el beneficio dentro de un pedido |
| `maxDiscountAmount` | Tope de descuento por pedido ("20 % hasta S/ 100") |
| `budgetAmount` | Presupuesto total en S/; al agotarse, la promoción se detiene |
| `minimumSubtotal` | Monto mínimo |

### 4.4 Ciclo de vida del canje (concurrencia)
El límite debe respetarse aunque 50 personas paguen a la vez el último cupón:

```
Carrito: el cupón se VALIDA (no se consume)
   │
Pedido creado (pago pendiente): se RESERVA el uso   → Redemption(status = reserved, expiresAt)
   │                                                  contador atómico: UPDATE ... SET used = used + 1
   │                                                  WHERE used < limit  (si 0 filas → agotado)
   ├─ Pago aprobado  → Redemption(status = confirmed)
   ├─ Pago fallido / expira la reserva → Redemption(status = released), contador − 1
   └─ Pedido cancelado / reembolsado por completo → política: liberar o no el uso (definirlo; recomendado: liberar para cupones únicos de compensación, no liberar para campañas)
```

### 4.5 Mensajes de validación (siempre específicos)
"El código no existe" · "El código expiró el 15/12" · "Requiere una compra mínima de S/ 150 (te faltan S/ 32.40)" · "Solo válido para tu primera compra" · "Ya usaste este código" · "No se puede combinar con la promoción X" · "Este código no aplica a los productos de tu carrito".

Proteger contra **fuerza bruta**: limitar intentos de código por sesión/IP (rate limit; implementado: 10 códigos cada 10 min por IP en `POST /store/cart/coupons`) y no revelar si un código único existe pero pertenece a otro cliente.

---

## 5. Combinabilidad (stacking)

Es la decisión que más dinero hace perder si se deja implícita.

### 5.1 Clases de descuento
Cada promoción pertenece a una **clase**: `product` (línea), `order` (pedido), `shipping` (envío). Cada promoción declara con qué clases se combina:

| | Producto | Pedido | Envío |
|---|---|---|---|
| **Promoción de producto** | ¿Varias sobre la misma línea? Por defecto **no**: la mejor gana | Configurable | Sí |
| **Promoción de pedido** | Configurable | Por defecto **no** (1 cupón de pedido) | Sí |
| **Promoción de envío** | Sí | Sí | No |

### 5.2 Reglas adicionales
- `exclusive = true`: si se aplica, no se aplica **ninguna** otra (ni anterior ni posterior).
- `stopFurtherRules = true`: se aplica y corta la evaluación de las de menor prioridad.
- `priority`: orden de evaluación (mayor primero).
- **Máximo de cupones por pedido**: recomendado **1** cupón de clase pedido + automáticas compatibles.
- **Una línea nunca baja de 0 ni del precio mínimo** configurado, sin importar cuántas promociones apliquen.
- **Liquidaciones**: productos con `compareAtPrice` (ya rebajados) pueden excluirse de promociones adicionales por defecto.

### 5.3 Estrategia de resolución
| Estrategia | Cómo funciona | Cuándo |
|-----------|---------------|--------|
| **Por prioridad** (recomendada para empezar) | Ordenar por prioridad, aplicar respetando combinabilidad | Predecible, fácil de explicar |
| **Mejor para el cliente** | Probar combinaciones válidas y elegir la de mayor descuento | Mejor experiencia; más costoso de calcular; acotar a N promociones |
| **Primera aplicable** | La primera que cumple y nada más | Muy simple, poco flexible |

**Decidido** (doc 12 §6): **prioridad + "la mejor gana" dentro de la misma línea** (si dos promociones de producto compiten por la misma unidad, se queda la de mayor beneficio). Resultado **determinista**: el mismo carrito siempre da el mismo total, sin importar el orden en que se agregaron productos.

### 5.4 Transparencia
El carrito debe informar **qué se aplicó, cuánto y qué no se aplicó y por qué** ("Tu cupón VERANO20 no se combinó con la oferta 3x2 ya aplicada"). Ocultarlo genera reclamos ante Indecopi.

---

## 6. Algoritmo de evaluación (resumen)

```
entrada: carrito (líneas, cliente, canal, dirección, métodos de pago), códigos ingresados, fecha
1. Candidatas = promociones activas en la fecha (automáticas) ∪ promociones de los códigos ingresados
2. Filtrar por elegibilidad (cliente, segmento, canal, límites por cliente, presupuesto disponible)
3. Expandir el carrito a UNIDADES (cada unidad con su precio) para BXGY y packs
4. Por clase, en orden: producto → pedido → envío
     a. Ordenar candidatas de la clase por prioridad
     b. Evaluar condiciones contra el estado ACTUAL (después de las clases anteriores)
     c. Calcular beneficio, aplicar topes, verificar combinabilidad con lo ya aplicado
     d. Registrar ajustes por unidad/línea con referencia a la promoción
5. Agregar regalos de las promociones aplicadas (verificar stock del regalo)
6. Prorratear descuentos de pedido entre líneas (§7)
7. Redondear a céntimos (§7.3), recalcular IGV por línea
8. Devolver: totales, ajustes, mensajes, promociones no aplicadas con motivo
```

El motor es **dominio puro** (sin BD ni Nest): recibe datos y devuelve resultados → 100 % testeable con TDD.

**Precisiones de la implementación** (`back-ecommerce/src/modules/promotions/domain/promotion-engine.ts`):
- En 4.a, a **igual prioridad** se evalúa primero la de mayor beneficio (empate: código interno), así el resultado no depende del orden de las líneas ni de la BD.
- En 4.b, las condiciones de monto (`min_subtotal`) y los escalones se miden sobre el subtotal **después de los descuentos de producto**, pero antes de los demás descuentos de pedido: dos promociones de pedido combinables no se quitan el mínimo una a otra.
- La combinabilidad se verifica **por unidad**: una de pedido simplemente no toca las unidades que ya tienen una de producto que no combina con pedido.
- Una promoción `exclusive` se calcula sola y se compara con el resultado del resto; queda la opción que más descuenta.

---

## 7. Prorrateo (allocation) — por qué es obligatorio

Todo descuento termina asignado a **líneas concretas** (y dentro de ellas, a unidades). Se guarda en el pedido como ajustes por línea. Sin esto no se puede:
- Emitir el **comprobante SUNAT** con el valor correcto por ítem e IGV por ítem.
- Calcular el **reembolso** de una devolución parcial.
- Medir el **margen** real por producto y el costo de cada promoción.

### 7.1 Descuento de pedido
Proporcional al importe de cada línea elegible:

```
Cupón S/ 30 en pedido de S/ 200
Línea A  S/ 100  → 30 × 100/200 = S/ 15.00
Línea B  S/  60  → 30 ×  60/200 = S/  9.00
Línea C  S/  40  → 30 ×  40/200 = S/  6.00
                                  ────────
                                  S/ 30.00
```

### 7.2 BXGY: repartir entre las unidades del grupo
Dos formas de registrar un 2x1:

| Opción | Cómo queda | Problema |
|--------|-----------|----------|
| (a) Unidad gratis = 0 | Polo S/ 50 → S/ 50 · Polo S/ 40 → S/ 0 | Si el cliente devuelve el de S/ 50, se le reembolsa S/ 50 y se queda el gratis |
| **(b) Repartir el descuento en el grupo** (recomendada) | Descuento S/ 40 repartido proporcional: S/ 50 → S/ 27.78 · S/ 40 → S/ 22.22 | Ninguno: cada unidad tiene su precio efectivo real |

Con (b), devolver cualquiera de las dos reembolsa lo efectivamente pagado por ella. La forma de **mostrarlo** en la tienda ("2x1") es independiente de cómo se **registra**. La presentación en el comprobante (descuento por ítem vs bonificación) se valida con el contador (doc 10).

### 7.3 Redondeo
- Montos en **céntimos enteros**. Nunca `float`.
- Usar el **método del resto mayor** (*largest remainder*): calcular las partes, truncar a céntimos y repartir los céntimos sobrantes a las líneas con mayor parte decimal. Garantiza que la **suma de las partes = descuento total** exacto.
- Regla documentada y probada con tests.

---

## 8. Promociones y devoluciones

- Devolución parcial: se reembolsa el **precio efectivo** de la unidad devuelta (precio − ajustes prorrateados).
- Si al devolver deja de cumplirse una condición (ej. el mínimo de S/ 200), hay dos políticas:
  1. **Sin recalcular** (recomendada para empezar): el descuento ya prorrateado queda donde está. Simple y justo si el prorrateo es correcto.
  2. **Recalcular (clawback)**: se recalcula el pedido sin la unidad y se descuenta del reembolso el beneficio perdido. Más exacto, más complejo y difícil de explicar.
- Regalos: aplicar la política declarada en los T&C de la promoción.
- Los usos de cupón no se devuelven en devoluciones parciales.

---

## 9. Abuso y fraude

| Riesgo | Mitigación |
|--------|-----------|
| Cupón genérico filtrado | Límite total, límite por cliente, fecha corta, presupuesto |
| Cuentas múltiples para "primera compra" | Verificar por email normalizado (gmail sin puntos/`+alias`), teléfono, dirección, huella de tarjeta (si la pasarela la da) |
| Fuerza bruta de códigos | Rate limit por IP/sesión, códigos largos aleatorios |
| Autorreferidos | Recompensa solo tras primera compra **pagada y no devuelta** (pasado el plazo de devolución) |
| Comprar con descuento y devolver sin él | Prorrateo correcto (§7) |
| Acaparamiento en flash sales | `maxPerOrder` y límite por cliente |
| Errores de configuración (100 % de descuento) | Validaciones al crear (tope de %), vista previa/simulador, aprobación de un segundo usuario para descuentos > X % |

**Aprobación de descuentos altos (implementada 2026-12-17, doc 17 §3.7).** Al **activar** (o reanudar tras editar), el e-commerce estima el % de descuento y, si alcanza una política de aprobación del ERP (semilla: **≥ 30 %**, la aprueba `manager` o `admin`), la promoción queda **`pending_approval`** y se envía `ApprovalRequested` al ERP; al aprobarse se activa sola, y si se rechaza vuelve a borrador con el comentario. Estimación del %: porcentuales, su porcentaje; compra X lleva Y, `get × getPercent / (buy + get)` (2x1 = 50 %, 3x2 = 33,33 %); escalonada, el mayor escalón (los de monto, sobre su mínimo); monto de pedido, sobre el `min_subtotal` si existe; **monto por unidad, precio fijo o monto de pedido sin mínimo no se pueden estimar** y cuentan como «supera el umbral»; las de envío, 0 %. El monto de la política se compara con el **presupuesto** de la promoción. Pausar y reanudar sin cambios no pide otra aprobación; **editar** sí.

---

## 10. Requisitos legales en Perú (resumen, detalle en doc 10)

- **Cada anuncio** de una promoción de ventas debe indicar claramente su **duración** y la **cantidad mínima de unidades disponibles** (DL 1044, art. 17.3 f). "Hasta agotar stock" solo es válido si se indica cuántas unidades hay.
- Las promociones deben ser **excepcionales y temporales**; el precio mostrado debe ser el **precio final** con impuestos.
- El **precio tachado** debe haber sido realmente cobrado antes (historial de precios, doc 01).
- Los **términos y condiciones** de cada promoción deben ser accesibles; guardarlos **versionados** y vincular cada canje a la versión vigente.
- No usar **urgencia o escasez falsas** (DL 1729, patrones oscuros).

Campos obligatorios en la BD para promociones publicitadas: `startsAt`, `endsAt`, `minimumUnitsAvailable` (o stock asignado), `publicTermsVersionId`.

**En la tienda (implementado 2026-12-29).** `/promociones` anuncia las **automáticas** activas y en vigencia que son para cualquier cliente (no las de un segmento o una lista de clientes, que son ofertas dirigidas, ni las del sistema: cupones de puntos y de flujos de marketing). Cada anuncio muestra el beneficio, la **duración** en hora de Lima y, si la promoción tiene stock limitado, las **unidades mínimas disponibles**. La ficha `/promociones/<id>` existe para toda promoción que llegó a activarse —también las de cupón, pausadas o terminadas, porque el carrito y los pedidos la enlazan— con sus condiciones, límites, combinabilidad y el enlace a la **versión publicada** de sus T&C. Nunca se muestran el código interno, los códigos de cupón, el presupuesto ni los contadores de uso. Las de cupón no se anuncian en la tienda: se difunden con su código. Pendiente: listar en la ficha los productos, categorías o marcas a los que aplica (hoy lo detalla el T&C).

---

## 11. Medición

Por promoción y campaña: canjes, ingresos con promoción, descuento total otorgado, **margen** después del descuento, ticket promedio vs sin promoción, % clientes nuevos, tasa de devolución de pedidos con promoción. Requiere que cada ajuste guarde `promotionId` y `couponCodeId`.

---

## 12. Implicancias para la base de datos

| Tabla | Propósito |
|-------|-----------|
| `campaigns` | Agrupa promociones de un evento (Cyber Wow) |
| `promotions` | Regla: nombre, clase, trigger, vigencia, prioridad, exclusividad, límites, presupuesto, estado, `version` |
| `promotion_conditions` | Condiciones (tipo + parámetros **JSONB** validados por esquema Zod) |
| `promotion_actions` | Acción (tipo + parámetros JSONB: %, monto, buy/get, regalo) |
| `promotion_targets` | Filtros de productos/categorías/colecciones (incluir/excluir) |
| `promotion_eligibility` | Segmentos, clientes, canales, métodos de pago |
| `promotion_combinations` | Con qué clases/promociones se combina |
| (T&C) | Términos y condiciones versionados en `legal_document_versions` del módulo `content` (fuente única, doc 17 §3.3) |
| `promotion_gifts` | SKUs de regalo, stock asignado, opciones a elegir |
| `coupons` | Cupón ligado a una promoción, tipo (genérico/único) |
| `coupon_batches` | Lotes de códigos generados |
| `coupon_codes` | Código normalizado (único), asignado a cliente (opcional), usos |
| `promotion_usage` | Contadores atómicos (total, presupuesto consumido) |
| `redemptions` | Canje: pedido, cliente, código, monto, estado (`reserved/confirmed/released`), versión de términos |
| `order_line_adjustments` | Ajustes por línea: tipo, promoción, código, monto (en céntimos), unidades afectadas |
| `order_adjustments` | Ajustes a nivel envío/pedido (antes de prorratear) |

Las condiciones y acciones en **JSONB** permiten nuevos tipos sin migraciones; el **tipo** en columna propia permite indexar y validar.
