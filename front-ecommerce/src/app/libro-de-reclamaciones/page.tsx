import type { Metadata } from 'next';
import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { ComplaintFormView } from '@/features/complaints/components/complaint-form';
import { storeName, storeSettings } from '@/features/content/content';
import { formatDate, limaToday } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Libro de Reclamaciones',
  description: 'Registra un reclamo o una queja. No necesitas cuenta ni número de pedido.',
  alternates: { canonical: '/libro-de-reclamaciones' },
};

export const dynamic = 'force-dynamic';

export default async function ComplaintsBookPage() {
  const settings = await storeSettings();
  const identity = settings.legal_identity;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Libro de Reclamaciones</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Hoja de reclamación virtual · {formatDate(limaToday())}
        </p>
      </header>
      <section aria-label="Datos del proveedor" className="rounded-md border p-4 text-sm">
        <p className="font-medium">{identity?.legalName ?? storeName(settings)}</p>
        {identity !== undefined && (
          <>
            <p>RUC {identity.ruc}</p>
            <p>{identity.fiscalAddress}</p>
          </>
        )}
      </section>
      <p className="text-sm">
        No necesitas una cuenta ni el número de pedido. ¿Ya registraste una hoja?{' '}
        <Link href="/libro-de-reclamaciones/consulta" className="underline">
          Consulta su estado
        </Link>
        .
      </p>
      <ComplaintFormView idempotencyKey={randomUUID()} />
      <footer className="space-y-2 border-t pt-4 text-xs text-muted-foreground">
        <p>
          La formulación del reclamo no impide acudir a otras vías de solución de controversias ni es
          requisito previo para interponer una denuncia ante el Indecopi.
        </p>
        <p>
          El proveedor debe dar respuesta al reclamo o queja en un plazo no mayor a quince (15) días hábiles
          improrrogables.
        </p>
      </footer>
    </div>
  );
}
