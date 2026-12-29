import type { Metadata } from 'next';
import Link from 'next/link';
import { Pagination } from '@/components/pagination';
import { TICKET_STATUS_LABELS } from '@/features/support/schema';
import { myTickets } from '@/features/support/support';
import { formatDate } from '@/lib/format';
import { type SearchParams, pageParam } from '@/lib/search-params';

export const metadata: Metadata = { title: 'Mis consultas', robots: { index: false } };

export default async function MyTicketsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const list = await myTickets(pageParam(await searchParams));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Mis consultas</h1>
        <Link href="/ayuda" className="rounded-md border px-3 py-2 text-sm font-medium hover:bg-accent">
          Nueva consulta
        </Link>
      </div>
      {list.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tienes consultas.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {list.items.map((ticket) => (
            <li key={ticket.id}>
              <Link
                href={`/cuenta/consultas/${ticket.id}`}
                className="flex flex-wrap items-center justify-between gap-2 p-4 text-sm hover:bg-muted/50"
              >
                <span>
                  <span className="block font-medium">{ticket.subject}</span>
                  <span className="text-muted-foreground">
                    {ticket.code} · {formatDate(ticket.updatedAt)}
                    {ticket.orderNumber !== null && ` · Pedido N.º ${ticket.orderNumber}`}
                  </span>
                </span>
                <span className="text-xs font-medium">{TICKET_STATUS_LABELS[ticket.status]}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Pagination
        page={list.page}
        pageSize={list.pageSize}
        total={list.total}
        hrefFor={(target) => `/cuenta/consultas?pagina=${target}`}
      />
    </div>
  );
}
