import { serverEnv } from '@/lib/server/env';

const PASSED_HEADERS = ['content-type', 'cache-control', 'x-feed-items', 'x-feed-skipped'];

/** Reenvía el feed del backend (caché de 1 h en el CDN, como la del backend). */
export async function proxyFeed(file: 'google.xml' | 'meta.csv'): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetch(`${serverEnv().API_URL}/store/feeds/${file}`, {
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return new Response('Feed no disponible', { status: 502 });
  }
  const headers = new Headers();
  for (const name of PASSED_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.ok ? 200 : 502, headers });
}
