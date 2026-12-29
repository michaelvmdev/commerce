import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cn } from '@commerce/ui/lib/utils';
import { ActionButton } from '@/components/action/action-button';
import { DetailList } from '@/components/detail-list';
import { PageHeader, Section } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import {
  CATEGORY,
  CHANNEL,
  CUSTOMER_MESSAGE_FIELDS,
  EMAIL_STATUS,
  NOTE_FIELDS,
  PRIORITY,
  REPLY_FIELDS,
  SLA_STATE,
  TICKET_STATUS,
  type Ticket,
  type TicketMessage,
  classifyFields,
  eventText,
  minutesText,
} from '@/features/store/support/support';
import { formatDateTime, formatMoney } from '@/lib/format';
import { labelOf } from '@/lib/labels';
import { apiFetch } from '@/lib/server/backend';
import { requirePermission } from '@/lib/server/guard';
import { loadOrNotFound } from '@/lib/server/load';

export const metadata: Metadata = { title: 'Ticket' };

function Message({ message }: { readonly message: TicketMessage }) {
  if (message.kind === 'event') {
    return (
      <li className="text-center text-xs text-muted-foreground">
        {message.event ? eventText(message.event) : message.body} · {message.authorName} ·{' '}
        {formatDateTime(message.createdAt)}
      </li>
    );
  }
  const customer = message.authorKind === 'customer';
  return (
    <li
      className={cn(
        'grid max-w-[85%] gap-1 rounded-md border p-3 text-sm',
        customer ? 'justify-self-start bg-muted/40' : 'justify-self-end',
        message.kind === 'note' && 'border-dashed bg-amber-50 dark:bg-amber-950/30',
      )}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{message.authorName}</span>
        <span>{message.kind === 'note' ? 'Nota interna' : labelOf(CHANNEL, message.channel)}</span>
        <span>{formatDateTime(message.createdAt)}</span>
        {message.emailStatus && <StatusBadge map={EMAIL_STATUS} value={message.emailStatus} />}
      </div>
      <p className="whitespace-pre-wrap">
        {message.redacted ? (
          <em className="text-muted-foreground">Borrado por una solicitud ARCO</em>
        ) : (
          message.body
        )}
      </p>
    </li>
  );
}

export default async function SupportTicketPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const user = await requirePermission('ecommerce:support.manage');
  const { id } = await params;
  const ticket = await loadOrNotFound(() => apiFetch<Ticket>('store', `/backoffice/support/tickets/${id}`));
  if (ticket === null) notFound();
  const path = `/backoffice/support/tickets/${ticket.id}`;
  const body = { version: ticket.version };
  const active = ticket.status === 'open' || ticket.status === 'pending';
  const mine = ticket.assigneeStaffId === user.id;

  return (
    <div className="grid gap-4">
      <PageHeader
        title={ticket.subject}
        description={`${ticket.code} · ${labelOf(CHANNEL, ticket.channel)} · ${ticket.requester.name} (${ticket.requester.email})`}
        back={{ href: '/tienda/atencion', label: 'Tickets' }}
        badge={<StatusBadge map={TICKET_STATUS} value={ticket.status} />}
        actions={
          <div className="flex flex-wrap gap-2">
            {ticket.status !== 'closed' && (
              <ActionButton
                label="Responder"
                title="Responder al cliente"
                description="Le llega por correo y queda en la conversación."
                request={{ api: 'store', path: `${path}/replies`, body }}
                fields={REPLY_FIELDS}
                success="Respuesta enviada"
              />
            )}
            <ActionButton
              label="Nota interna"
              variant="outline"
              title="Nota interna"
              description="El cliente no la ve."
              request={{ api: 'store', path: `${path}/notes`, body }}
              fields={NOTE_FIELDS}
              success="Nota agregada"
            />
            {active && (
              <ActionButton
                label="Mensaje del cliente"
                variant="outline"
                title="Lo que escribió o dijo el cliente"
                description="Para lo que llega por WhatsApp o teléfono; reabre el plazo si estaba esperando."
                request={{ api: 'store', path: `${path}/customer-messages`, body }}
                fields={CUSTOMER_MESSAGE_FIELDS}
                success="Mensaje registrado"
              />
            )}
            {active && (
              <ActionButton
                label={mine ? 'Quitar responsable' : 'Asignármelo'}
                variant="outline"
                request={{
                  api: 'store',
                  method: 'PATCH',
                  path,
                  body: { ...body, assignee: mine ? null : 'me' },
                }}
                success={mine ? 'Sin responsable' : 'Ticket asignado'}
              />
            )}
            {ticket.status !== 'closed' && (
              <ActionButton
                label="Clasificar"
                variant="outline"
                title="Prioridad y tema"
                request={{ api: 'store', method: 'PATCH', path, body }}
                fields={classifyFields(ticket)}
                success="Ticket clasificado"
              />
            )}
            {active && (
              <ActionButton
                label="Resolver"
                variant="outline"
                request={{ api: 'store', path: `${path}/solve`, body }}
                confirm={{
                  title: '¿Marcar resuelto?',
                  description: 'Se cierra solo si el cliente no vuelve a escribir en unos días.',
                }}
                success="Ticket resuelto"
              />
            )}
            {ticket.status === 'solved' && (
              <ActionButton
                label="Reabrir"
                variant="outline"
                request={{ api: 'store', path: `${path}/reopen`, body }}
                success="Ticket reabierto"
              />
            )}
          </div>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <Section title="Conversación">
          <ol className="grid gap-3">
            {ticket.messages.map((message) => (
              <Message key={message.id} message={message} />
            ))}
          </ol>
        </Section>
        <div className="grid content-start gap-4">
          <Section title="Ticket">
            <DetailList
              items={[
                ['Prioridad', <StatusBadge key="p" map={PRIORITY} value={ticket.priority} />],
                ['Tema', labelOf(CATEGORY, ticket.category)],
                ['Responsable', ticket.assigneeName ?? '—'],
                [
                  'Primera respuesta',
                  <span key="f" className="grid gap-0.5">
                    <StatusBadge map={SLA_STATE} value={ticket.firstResponse.state} />
                    <span className="text-xs text-muted-foreground">
                      {ticket.firstRespondedAt
                        ? `Respondido ${formatDateTime(ticket.firstRespondedAt)}`
                        : `Vence ${formatDateTime(ticket.firstResponse.dueAt)}`}
                    </span>
                  </span>,
                ],
                [
                  'Resolución',
                  <span key="r" className="grid gap-0.5">
                    <StatusBadge map={SLA_STATE} value={ticket.resolution.state} />
                    <span className="text-xs text-muted-foreground">
                      {ticket.solvedAt
                        ? `Resuelto ${formatDateTime(ticket.solvedAt)}`
                        : `Vence ${formatDateTime(ticket.resolution.dueAt)}`}
                    </span>
                  </span>,
                ],
                ticket.pausedMinutes > 0 && ['En pausa', minutesText(ticket.pausedMinutes)],
                ['Creado', formatDateTime(ticket.createdAt)],
                ticket.closedAt !== null && ['Cerrado', formatDateTime(ticket.closedAt)],
                ticket.previousTicketId !== null && [
                  'Sigue a',
                  <Link
                    key="prev"
                    href={`/tienda/atencion/${ticket.previousTicketId}`}
                    className="underline-offset-4 hover:underline"
                  >
                    Ticket anterior
                  </Link>,
                ],
              ]}
            />
          </Section>
          {ticket.order !== null && (
            <Section title="Pedido">
              <DetailList
                items={[
                  [
                    'Número',
                    <Link
                      key="o"
                      href={`/tienda/pedidos/${ticket.order.id}`}
                      className="font-mono underline-offset-4 hover:underline"
                    >
                      {ticket.order.number}
                    </Link>,
                  ],
                  ['Total', formatMoney(ticket.order.totalCents)],
                  ['Fecha', formatDateTime(ticket.order.placedAt)],
                ]}
              />
            </Section>
          )}
          {ticket.related.length > 0 && (
            <Section title="Otros tickets del cliente">
              <ul className="grid gap-2 text-sm">
                {ticket.related.map((related) => (
                  <li key={related.id} className="grid">
                    <Link
                      href={`/tienda/atencion/${related.id}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {related.subject}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      <span className="font-mono">{related.code}</span> ·{' '}
                      {labelOf(TICKET_STATUS, related.status)} · {formatDateTime(related.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}
