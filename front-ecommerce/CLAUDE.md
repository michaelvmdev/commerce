# front-ecommerce — Tienda online

Aplicación **Next.js (App Router) + React + TypeScript + Tailwind CSS + shadcn/ui** para clientes finales en Perú. Consume `back-ecommerce` a través de su **BFF**. Stack, despliegue en Vercel y requisitos de Perú en `../CLAUDE.md` (se carga automáticamente).

**Estado:** sin código. No generar el proyecto hasta que el usuario lo pida.

## Datos de ejecución (previstos)

- Puerto local: `3000` · producción en **Vercel**
- API (solo en el servidor, para el BFF): `API_URL=http://localhost:3001/api/v1`
- Locale `es-PE`, moneda `S/`, zona horaria `America/Lima`

## Páginas previstas

- Home, catálogo con filtros, detalle de producto
- Carrito (con mensajes de progreso de promociones), checkout (dirección con Ubigeo, boleta o factura con DNI/RUC, pago), confirmación
- **Seguimiento de pedido** también para invitados (número de pedido + email)
- Registro, login, recuperar contraseña
- Mi cuenta: perfil, direcciones, pedidos, comprobantes, **solicitar devolución/cambio**, lista de deseos, **centro de preferencias** (consentimientos y comunicaciones), exportar/eliminar mis datos (ARCO)
- Reseñas y preguntas en la ficha de producto; encuestas NPS por enlace (fase de crecimiento)
- Puntos, gift cards y referidos (fase de crecimiento)
- Términos y condiciones de cada promoción (versionados)
- **Libro de Reclamaciones** (enlace visible en el pie de todas las páginas)
- Términos y condiciones, política de privacidad, cambios y devoluciones

## Lineamientos

- **Server Components por defecto**; `"use client"` solo donde haya interactividad.
- **BFF**: el navegador habla solo con los route handlers de Next; estos llaman al back y manejan las cookies `httpOnly` (sin tokens en `localStorage`).
- Precios mostrados **con IGV incluido**.
- Pago con **Culqi Checkout**: la tarjeta se tokeniza en el navegador con la llave pública; solo el token viaja al back. Nunca manejar datos de tarjeta en nuestro código.
- Catálogo con **ISR/caché** y buen **SEO** (metadata, sitemap, JSON-LD de producto).
- Consentimientos de datos personales (Ley 29733) explícitos y separados (marketing aparte).
- Estructura por **features** (`src/features/catalog`, `cart`, `checkout`, `account`, `returns`, `reviews`, `complaints`…); componentes base desde `packages/ui`.
- Tipos y cliente HTTP **generados con orval** desde el Swagger; no escribir tipos de API a mano.
- Carrito de invitado persistido en cliente y fusionado con el del servidor al iniciar sesión.
- Accesibilidad (WCAG AA) y diseño mobile-first (gran parte del tráfico en Perú es móvil).

## Comandos

_Se completarán al generar el proyecto (con pnpm: `dev`, `test`, `test:cov`, `e2e`, `lint`, `build`)._
