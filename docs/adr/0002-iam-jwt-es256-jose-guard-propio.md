# 0002. iam: JWT ES256 con `jose`, guard propio, refresh rotado en cookie y 2FA obligatorio para admin

- Estado: propuesto
- Fecha: 2026-12-13
- Decisores: usuario (+ Claude como asistente)

## Contexto

`iam` (back-erp) es el **proveedor de identidad único del personal** (doc 17 §3.2): firma los JWT con clave asimétrica y publica un JWKS para que `back-ecommerce` los verifique sin compartir secretos. `CLAUDE.md` preveía `@nestjs/passport` + `@nestjs/jwt`, argon2, refresh token rotado con detección de reutilización en cookie `httpOnly`, CSRF en el refresh, 2FA (TOTP) y bloqueo tras intentos fallidos; `back-erp/CLAUDE.md` exige **2FA obligatorio para `admin`**.

Restricciones:

- Serverless (Vercel Functions): sin estado entre requests; las claves de firma tienen que vivir en la BD (tabla `signing_keys`) y rotarse sin redeploy.
- `@nestjs/jwt` (sobre `jsonwebtoken`) firma con PEM pero **no exporta JWK ni publica JWKS**; habría que sumar otra librería igual.
- Passport aporta poco con un solo esquema (Bearer) y agrega una capa de estrategias y dependencias.

## Opciones consideradas

1. `@nestjs/passport` + `@nestjs/jwt` (+ otra librería para JWK/JWKS).
2. **`jose`** (firma, verificación, JWK/JWKS, `createLocalJWKSet`/`createRemoteJWKSet`) + **guard propio** de NestJS.
3. Un IdP externo (Auth0, Cognito, Keycloak): costo y dependencia externa para un equipo pequeño; el modelo de datos ya está diseñado.

## Decisión

Opción 2:

- **JWT ES256** firmados con `jose`. `iss = IAM_ISSUER`, `aud = ["erp","ecommerce"]`, TTL 15 min. Claims definidos en `packages/contracts` (`staffAccessTokenClaimsSchema`): `email`, `name`, `amr`, `pending`, `permissions` (con prefijo `erp:` / `ecommerce:`).
- **Claves en `signing_keys`**: privada cifrada con AES-256-GCM usando la clave maestra `IAM_ENCRYPTION_KEY`; se crea una al primer uso. JWKS público en `GET /api/v1/.well-known/jwks.json` (claves `active` + `retiring`). Caché por instancia de 5 min; un `kid` desconocido recarga como máximo cada 30 s.
- **Guard global** (`StaffAuthGuard`, `APP_GUARD`): todo exige JWT salvo `@Public()`; permisos con `@RequirePermissions(...)`; puerto `AccessTokenVerifier` en `shared/`. `back-ecommerce` lo implementa con `createRemoteJWKSet` (`RemoteJwksStaffTokenVerifier`, `aud = ecommerce`; 503 si el JWKS no responde) y tiene una **copia** del guard: moverlo a un paquete compartido cuando haya un tercer consumidor o cambie a menudo.
- **Pasos pendientes** en el token (`pending`: `password_change`, `totp_enrollment`): con pasos pendientes solo responden los endpoints `@AllowPendingSteps()` (perfil, cambio de contraseña, activación de 2FA). Así se fuerza cambiar la contraseña temporal y el 2FA de `admin` sin flujos aparte.
- **Contraseñas**: argon2id con `@node-rs/argon2` (binario precompilado, sin scripts de instalación) y parámetros OWASP (m = 19 MiB, t = 2, p = 1). Política NIST 800-63B: mínimo 12 caracteres, lista de obvias, sin nombre ni correo.
- **Refresh token**: opaco de 256 bits, solo su SHA-256 en BD; rotación por familia; reutilizar uno rotado (o dos refresh simultáneos) revoca toda la familia. Viaja en cookie `erp_refresh` (`httpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/v1/auth`); CSRF por doble envío (`erp_csrf` + cabecera `X-CSRF-Token`) en refresh y logout.
- **TOTP** RFC 6238 implementado con `node:crypto` (~60 líneas, probado con los vectores del RFC) en lugar de `otplib`: sin dependencia extra y sin el cambio a solo ESM de su v13. Secreto cifrado con la misma clave maestra.
- **Bloqueo**: 5 fallos (contraseña o código) → 15 min. Cada intento queda en `user_login_attempts`. El login no revela si el correo existe (hash ficticio con el mismo costo).
- **Primer admin**: comando `pnpm iam:bootstrap-admin` (solo si no hay usuarios), con contraseña temporal.

## Consecuencias

- Positivas: una sola librería para firmar, verificar y publicar claves; `back-ecommerce` verificará con la clave pública; sin secretos compartidos entre backs; rotación de claves sin redeploy.
- Negativas / deuda aceptada:
  - Mantener código de seguridad propio (guard, TOTP, cookies). Mitigado con pruebas unitarias, vectores de los RFC y e2e.
  - **`IAM_ENCRYPTION_KEY` es crítica**: si se pierde, hay que regenerar claves de firma (cierra sesiones) y todos deben reactivar 2FA. Guardarla en las variables de Vercel por entorno y en un gestor de secretos.
  - Pendiente: **rate limiting** del login por IP (`@nestjs/throttler` con Redis/Upstash), protección contra **reutilización del mismo código TOTP** dentro de su ventana, **comando de rotación** de claves de firma y de la clave maestra, suspender/reactivar usuarios, y un límite absoluto de duración de la sesión (hoy el refresh es deslizante de 7 días).
  - La IP registrada es la del BFF hasta que se configure `trust proxy` y el BFF reenvíe `X-Forwarded-For`.
- Cuándo revisarla: si se necesita SSO (Google Workspace / Microsoft) para el personal, evaluar un IdP externo o OIDC.
