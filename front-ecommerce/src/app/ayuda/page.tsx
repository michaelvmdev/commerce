import type { Metadata } from 'next';
import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { storeSettings } from '@/features/content/content';
import { TicketFormView } from '@/features/support/components/ticket-form';
import { orderForTicket } from '@/features/support/support';
import { type SearchParams, param } from '@/lib/search-params';
import { currentCustomer } from '@/lib/server/shop';

export const metadata: Metadata = {
  title: 'Atención al cliente',
  description: 'Escríbenos tu consulta sobre pedidos, envíos, cambios, pagos o productos.',
  alternates: { canonical: '/ayuda' },
};

export default async function HelpPage({ searchParams }: { readonly searchParams: Promise<SearchParams> }) {
  const [settings, customer, order] = await Promise.all([
    storeSettings(),
    currentCustomer(),
    searchParams.then((query) => orderForTicket(param(query, 'pedido'))),
  ]);
  const contact = settings.contact;
  const whatsapp = contact?.whatsapp?.replace(/\D/g, '') ?? '';
  return (
    <div className="mx-auto grid max-w-5xl gap-8 md:grid-cols-[1fr_18rem]">
      <section className="space-y-4">
        <h1 className="text-2xl font-semibold">Atención al cliente</h1>
        <p className="text-sm text-muted-foreground">
          {customer === null
            ? 'Cuéntanos qué necesitas y te respondemos por correo.'
            : `Hola, ${customer.firstName}. Verás la respuesta en «Mis consultas» y en tu correo.`}
        </p>
        <TicketFormView signedIn={customer !== null} order={order} idempotencyKey={randomUUID()} />
      </section>
      <aside className="space-y-4 text-sm">
        {contact !== undefined && (
          <div className="rounded-md border p-4">
            <h2 className="font-medium">Otros canales</h2>
            <ul className="mt-2 space-y-1">
              {contact.phone !== null && <li>Teléfono: {contact.phone}</li>}
              {whatsapp !== '' && (
                <li>
                  <a href={`https://wa.me/${whatsapp}`} rel="noopener noreferrer" className="underline">
                    WhatsApp
                  </a>
                </li>
              )}
              {contact.email !== null && (
                <li>
                  <a href={`mailto:${contact.email}`} className="underline">
                    {contact.email}
                  </a>
                </li>
              )}
              {contact.hours !== null && <li className="text-muted-foreground">{contact.hours}</li>}
            </ul>
          </div>
        )}
        <div className="rounded-md border p-4">
          <h2 className="font-medium">¿Dónde está mi pedido?</h2>
          <p className="mt-1 text-muted-foreground">
            Revisa su estado y el envío en{' '}
            <Link href="/seguimiento" className="underline">
              Seguimiento de pedido
            </Link>{' '}
            con el número y tu correo.
          </p>
        </div>
        <div className="rounded-md border p-4">
          <h2 className="font-medium">¿Quieres presentar un reclamo?</h2>
          <p className="mt-1 text-muted-foreground">
            Usa el{' '}
            <Link href="/libro-de-reclamaciones" className="underline">
              Libro de Reclamaciones
            </Link>
            . Te respondemos en un plazo máximo de 15 días hábiles.
          </p>
        </div>
        {customer !== null && (
          <Link href="/cuenta/consultas" className="block underline">
            Ver mis consultas
          </Link>
        )}
      </aside>
    </div>
  );
}
