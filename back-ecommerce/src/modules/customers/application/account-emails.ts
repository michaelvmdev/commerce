/**
 * Enlaces de los correos de la cuenta. Las plantillas (verificar correo, restablecer
 * contraseña) viven en el módulo `notifications` (`email_verification`, `password_reset`).
 */

/** Enlace a una página de la tienda con el token en la query (`?token=`): el front lo envía a esta API. */
export function storefrontLink(base: string, path: string, token: string): string {
  const url = new URL(path, base.endsWith('/') ? base : `${base}/`);
  url.searchParams.set('token', token);
  return url.toString();
}
