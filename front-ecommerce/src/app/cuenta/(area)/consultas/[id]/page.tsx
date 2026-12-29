import type { Metadata } from 'next';
import Link from 'next/link';
import { TicketConversation } from '@/features/support/components/ticket-conversation';
import { myTicket } from '@/features/support/support';

export const metadata: Metadata = { title: 'Consulta', robots: { index: false } };

export default async function MyTicketPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ticket = await myTicket(id);
  return (
    <div className="space-y-4">
      <Link href="/cuenta/consultas" className="text-sm underline">
        ← Mis consultas
      </Link>
      <TicketConversation ticket={ticket} target={{ kind: 'customer', ticketId: ticket.id }} />
    </div>
  );
}
