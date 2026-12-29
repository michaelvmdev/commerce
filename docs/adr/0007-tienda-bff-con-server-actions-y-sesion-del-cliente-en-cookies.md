# 0007. Tienda `front-ecommerce`: BFF con Server Components y Server Actions, sesión del cliente y carrito de invitado en cookies propias

- Estado: propuesto
- Fecha: 2026-12-29
- Decisores: usuario (+ Claude como asistente)

## Contexto

La tienda pública habla solo con `back-ecommerce`. Los clientes tienen identidad propia: JWT de acceso de 15 min en el cuerpo, refresh token rotado en la cookie `shop_refresh` (`Path=/api/v1/customers/auth`) y CSRF en `shop_csrf`. Si llega un refresh ya rotado, el backend **revoca toda la familia**. El carrito de invitado se identifica con un token opaco en `X-Cart-Token` y se fusiona al iniciar sesión. Además:

- El catálogo debe ser rápido y con SEO (caché, metadata, sitemap, JSON-LD).
- El pago con Culqi tokeniza la tarjeta en el navegador; solo el token viaja al backend.
- Los correos enlazan a la tienda (encuestas, baja, consultas, reseñas), y Gmail/Yahoo hacen `POST` para la baja en un clic (RFC 8058).
- El backoffice ya resolvió la sesión con un BFF y cookies propias (ADR 0006), pero con un proxy genérico y clientes orval en el navegador.

## Opciones consideradas

1. **Como el backoffice: proxy genérico `/api/store/[...path]` y clientes orval en el navegador.** Reutiliza el patrón, pero expone al navegador toda la superficie pública y de cliente del backend y obliga a listas de lo permitido.
2. **Server Components para leer y Server Actions para escribir, sin proxy genérico.** El navegador solo ve páginas y acciones con nombre; cada acción valida con Zod y llama al endpoint concreto desde el servidor. Unos pocos route handlers quedan para lo que no puede ser acción (sesión del encabezado, Ubigeo del selector, baja en un clic, imágenes).
3. **Llamadas directas del navegador al backend con CORS.** Tokens visibles para cualquier XSS y la IP real se pierde.

## Decisión

Elegimos la **opción 2**:

- **Cookies propias** del dominio de la tienda: `sf_access`, `sf_refresh`, `sf_csrf` (`httpOnly`, `SameSite=Lax`, `Secure` en producción), `sf_cart` (token del carrito de invitado) y `sf_orders` (pedidos de invitado `{orderId, cartToken}` para volver a ver y pagar el pedido sin cuenta).
- **Solo `proxy.ts` renueva** la sesión (faltan < 2 min), sin renovar en precargas; una renovación en curso por token y el resultado recordado 30 s en la instancia (`lib/server/refresh.ts`), como en el ADR 0006. `/cuenta/*` sin sesión lleva a `/ingresar?next=…`.
- **Lecturas**: `publicGet` (caché de datos de Next con etiquetas, sin sesión) para catálogo y contenido; `shopFetch` con `auth: 'optional' | 'required'` y el token del carrito para lo personal.
- **Escrituras**: Server Actions que devuelven `ActionResult` (`ok`, `invalid`, `failure` con Problem Details, `loginRequired`) y llevan `Idempotency-Key` en checkout, pago, reclamos y consultas.
- **orval solo genera modelos**; las funciones generadas no se importan.
- **Pago**: Culqi Checkout y Culqi 3DS cargados en el navegador con la llave pública que entrega el backend; URLs de los scripts configurables (`CULQI_SCRIPT_URL`, `CULQI_3DS_SCRIPT_URL`) para el e2e.
- **Pruebas**: Vitest (ADR 0006) y Playwright contra un backend falso sin dependencias (`e2e/fake-backend.ts`), que también sirve Culqi falsos.

## Consecuencias

- Positivas: el navegador no ve tokens ni rutas del backend que no use la tienda; validación y errores en un solo lugar; páginas públicas cacheables; e2e sin base de datos ni llaves de Culqi.
- Negativas / deuda aceptada: dos renovaciones simultáneas desde instancias distintas de Vercel aún pueden revocar la familia (mismo riesgo que el ADR 0006); las Server Actions no son una API reutilizable por una futura app móvil; algunos modelos de orval con opcionales anulables se tipan a mano (hoja de reclamación).
- Cuándo revisarla: si aparece una app móvil o un segundo front que necesite la misma API, o si `back-ecommerce` agrega un periodo de gracia al refresh.
