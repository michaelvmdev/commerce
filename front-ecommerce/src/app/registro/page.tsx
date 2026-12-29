import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { RegisterFormView } from '@/features/account/components/auth-forms';
import { param } from '@/lib/search-params';
import { safeNextPath } from '@/lib/server/session';
import { currentCustomer } from '@/lib/server/shop';

export const metadata: Metadata = { title: 'Crear cuenta', robots: { index: false } };

export default async function RegisterPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = param(await searchParams, 'next');
  if ((await currentCustomer()) !== null) redirect(safeNextPath(next));
  return (
    <div className="mx-auto max-w-md space-y-6 py-6">
      <h1 className="text-2xl font-semibold">Crear cuenta</h1>
      <RegisterFormView {...(next === undefined ? {} : { next })} />
      <p className="text-center text-sm">
        ¿Ya tienes cuenta?{' '}
        <Link
          href={next ? `/ingresar?next=${encodeURIComponent(next)}` : '/ingresar'}
          className="font-medium underline"
        >
          Ingresa
        </Link>
      </p>
    </div>
  );
}
