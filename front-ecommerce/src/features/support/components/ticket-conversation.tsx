import { type CustomerTicketDto } from '@/generated/store/model';
import { formatDateTime } from '@/lib/format';
import { TICKET_CATEGORY_LABELS, TICKET_STATUS_LABELS } from '../schema';
import { TicketReplyForm, type ReplyTarget } from './ticket-reply-form';

/** Conversación de una consulta (sin las notas internas: el backend no las manda) y la respuesta. */
export function TicketConversation({
  ticket,
  target,
}: {
  readonly ticket: CustomerTicketDto;
  readonly target: ReplyTarget;
}) {
  return (
    <article className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">{ticket.subject}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Consulta {ticket.code} · {TICKET_CATEGORY_LABELS[ticket.category]} ·{' '}
          <span className="font-medium text-foreground">{TICKET_STATUS_LABELS[ticket.status]}</span>
          {ticket.orderNumber !== null && <> · Pedido N.º {ticket.orderNumber}</>}
        </p>
      </header>
      <ol className="space-y-3">
        {ticket.messages.map((message) => (
          <li
            key={message.id}
            className={`rounded-md border p-4 ${message.fromStore ? 'bg-muted' : 'sm:ml-12'}`}
          >
            <p className="text-sm font-medium">
              {message.fromStore ? `${message.authorName} (tienda)` : message.authorName}
              <span className="ml-2 font-normal text-muted-foreground">
                {formatDateTime(message.createdAt)}
              </span>
            </p>
            <p className="mt-2 whitespace-pre-line text-sm">{message.body}</p>
          </li>
        ))}
      </ol>
      {ticket.status === 'closed' ? (
        <p className="text-sm text-muted-foreground">
          Esta consulta está cerrada. Si necesitas algo más, abre una nueva.
        </p>
      ) : (
        <TicketReplyForm target={target} />
      )}
    </article>
  );
}
