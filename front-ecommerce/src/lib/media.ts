/**
 * URL de una imagen del catálogo o del contenido para la tienda: las rutas propias del backend
 * (`/api/v1/files/<id>`, disco local) pasan por `/media/<id>` (mismo dominio, con caché); las
 * absolutas (Vercel Blob) quedan igual. Sin URL, null.
 */
export function mediaUrl(url: string | null | undefined): string | null {
  if (url === null || url === undefined || url === '') return null;
  const match = /^\/api\/v1\/files\/([0-9a-zA-Z-]+)$/.exec(url);
  if (match !== null) return `/media/${match[1]}`;
  if (url.startsWith('https://') || url.startsWith('/')) return url;
  return null;
}

/** URL absoluta (JSON-LD, Open Graph y feeds). */
export function absoluteUrl(path: string, siteUrl: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return `${siteUrl.replace(/\/+$/, '')}${path.startsWith('/') ? '' : '/'}${path}`;
}
