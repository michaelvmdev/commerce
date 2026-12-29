import type { Metadata } from 'next';
import Link from 'next/link';
import { UnsubscribeButton } from '@/features/marketing/components/unsubscribe-button';
import { unsubscribeInfo } from '@/features/marketing/unsubscribe';
import { type SearchParams, param } from '@/lib/search-params';

export const metadata: Metadata = {
  title: 'Dejar de recibir correos',
  robots: { index: false },
  referrer: 'no-referrer',
};

/**
 * Página del enlace de baja. Abrirla no da de baja (los antivirus del correo abren los enlaces):
 * se confirma con el botón. La baja en un clic de Gmail/Yahoo es el `POST /baja` (ver `proxy.ts`).
 */
export default async function UnsubscribePage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const token = param(await searchParams, 'token');
  const info = await unsubscribeInfo(token);
  return (
    <div className="mx-auto max-w-xl space-y-4 py-6">
      <h1 className="text-2xl font-semibold">Dejar de recibir correos</h1>
      {info === null || token === undefined ? (
        <p>Este enlace no es válido. Revisa que lo hayas copiado completo del correo.</p>
      ) : info.subscribed ? (
        <>
          <p>¿Quieres dejar de recibir ofertas y novedades en {info.email}?</p>
          <UnsubscribeButton token={token} email={info.email} />
        </>
      ) : (
        <p>{info.email} ya no recibe nuestras ofertas ni novedades.</p>
      )}
      <p className="text-sm text-muted-foreground">
        Si tienes cuenta, también puedes elegir qué temas recibir en{' '}
        <Link href="/cuenta/preferencias" className="underline">
          tus preferencias
        </Link>
        .
      </p>
    </div>
  );
}
