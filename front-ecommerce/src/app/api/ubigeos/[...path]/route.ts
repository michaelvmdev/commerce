import { serverEnv } from '@/lib/server/env';

/**
 * Selectores encadenados de Ubigeo para los formularios de dirección (componente de cliente):
 * `/api/ubigeos/departments`, `/api/ubigeos/departments/15/provinces`,
 * `/api/ubigeos/provinces/1501/districts`. Datos públicos con caché de un día.
 */
export function ubigeoPath(segments: readonly string[]): string | null {
  const [first, code, last] = segments;
  if (segments.length === 1 && first === 'departments') return '/store/ubigeos/departments';
  if (segments.length !== 3) return null;
  if (first === 'departments' && last === 'provinces' && /^\d{2}$/.test(code ?? '')) {
    return `/store/ubigeos/departments/${code}/provinces`;
  }
  if (first === 'provinces' && last === 'districts' && /^\d{4}$/.test(code ?? '')) {
    return `/store/ubigeos/provinces/${code}/districts`;
  }
  return null;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const path = ubigeoPath((await context.params).path);
  if (path === null) return Response.json({ status: 404, title: 'No encontrado' }, { status: 404 });
  let upstream: Response;
  try {
    upstream = await fetch(`${serverEnv().API_URL}${path}`, {
      headers: { accept: 'application/json' },
      next: { revalidate: 86_400 },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return Response.json({ status: 502, title: 'La tienda no respondió' }, { status: 502 });
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
      'cache-control': upstream.ok ? 'public, max-age=3600, s-maxage=86400' : 'no-store',
    },
  });
}
