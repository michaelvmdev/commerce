import type { Metadata } from 'next';
import { TicketConversation } from '@/features/support/components/ticket-conversation';
import { guestTicket } from '@/features/support/support';

export const metadata: Metadata = { title: 'Tu consulta', robots: { index: false }, referrer: 'no-referrer' };

export default async function GuestTicketPage({ params }: { readonly params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ticket = await guestTicket(token);
  return (
    <div className="mx-auto max-w-3xl">
      <p className="mb-4 rounded-md border bg-muted p-3 text-sm">
        Guarda este enlace: con él sigues la conversación sin crear una cuenta.
      </p>
      <TicketConversation ticket={ticket} target={{ kind: 'guest', token }} />
    </div>
  );
}
