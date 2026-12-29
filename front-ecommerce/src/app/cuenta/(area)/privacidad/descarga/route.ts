import { NextResponse } from 'next/server';
import { shopCall } from '@/lib/server/shop';

/** Derecho de acceso: el JSON del backend como descarga (sin caché; queda registrada en el backend). */
export async function GET() {
  const result = await shopCall<unknown>('/customers/me/data-export', { auth: 'required' });
  if (!result.ok) {
    return NextResponse.json(
      { title: 'No se pudo descargar', status: result.problem.status },
      { status: result.problem.status },
    );
  }
  return new NextResponse(JSON.stringify(result.value, null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment; filename="mis-datos.json"',
      'cache-control': 'private, no-store',
    },
  });
}
