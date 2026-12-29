import type { Metadata } from 'next';
import Link from 'next/link';
import { ResetPasswordForm } from '@/features/account/components/auth-forms';
import { param } from '@/lib/search-params';

export const metadata: Metadata = {
  title: 'Nueva contraseña',
  robots: { index: false },
  referrer: 'no-referrer',
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = param(await searchParams, 'token');
  return (
    <div className="mx-auto max-w-sm space-y-6 py-6">
      <h1 className="text-2xl font-semibold">Nueva contraseña</h1>
      {token ? (
        <ResetPasswordForm token={token} />
      ) : (
        <p className="text-sm">
          El enlace está incompleto.{' '}
          <Link href="/recuperar-contrasena" className="underline">
            Pide uno nuevo
          </Link>
          .
        </p>
      )}
    </div>
  );
}
