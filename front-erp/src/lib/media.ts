/**
 * URL de un archivo de la tienda para mostrarlo en el backoffice: las rutas propias del backend
 * (`/api/v1/files/<id>`, disco local) pasan por el BFF; las absolutas (Vercel Blob) quedan igual.
 */
export function storeMediaUrl(url: string): string {
  if (url.startsWith('/api/v1/')) return `/api/store/${url.slice('/api/v1/'.length)}`;
  return url;
}
