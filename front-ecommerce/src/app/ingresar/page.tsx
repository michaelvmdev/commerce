import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { LoginFormView } from '@/features/account/components/auth-forms';
import { param } from '@/lib/search-params';
import { safeNextPath } from '@/lib/server/session';
import { currentCustomer } from '@/lib/server/shop';

export const metadata: Metadata = { title: 'Ingresar', robots: { index: false } };

export default async function LoginPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = param(await searchParams, 'next');
  if ((await currentCustomer()) !== null) redirect(safeNextPath(next));
  return (
    <div className="mx-auto max-w-sm space-y-6 py-6">
      <h1 className="text-2xl font-semibold">Ingresar</h1>
      <LoginFormView {...(next === undefined ? {} : { next })} />
      <p className="text-center text-sm">
        ¿Es tu primera compra?{' '}
        <Link
          href={next ? `/registro?next=${encodeURIComponent(next)}` : '/registro'}
          className="font-medium underline"
        >
          Crea tu cuenta
        </Link>
      </p>
      <p className="text-center text-sm">
        ¿Compraste sin cuenta?{' '}
        <Link href="/seguimiento" className="underline">
          Sigue tu pedido
        </Link>
      </p>
    </div>
  );
}
