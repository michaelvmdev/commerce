import { type NextRequest } from 'next/server';
import { forward } from '@/lib/server/forward';

interface Context {
  readonly params: Promise<{ readonly path: string[] }>;
}

async function handle(request: NextRequest, context: Context): Promise<Response> {
  const { path } = await context.params;
  return forward('store', request, path);
}

export { handle as DELETE, handle as GET, handle as PATCH, handle as POST, handle as PUT };
