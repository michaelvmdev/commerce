import { Inject, Injectable } from '@nestjs/common';
import { limaDate, type IsoDate } from '@commerce/peru';

import { HOLIDAY_CALENDAR, type HolidayCalendar } from '../../../shared/application/geography';
import { NOTIFIER, type Notifier } from '../../../shared/application/notifications';
import { REPLY_TO_VARIABLE } from '../../notifications/domain/notification-template';
import { replyAddress } from '../domain/inbound-email';
import { HOLIDAY_LOOKAHEAD_DAYS } from '../domain/sla';
import { type SupportTicket } from '../domain/ticket';
import {
  SUPPORT_LINKS,
  SUPPORT_SETTINGS,
  type SupportLinks,
  type SupportSettings,
  TICKET_REPOSITORY,
  type TicketRepository,
} from './ports';

const DAY_MS = 86_400_000;

/** Feriados desde un poco antes de `from` hasta 400 días después (cubre cualquier plazo). */
export async function holidaysAround(calendar: HolidayCalendar, from: Date): Promise<ReadonlySet<IsoDate>> {
  return calendar.between(
    limaDate(new Date(from.getTime() - 30 * DAY_MS)),
    limaDate(new Date(from.getTime() + HOLIDAY_LOOKAHEAD_DAYS * DAY_MS)),
  );
}

/**
 * Correos del ticket por `notifications` (doc 21 §3–§4): el acuse al abrirlo y cada respuesta
 * pública del personal, con `Reply-To` al buzón (la respuesta del cliente vuelve al ticket) y el
 * enlace para verlo. El resultado queda en el mensaje; nunca lanza.
 */
@Injectable()
export class SupportMailer {
  constructor(
    @Inject(NOTIFIER) private readonly notifier: Notifier,
    @Inject(TICKET_REPOSITORY) private readonly tickets: TicketRepository,
    @Inject(SUPPORT_LINKS) private readonly links: SupportLinks,
    @Inject(SUPPORT_SETTINGS) private readonly settings: SupportSettings,
    @Inject(HOLIDAY_CALENDAR) private readonly calendar: HolidayCalendar,
  ) {}

  holidays(from: Date): Promise<ReadonlySet<IsoDate>> {
    return holidaysAround(this.calendar, from);
  }

  /** Enlace para ver el ticket: la cuenta, el enlace firmado del invitado o la página de ayuda. */
  ticketUrl(ticket: SupportTicket): string {
    const base = this.settings.storefrontUrl.replace(/\/+$/, '');
    const { requester } = ticket.snapshot;
    if (requester.customerId !== null) return `${base}/cuenta/consultas/${ticket.id}`;
    const token = this.links.accessToken(ticket.number);
    return token === null ? `${base}/ayuda` : `${base}/ayuda/consultas/${token}`;
  }

  replyTo(ticket: SupportTicket): string | null {
    if (this.settings.inboundAddress === null) return null;
    const token = this.links.replyToken(ticket.number);
    return token === null ? null : replyAddress(this.settings.inboundAddress, token);
  }

  async acknowledge(ticket: SupportTicket, messageId: string, body: string): Promise<void> {
    await this.send(ticket, messageId, 'support_ticket_received', `support_ticket_received:${ticket.id}`, {
      message: body,
    });
  }

  async reply(ticket: SupportTicket, messageId: string, body: string, agentName: string): Promise<void> {
    await this.send(ticket, messageId, 'support_reply', `support_reply:${messageId}`, {
      message: body,
      agentName,
      solved: ticket.status === 'solved',
    });
  }

  private async send(
    ticket: SupportTicket,
    messageId: string,
    template: string,
    idempotencyKey: string,
    extra: Record<string, unknown>,
  ): Promise<void> {
    const props = ticket.snapshot;
    const replyTo = this.replyTo(ticket);
    const outcome = await this.notifier.notify({
      template,
      to: props.requester.email,
      customerId: props.requester.customerId,
      idempotencyKey,
      source: { type: 'support.ticket', id: ticket.id },
      variables: {
        requesterName: props.requester.name,
        ticketNumber: ticket.code,
        subject: props.subject,
        ticketUrl: this.ticketUrl(ticket),
        ...(replyTo === null ? {} : { [REPLY_TO_VARIABLE]: replyTo }),
        ...extra,
      },
    });
    try {
      await this.tickets.recordEmail(messageId, outcome.status, outcome.logId);
    } catch {
      // El correo ya salió (o quedó para reintento): no anotarlo no cambia el ticket.
    }
  }
}
