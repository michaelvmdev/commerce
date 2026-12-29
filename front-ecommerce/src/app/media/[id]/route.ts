import { serverEnv } from '@/lib/server/env';

/**
 * Imágenes públicas del backend (`GET /api/v1/files/:id`, disco local) servidas desde el dominio de
 * la tienda, con su caché inmutable. Con Vercel Blob las URLs ya son absolutas y no pasan por aquí.
 */
const ID = /^[0-9a-zA-Z-]{1,64}$/;

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  if (!ID.test(id)) return new Response('Not found', { status: 404 });
  let upstream: Response;
  try {
    upstream = await fetch(`${serverEnv().API_URL}/files/${id}`, { signal: AbortSignal.timeout(15_000) });
  } catch {
    return new Response('Unavailable', { status: 502 });
  }
  if (!upstream.ok) return new Response('Not found', { status: upstream.status === 404 ? 404 : 502 });
  const headers = new Headers();
  for (const name of ['content-type', 'content-length', 'etag', 'last-modified']) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set(
    'cache-control',
    upstream.headers.get('cache-control') ?? 'public, max-age=31536000, immutable',
  );
  headers.set('x-content-type-options', 'nosniff');
  return new Response(upstream.body, { status: 200, headers });
}
