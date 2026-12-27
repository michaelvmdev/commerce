# 0006. Backoffice `front-erp`: BFF con la sesión del ERP en cookies propias, renovación solo en `proxy.ts` y Vitest para los fronts

- Estado: propuesto
- Fecha: 2026-12-26
- Decisores: usuario (+ Claude como asistente)

## Contexto

`front-erp` es el único panel del personal (doc 17 §3.1). Habla con `back-erp` y con `back-ecommerce` con el mismo JWT del `iam` del ERP (ADR 0002). Hay que decidir cuatro cosas:

1. **Dónde vive la sesión.** El ERP entrega el JWT de acceso (15 min) en el cuerpo. El refresh token y el valor CSRF llegan en sus propias cookies (`erp_refresh` con `Path=/api/v1/auth` y `SameSite=Strict`, y `erp_csrf`), que el navegador no puede mandar a otro dominio.
2. **Quién renueva.** El ERP **rota** el refresh token en cada uso y, si recibe uno ya rotado, **revoca toda la familia**, sin periodo de gracia. Dos renovaciones a la vez del mismo navegador cierran la sesión.
3. **Qué pasa por el BFF.** El navegador no debe ver tokens ni poder llamar a rutas internas (Cron, eventos firmados, reserva de stock).
4. **Con qué se prueba.** El CLAUDE.md raíz dice Jest, pero el front es ESM puro, con React 19, Next 16 y componentes de Radix.

Versiones: Next 16.5.3 (App Router, `proxy.ts`), React 19.3.1, Tailwind 4.3.5, TanStack Query 5.108.10 y Table 9.3.8, orval 8.56.0, Vitest 5.1.2, MSW 3.0.13 y Playwright 1.66.1.

## Opciones consideradas

### Sesión

1. **Token en `localStorage` y llamadas directas a los backends.** Simple, pero cualquier XSS roba la sesión, hay CORS hacia dos dominios y la IP real se pierde.
2. **Cookies propias del dominio del backoffice, manejadas por el BFF.** `bo_access`, `bo_refresh` y `bo_csrf`, todas `httpOnly`, `SameSite=Lax` y `Secure` en producción. El BFF guarda lo que el ERP fija en sus cookies y lo devuelve como `Cookie` y `X-CSRF-Token` al renovar o cerrar sesión. El navegador no ve ningún token. Es lo que pide el CLAUDE.md raíz.

### Renovación

1. **Cada route handler y Server Component renueva cuando le toca.** Una página con varias llamadas en paralelo dispara varias renovaciones y el ERP revoca la familia.
2. **Solo `proxy.ts` renueva**, antes de la página o de la llamada al BFF, cuando faltan menos de 2 minutos:
   - deja las cookies nuevas en la petición (para los Server Components) y en la respuesta;
   - no renueva en las precargas (`next-router-prefetch`);
   - en la instancia, una sola renovación en curso por token, y el resultado se recuerda 30 s para quien llegue con el token viejo.
3. **Periodo de gracia en el ERP** (aceptar el token anterior unos segundos). Es lo más robusto entre instancias, pero cambia el `iam` y su detección de reutilización (ADR 0002).

### Superficie del BFF

1. **Un route handler por endpoint.** Mucho código repetido.
2. **Proxy genérico** `/api/erp/[...path]` y `/api/store/[...path]` **con lista de lo permitido**:
   - quedan fuera de la sesión `auth/*` (salvo `GET auth/me`), `internal`, `integration`, `stock-reservations`, `.well-known` y `health`;
   - de la tienda, solo `backoffice/*` y `files/*`;
   - en las escrituras, `Origin` y `Sec-Fetch-Site` del mismo sitio;
   - nunca se devuelven `Set-Cookie` ni caché.
   - El login, el cierre de sesión, la contraseña y el 2FA van como **Server Actions**, que escriben las cookies con `cookies()`.

### Pruebas

1. **Jest con SWC**, como en los backends. Hace falta un transform para JSX y ESM, más los mocks de CSS y de `next/*`; con `--experimental-vm-modules` hay fricción con las dependencias solo-ESM del front.
2. **Vitest**: ESM nativo, mismo pipeline que Vite (`@vitejs/plugin-react`), entorno `jsdom` por archivo, compatible con Testing Library y MSW, y la API de Jest (`describe`/`expect`/`vi.fn`).

## Decisión

- **Sesión en cookies propias manejadas por el BFF** (opción 2).
- **Renovación solo en `proxy.ts`**, con deduplicación y memoria de 30 s por instancia (opción 2).
- **Proxy genérico con lista de lo permitido** y Server Actions para la sesión.
- Las páginas leen con **Server Components** (`apiFetch` del servidor, con el Bearer de la cookie). Las mutaciones del navegador usan los **clientes de orval** (uno por Swagger, `tags-split`, URLs `/api/erp/...` y `/api/store/...`) a través del BFF.
- Los Swagger se versionan en `front-erp/openapi/`. Se exportan con `pnpm --filter back-erp openapi:export` y `pnpm --filter back-ecommerce openapi:export` (Nest en modo `preview`, sin base de datos).
- **`SameSite=Lax`** y no `Strict`: el resumen diario por correo (ADR 0005) enlaza al backoffice y debe abrir con la sesión. Las escrituras se protegen igual por el chequeo de `Origin`.
- **Vitest para los fronts** (`front-erp` y `packages/ui`); los backends siguen con Jest (ADR 0001). Pruebas e2e con **Playwright** contra backends falsos (`front-erp/e2e/fake-backend.ts`), sin base de datos.
- **`packages/ui`** se consume desde el código fuente (`transpilePackages`). Tailwind lo escanea con `@source`.

## Consecuencias

- Positivas:
  - Ningún token en el navegador.
  - Una sola renovación por navegación.
  - La IP real llega a los backends (`X-Client-IP` con `BFF_PROXY_SECRET`).
  - Las rutas internas no se pueden llamar desde el navegador.
  - Pruebas rápidas sin Docker (126 unitarias, cobertura ≥ 80 %).
- Negativas / deuda aceptada:
  - **Entre instancias de Vercel la deduplicación no aplica.** Dos pestañas que justo renuevan en funciones distintas pueden cerrar la sesión, y el personal vuelve a ingresar.
  - Los cambios en un Swagger exigen reexportarlo y regenerar (`pnpm --filter front-erp api:generate`; Turborepo lo hace antes de `build`, `typecheck` y `test`).
  - Dos corredores de pruebas en el monorepo (Jest y Vitest).
- Cuándo revisarla:
  - si aparecen cierres de sesión por renovación concurrente: agregar un periodo de gracia corto en el `iam` del ERP (opción 3) o guardar la deduplicación en Redis (Upstash);
  - si Jest gana soporte ESM estable sin flags, evaluar unificar.
