import { type NextRequest } from 'next/server';
import { clientInfoOf, upstreamClientHeaders } from '@/lib/server/client-info';
import { serverEnv } from '@/lib/server/env';

/**
 * Baja en un clic (RFC 8058): el correo de marketing lleva `List-Unsubscribe: <…/baja?token=…>` y
 * `List-Unsubscribe-Post`; el proveedor de correo hace `POST /baja?token=…` y `proxy.ts` lo trae
 * aquí. Se reenvía a `POST /api/v1/store/unsubscribe` sin pedir nada más al cliente.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const token = request.nextUrl.searchParams.get('token');
  if (token === null || token === '' || token.length > 500) return new Response(null, { status: 400 });
  try {
    const upstream = await fetch(
      `${serverEnv().API_URL}/store/unsubscribe?token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        headers: { accept: 'application/json', ...upstreamClientHeaders(clientInfoOf(request.headers)) },
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      },
    );
    await upstream.body?.cancel();
    return new Response(null, { status: upstream.ok ? 200 : upstream.status === 422 ? 400 : 502 });
  } catch {
    return new Response(null, { status: 502 });
  }
}
