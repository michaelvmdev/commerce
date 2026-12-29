import type { Metadata } from 'next';
import Link from 'next/link';
import { ComplaintLookup } from '@/features/complaints/components/complaint-lookup';

export const metadata: Metadata = {
  title: 'Consultar una hoja de reclamación',
  alternates: { canonical: '/libro-de-reclamaciones/consulta' },
  robots: { index: false },
};

export default function ComplaintLookupPage() {
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="text-2xl font-semibold">Consultar una hoja de reclamación</h1>
      <p className="text-sm text-muted-foreground">
        Escribe el número que te enviamos por correo y el correo con que la registraste.
      </p>
      <ComplaintLookup />
      <p className="text-sm">
        <Link href="/libro-de-reclamaciones" className="underline">
          Registrar una nueva hoja
        </Link>
      </p>
    </div>
  );
}
