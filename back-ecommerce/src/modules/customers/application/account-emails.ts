import { type EmailMessage } from '../../../shared/application/email';

/**
 * Correos de la cuenta (es-PE). Plantillas mínimas: el módulo `notifications` (doc 09) las
 * reemplazará por plantillas editables con la marca de la tienda.
 */

export function verificationEmail(input: {
  to: string;
  firstName: string;
  link: string;
  hours: number;
}): EmailMessage {
  const intro = `Hola ${input.firstName}, confirma tu correo para proteger tu cuenta y recibir tus pedidos.`;
  return {
    to: input.to,
    subject: 'Confirma tu correo',
    text: `${intro}\n\n${input.link}\n\nEl enlace vence en ${input.hours} horas. Si no creaste una cuenta, ignora este mensaje.`,
    html: layout(
      `<p>${escapeHtml(intro)}</p>
<p><a href="${escapeHtml(input.link)}">Confirmar mi correo</a></p>
<p>El enlace vence en ${input.hours} horas. Si no creaste una cuenta, ignora este mensaje.</p>`,
    ),
  };
}

export function passwordResetEmail(input: {
  to: string;
  firstName: string;
  link: string;
  minutes: number;
}): EmailMessage {
  const intro = `Hola ${input.firstName}, recibimos un pedido para restablecer tu contraseña.`;
  return {
    to: input.to,
    subject: 'Restablece tu contraseña',
    text: `${intro}\n\n${input.link}\n\nEl enlace vence en ${input.minutes} minutos y sirve una sola vez. Si no lo pediste, ignora este mensaje: tu contraseña no cambia.`,
    html: layout(
      `<p>${escapeHtml(intro)}</p>
<p><a href="${escapeHtml(input.link)}">Elegir una nueva contraseña</a></p>
<p>El enlace vence en ${input.minutes} minutos y sirve una sola vez. Si no lo pediste, ignora este mensaje: tu contraseña no cambia.</p>`,
    ),
  };
}

/** Enlace a una página de la tienda con el token en la query (`?token=`): el front lo envía a esta API. */
export function storefrontLink(base: string, path: string, token: string): string {
  const url = new URL(path, base.endsWith('/') ? base : `${base}/`);
  url.searchParams.set('token', token);
  return url.toString();
}

function layout(body: string): string {
  return `<!doctype html><html lang="es-PE"><body style="font-family:Arial,sans-serif;line-height:1.5">${body}</body></html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
