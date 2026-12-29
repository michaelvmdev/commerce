import type { Metadata } from 'next';
import { VerifyEmail } from '@/features/account/components/auth-forms';
import { param } from '@/lib/search-params';

export const metadata: Metadata = {
  title: 'Verificar correo',
  robots: { index: false },
  referrer: 'no-referrer',
};

export default async function VerifyEmailPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = param(await searchParams, 'token');
  return (
    <div className="mx-auto max-w-md space-y-6 py-6">
      <h1 className="text-2xl font-semibold">Verificar correo</h1>
      {token ? (
        <VerifyEmail token={token} />
      ) : (
        <p className="text-sm">El enlace está incompleto. Ábrelo de nuevo desde el correo.</p>
      )}
    </div>
  );
}
