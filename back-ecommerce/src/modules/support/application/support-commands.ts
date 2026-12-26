import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import {
  type Clock,
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';

import {
  type InboundEmailOutcome,
  ReceiveInboundEmailCommand,
} from '../../../shared/application/inbound-email';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  authenticationVerdict,
  inboundMessageBody,
  parseAddress,
  replyTokenIn,
  ticketNumberInSubject,
  ticketSubjectOf,
} from '../domain/inbound-email';
import { limaMonthRange, supportMetrics, type SupportMetrics } from '../domain/metrics';
import {
  type ReplyStatus,
  type StaffActor,
  SupportTicket,
  type TicketChannel,
  type TicketProps,
  type TicketSla,
  ticketCode,
} from '../domain/ticket';
import {
  type CustomerTicketSummary,
  DuplicateInboundEmailError,
  INBOUND_EMAIL_LOG,
  INBOUND_EMAIL_READER,
  type InboundEmailLog,
  type InboundEmailReader,
  type InboundEmailRecord,
  type MessageView,
  type RelatedTicket,
  SUPPORT_DIRECTORY,
  SUPPORT_LINKS,
  SUPPORT_POLICIES,
  SUPPORT_QUERIES,
  SUPPORT_SETTINGS,
  type SupportDirectory,
  type SupportLinks,
  type SupportPolicies,
  type SupportQueries,
  type SupportSettings,
  TICKET_REPOSITORY,
  type TicketFilter,
  type TicketOrder,
  type TicketRepository,
  type TicketSummary,
} from './ports';
import { SupportMailer } from './support-mailer';

const ticketNotFound = () =>
  err(DomainError.notFound('support.ticket_not_found', 'No encontramos ese ticket'));
const versionMismatch = (currentVersion: number) =>
  err(
    DomainError.conflict('support.version_mismatch', 'El ticket cambió mientras lo revisabas; recarga', {
      currentVersion,
    }),
  );
const orderNotFound = () =>
  err(
    DomainError.validation('support.order_not_found', 'Ese pedido no es tuyo o no existe', {
      field: 'orderId',
    }),
  );

const RETRIES = 3;

/** Datos que ve el cliente de su ticket (sin notas ni historial interno). */
export interface CustomerTicketView {
  readonly id: string;
  readonly code: string;
  readonly subject: string;
  readonly category: string;
  readonly status: string;
  readonly orderNumber: number | null;
  readonly createdAt: Date;
  readonly messages: readonly {
    readonly id: string;
    readonly fromStore: boolean;
    readonly authorName: string;
    readonly body: string;
    readonly createdAt: Date;
  }[];
}

export interface TicketDetail {
  readonly ticket: TicketProps & { readonly code: string };
  readonly sla: TicketSla;
  readonly messages: readonly MessageView[];
  readonly order: TicketOrder | null;
  readonly related: readonly RelatedTicket[];
}

async function validOrder(
  directory: SupportDirectory,
  orderId: string | null,
  requester: { customerId: string | null; email: string },
): Promise<Result<string | null, DomainError>> {
  if (orderId === null) return ok(null);
  const order = await directory.order(orderId);
  if (order === null) return orderNotFound();
  const mine =
    (requester.customerId !== null && order.customerId === requester.customerId) ||
    order.email.toLowerCase() === requester.email.trim().toLowerCase();
  return mine ? ok(order.id) : orderNotFound();
}

// ─── Abrir un ticket (tienda) ────────────────────────────────────────────────

export interface OpenTicketInput {
  readonly customerId: string | null;
  readonly name: string | null;
  readonly email: string | null;
  readonly subject: string;
  readonly category: string;
  readonly body: string;
  readonly orderId: string | null;
}

export interface OpenedTicket {
  readonly id: string;
  readonly code: string;
  /** Enlace del invitado (null con cuenta o sin secreto). */
  readonly accessToken: string | null;
}

export class OpenTicketCommand {
  constructor(readonly input: OpenTicketInput) {}
}

/** Formulario de contacto o «Mis consultas» (doc 21 §2): con cuenta usa su nombre y correo. */
@CommandHandler(OpenTicketCommand)
export class OpenTicketHandler implements ICommandHandler<
  OpenTicketCommand,
  Result<OpenedTicket, DomainError>
> {
  constructor(
    @Inject(TICKET_REPOSITORY) private readonly tickets: TicketRepository,
    @Inject(SUPPORT_DIRECTORY) private readonly directory: SupportDirectory,
    @Inject(SUPPORT_POLICIES) private readonly policies: SupportPolicies,
    @Inject(SUPPORT_LINKS) private readonly links: SupportLinks,
    private readonly mailer: SupportMailer,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ input }: OpenTicketCommand): Promise<Result<OpenedTicket, DomainError>> {
    const now = this.clock.now();
    let requester: { customerId: string | null; name: string; email: string };
    if (input.customerId !== null) {
      const customer = await this.directory.customer(input.customerId);
      if (customer === null || !customer.active) {
        return err(DomainError.notFound('support.customer_not_found', 'No encontramos tu cuenta'));
      }
      requester = { customerId: customer.id, name: customer.name, email: customer.email };
    } else {
      requester = { customerId: null, name: input.name ?? '', email: input.email ?? '' };
    }
    const order = await validOrder(this.directory, input.orderId, requester);
    if (!order.ok) return order;
    const [policy, holidays, number] = await Promise.all([
      this.policies.policyAt(now),
      this.mailer.holidays(now),
      this.tickets.nextNumber(),
    ]);
    const messageId = this.ids.next();
    const opened = SupportTicket.open({
      id: this.ids.next(),
      number,
      messageId,
      channel: 'web',
      subject: input.subject,
      category: input.category,
      body: input.body,
      requester,
      orderId: order.value,
      registeredBy: null,
      previousTicketId: null,
      inboundEmailId: null,
      slaPolicy: policy,
      holidays,
      at: now,
    });
    if (!opened.ok) return opened;
    const ticket = opened.value;
    const body = ticket.newMessages[0]!.body;
    await this.tickets.create(ticket);
    await this.mailer.acknowledge(ticket, messageId, body);
    return ok({
      id: ticket.id,
      code: ticket.code,
      accessToken: requester.customerId === null ? this.links.accessToken(ticket.number) : null,
    });
  }
}

// ─── Registrar un ticket de WhatsApp o teléfono (backoffice) ────────────────

export interface RegisterTicketInput {
  readonly channel: Extract<TicketChannel, 'whatsapp' | 'phone'>;
  readonly customerId: string | null;
  readonly name: string | null;
  readonly email: string | null;
  readonly subject: string;
  readonly category: string;
  readonly priority: string | null;
  readonly body: string;
  readonly orderId: string | null;
}

export class RegisterTicketCommand {
  constructor(
    readonly input: RegisterTicketInput,
    readonly staff: StaffActor,
  ) {}
}

@CommandHandler(RegisterTicketCommand)
export class RegisterTicketHandler implements ICommandHandler<
  RegisterTicketCommand,
  Result<{ id: string; code: string }, DomainError>
> {
  constructor(
    @Inject(TICKET_REPOSITORY) private readonly tickets: TicketRepository,
    @Inject(SUPPORT_DIRECTORY) private readonly directory: SupportDirectory,
    @Inject(SUPPORT_POLICIES) private readonly policies: SupportPolicies,
    private readonly mailer: SupportMailer,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    input,
    staff,
  }: RegisterTicketCommand): Promise<Result<{ id: string; code: string }, DomainError>> {
    const now = this.clock.now();
    let requester: { customerId: string | null; name: string; email: string };
    if (input.customerId !== null) {
      const customer = await this.directory.customer(input.customerId);
      if (customer === null || !customer.active) {
        return err(
          DomainError.validation('support.customer_not_found', 'No encontramos ese cliente', {
            field: 'customerId',
          }),
        );
      }
      requester = { customerId: customer.id, name: customer.name, email: customer.email };
    } else {
      requester = { customerId: null, name: input.name ?? '', email: input.email ?? '' };
    }
    const order = await validOrder(this.directory, input.orderId, requester);
    if (!order.ok) return order;
    const [policy, holidays, number] = await Promise.all([
      this.policies.policyAt(now),
      this.mailer.holidays(now),
      this.tickets.nextNumber(),
    ]);
    const messageId = this.ids.next();
    const opened = SupportTicket.open({
      id: this.ids.next(),
      number,
      messageId,
      channel: input.channel,
      subject: input.subject,
      category: input.category,
      ...(input.priority === null ? {} : { priority: input.priority }),
      body: input.body,
      requester,
      orderId: order.value,
      registeredBy: staff,
      previousTicketId: null,
      inboundEmailId: null,
      slaPolicy: policy,
      holidays,
      at: now,
    });
    if (!opened.ok) return opened;
    const ticket = opened.value;
    const body = ticket.newMessages[0]!.body;
    await this.tickets.create(ticket);
    await this.mailer.acknowledge(ticket, messageId, body);
    return ok({ id: ticket.id, code: ticket.code });
  }
}

// ─── Mensaje del cliente (cuenta o enlace del invitado) ─────────────────────

export type CustomerTicketRef =
  | { readonly kind: 'customer'; readonly customerId: string; readonly ticketId: string }
  | { readonly kind: 'token'; readonly token: string };

async function ticketFor(
  ref: CustomerTicketRef,
  tickets: TicketRepository,
  links: SupportLinks,
): Promise<SupportTicket | null> {
  if (ref.kind === 'customer') {
    const ticket = await tickets.findById(ref.ticketId);
    return ticket !== null && ticket.belongsToCustomer(ref.customerId) ? ticket : null;
  }
  const number = links.verifyAccess(ref.token);
  if (number === null) return null;
  const ticket = await tickets.findByNumber(number);
  // Si el invitado creó después una cuenta, el enlace sigue valiendo para ese ticket.
  return ticket;
}

export class CustomerReplyCommand {
  constructor(
    readonly ref: CustomerTicketRef,
    readonly body: string,
  ) {}
}

@CommandHandler(CustomerReplyCommand)
export class CustomerReplyHandler implements ICommandHandler<
  CustomerReplyCommand,
  Result<void, DomainError>
> {
  constructor(
    @Inject(TICKET_REPOSITORY) private readonly tickets: TicketRepository,
    @Inject(SUPPORT_LINKS) private readonly links: SupportLinks,
    private readonly mailer: SupportMailer,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ ref, body }: CustomerReplyCommand): Promise<Result<void, DomainError>> {
    for (let attempt = 1; ; attempt++) {
      const ticket = await ticketFor(ref, this.tickets, this.links);
      if (ticket === null) return ticketNotFound();
      const now = this.clock.now();
      const version = ticket.version;
      const added = ticket.addCustomerMessage({
        id: this.ids.next(),
        body,
        channel: 'web',
        eventId: this.ids.next(),
        holidays: await this.mailer.holidays(ticket.snapshot.createdAt),
        at: now,
      });
      if (!added.ok) return added;
      try {
        await this.tickets.save(ticket, version);
        return ok(undefined);
      } catch (error) {
        if (!(error instanceof ConcurrencyConflictError) || attempt >= RETRIES) throw error;
      }
    }
  }
}

// ─── Acciones del personal ───────────────────────────────────────────────────

export type StaffTicketAction =
  | { readonly type: 'reply'; readonly body: string; readonly status: ReplyStatus }
  | { readonly type: 'note'; readonly body: string }
  | { readonly type: 'customer_message'; readonly body: string; readonly channel: 'whatsapp' | 'phone' }
  | {
      readonly type: 'update';
      readonly priority?: string;
      readonly category?: string;
      /** `me` = quien lo pide; null = sin responsable; ausente = no cambia. */
      readonly assignee?: 'me' | null;
    }
  | { readonly type: 'solve' }
  | { readonly type: 'reopen' };

export class StaffTicketActionCommand {
  constructor(
    readonly ticketId: string,
    readonly version: number,
    readonly action: StaffTicketAction,
    readonly staff: StaffActor,
  ) {}
}

/**
 * Responder (y cambiar el estado en el mismo paso), nota interna, registrar lo que el cliente dijo
 * por WhatsApp o teléfono, asignar, cambiar prioridad o tema, resolver o reabrir (doc 21 §6). Con
 * la `version` que vio el personal; la respuesta pública manda `support_reply`.
 */
@CommandHandler(StaffTicketActionCommand)
export class StaffTicketActionHandler implements ICommandHandler<
  StaffTicketActionCommand,
  Result<{ version: number }, DomainError>
> {
  constructor(
    @Inject(TICKET_REPOSITORY) private readonly tickets: TicketRepository,
    private readonly mailer: SupportMailer,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    ticketId,
    version,
    action,
    staff,
  }: StaffTicketActionCommand): Promise<Result<{ version: number }, DomainError>> {
    const ticket = await this.tickets.findById(ticketId);
    if (ticket === null) return ticketNotFound();
    if (ticket.version !== version) return versionMismatch(ticket.version);
    const now = this.clock.now();
    const holidays = await this.mailer.holidays(ticket.snapshot.createdAt);
    let replyId: string | null = null;
    let changed = true;
    switch (action.type) {
      case 'reply': {
        replyId = this.ids.next();
        const done = ticket.reply({
          id: replyId,
          body: action.body,
          by: staff,
          status: action.status,
          eventId: this.ids.next(),
          holidays,
          at: now,
        });
        if (!done.ok) return done;
        break;
      }
      case 'note': {
        const done = ticket.addNote({ id: this.ids.next(), body: action.body, by: staff, at: now });
        if (!done.ok) return done;
        break;
      }
      case 'customer_message': {
        const done = ticket.addCustomerMessage({
          id: this.ids.next(),
          body: action.body,
          channel: action.channel,
          registeredBy: staff,
          eventId: this.ids.next(),
          holidays,
          at: now,
        });
        if (!done.ok) return done;
        break;
      }
      case 'update': {
        changed = false;
        if (action.priority !== undefined) {
          const done = ticket.changePriority(action.priority, staff, this.ids.next(), holidays, now);
          if (!done.ok) return done;
          changed ||= done.value;
        }
        if (action.category !== undefined) {
          const done = ticket.changeCategory(action.category, staff, this.ids.next(), now);
          if (!done.ok) return done;
          changed ||= done.value;
        }
        if (action.assignee !== undefined) {
          const done = ticket.assign(action.assignee === 'me' ? staff : null, staff, this.ids.next(), now);
          if (!done.ok) return done;
          changed ||= done.value;
        }
        break;
      }
      case 'solve': {
        const done = ticket.solve(staff, this.ids.next(), holidays, now);
        if (!done.ok) return done;
        break;
      }
      case 'reopen': {
        const done = ticket.reopen(staff, this.ids.next(), holidays, now);
        if (!done.ok) return done;
        break;
      }
    }
    if (!changed) return ok({ version: ticket.version });
    try {
      await this.tickets.save(ticket, version);
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) return versionMismatch(version + 1);
      throw error;
    }
    if (action.type === 'reply' && replyId !== null) {
      await this.mailer.reply(ticket, replyId, action.body.trim(), staff.name);
    }
    return ok({ version: ticket.version });
  }
}

// ─── Cierre automático (Vercel Cron) ─────────────────────────────────────────

export const AUTO_CLOSE_BATCH = 200;

export class AutoCloseTicketsCommand {}

/** Cierra los tickets resueltos hace 7 días sin respuesta del cliente (doc 21 §2). */
@CommandHandler(AutoCloseTicketsCommand)
export class AutoCloseTicketsHandler implements ICommandHandler<
  AutoCloseTicketsCommand,
  { checked: number; closed: number }
> {
  constructor(
    @Inject(TICKET_REPOSITORY) private readonly tickets: TicketRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<{ checked: number; closed: number }> {
    const now = this.clock.now();
    const ids = await this.tickets.solvedBefore(new Date(now.getTime() - 7 * 86_400_000), AUTO_CLOSE_BATCH);
    let closed = 0;
    for (const id of ids) {
      const ticket = await this.tickets.findById(id);
      if (ticket === null) continue;
      const version = ticket.version;
      if (!ticket.autoClose(this.ids.next(), now)) continue;
      try {
        await this.tickets.save(ticket, version);
        closed += 1;
      } catch (error) {
        // Cambió mientras tanto (p. ej. el cliente respondió): queda para la siguiente corrida.
        if (!(error instanceof ConcurrencyConflictError)) throw error;
      }
    }
    return { checked: ids.length, closed };
  }
}

// ─── Correo entrante (webhook de Resend) ─────────────────────────────────────

type ReceiveEmailOutcome = InboundEmailOutcome;

/**
 * Doc 21 §4: el correo se agrega al ticket del token del `Reply-To`, o al del `[TCK-…]` del asunto
 * si lo manda el solicitante; si no (o si el ticket está cerrado), abre uno nuevo de canal `email`.
 * Descarta lo que falla SPF+DKIM o DMARC y lo que manda la propia tienda. Idempotente por el id de
 * Resend.
 */
@CommandHandler(ReceiveInboundEmailCommand)
export class ReceiveSupportEmailHandler implements ICommandHandler<
  ReceiveInboundEmailCommand,
  ReceiveEmailOutcome
> {
  constructor(
    @Inject(TICKET_REPOSITORY) private readonly tickets: TicketRepository,
    @Inject(INBOUND_EMAIL_LOG) private readonly log: InboundEmailLog,
    @Inject(INBOUND_EMAIL_READER) private readonly reader: InboundEmailReader,
    @Inject(SUPPORT_DIRECTORY) private readonly directory: SupportDirectory,
    @Inject(SUPPORT_POLICIES) private readonly policies: SupportPolicies,
    @Inject(SUPPORT_LINKS) private readonly links: SupportLinks,
    @Inject(SUPPORT_SETTINGS) private readonly settings: SupportSettings,
    private readonly mailer: SupportMailer,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ providerEmailId }: ReceiveInboundEmailCommand): Promise<ReceiveEmailOutcome> {
    if (!this.reader.enabled || this.settings.inboundAddress === null) return 'disabled';
    if (await this.log.exists('resend', providerEmailId)) return 'duplicate';
    const email = await this.reader.read(providerEmailId);
    if (email === null) return 'not_found';
    const sender = parseAddress(email.from);
    const base: Omit<InboundEmailRecord, 'status' | 'reason' | 'ticketId'> = {
      id: this.ids.next(),
      provider: 'resend',
      providerEmailId,
      fromAddress: (sender?.email ?? email.from).slice(0, 320),
      toAddresses: email.to,
      subject: email.subject === null ? null : email.subject.slice(0, 300),
      receivedAt: email.receivedAt,
    };
    const drop = async (status: 'ignored' | 'rejected', reason: string): Promise<ReceiveEmailOutcome> => {
      await this.log.record({ ...base, status, reason, ticketId: null });
      return status;
    };
    if (sender === null) return drop('rejected', 'invalid_sender');
    const own = [...this.settings.ownAddresses, this.settings.inboundAddress]
      .map((address) => parseAddress(address)?.email)
      .filter((address): address is string => address !== undefined);
    const inboundDomain = parseAddress(this.settings.inboundAddress)?.email.split('@')[1];
    if (own.includes(sender.email) || sender.email.split('@')[1] === inboundDomain) {
      return drop('ignored', 'own_address');
    }
    if (authenticationVerdict(email.authentication) === 'fail')
      return drop('rejected', 'authentication_failed');
    const body = inboundMessageBody(email);
    try {
      for (let attempt = 1; ; attempt++) {
        const outcome = await this.route(email.to, email.subject, sender, body, base);
        if (outcome !== 'retry') return outcome;
        if (attempt >= RETRIES) throw new ConcurrencyConflictError('SupportTicket', providerEmailId);
      }
    } catch (error) {
      if (error instanceof DuplicateInboundEmailError) return 'duplicate';
      throw error;
    }
  }

  private async route(
    to: readonly string[],
    subject: string | null,
    sender: { name: string | null; email: string },
    body: string,
    base: Omit<InboundEmailRecord, 'status' | 'reason' | 'ticketId'>,
  ): Promise<ReceiveEmailOutcome | 'retry'> {
    const now = this.clock.now();
    const token = replyTokenIn(to, this.settings.inboundAddress!);
    const byToken = token === null ? null : this.links.verifyReply(token);
    let ticket = byToken === null ? null : await this.tickets.findByNumber(byToken);
    let reason = 'reply_token';
    if (ticket === null) {
      const number = ticketNumberInSubject(subject);
      const candidate = number === null ? null : await this.tickets.findByNumber(number);
      if (candidate !== null && candidate.snapshot.requester.email === sender.email) {
        ticket = candidate;
        reason = 'subject';
      }
    }
    if (ticket !== null && ticket.status !== 'closed') {
      const requester = ticket.snapshot.requester;
      const sameSender = requester.email === sender.email;
      const version = ticket.version;
      const added = ticket.addCustomerMessage({
        id: this.ids.next(),
        body,
        channel: 'email',
        authorName: sameSender ? requester.name : (sender.name ?? sender.email),
        inboundEmailId: base.id,
        eventId: this.ids.next(),
        holidays: await this.mailer.holidays(ticket.snapshot.createdAt),
        at: now,
      });
      if (!added.ok) return this.dropAs('rejected', added.error.code, base);
      try {
        await this.tickets.save(ticket, version, {
          ...base,
          status: 'attached',
          reason: sameSender ? reason : `${reason}_other_sender`,
          ticketId: ticket.id,
        });
        return 'attached';
      } catch (error) {
        if (error instanceof ConcurrencyConflictError) return 'retry';
        throw error;
      }
    }
    const customer = await this.directory.verifiedCustomerByEmail(sender.email);
    const [policy, holidays, number] = await Promise.all([
      this.policies.policyAt(now),
      this.mailer.holidays(now),
      this.tickets.nextNumber(),
    ]);
    const messageId = this.ids.next();
    const opened = SupportTicket.open({
      id: this.ids.next(),
      number,
      messageId,
      channel: 'email',
      subject: ticketSubjectOf(subject),
      category: 'other',
      body,
      requester:
        customer === null
          ? { customerId: null, name: sender.name ?? sender.email.split('@')[0]!, email: sender.email }
          : { customerId: customer.id, name: customer.name, email: customer.email },
      orderId: null,
      registeredBy: null,
      previousTicketId: ticket?.id ?? null,
      inboundEmailId: base.id,
      slaPolicy: policy,
      holidays,
      at: now,
    });
    if (!opened.ok) return this.dropAs('rejected', opened.error.code, base);
    const created = opened.value;
    await this.tickets.create(created, {
      ...base,
      status: 'created',
      reason: ticket === null ? null : 'previous_ticket_closed',
      ticketId: created.id,
    });
    await this.mailer.acknowledge(created, messageId, created.newMessages[0]?.body ?? body);
    return 'created';
  }

  private async dropAs(
    status: 'ignored' | 'rejected',
    reason: string,
    base: Omit<InboundEmailRecord, 'status' | 'reason' | 'ticketId'>,
  ): Promise<ReceiveEmailOutcome> {
    await this.log.record({ ...base, status, reason, ticketId: null });
    return status;
  }
}

// ─── Consultas ────────────────────────────────────────────────────────────────

export class ListTicketsQuery {
  constructor(readonly filter: TicketFilter) {}
}

@QueryHandler(ListTicketsQuery)
export class ListTicketsHandler implements IQueryHandler<
  ListTicketsQuery,
  { items: TicketSummary[]; total: number }
> {
  constructor(
    @Inject(SUPPORT_QUERIES) private readonly queries: SupportQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute({ filter }: ListTicketsQuery): Promise<{ items: TicketSummary[]; total: number }> {
    return this.queries.tickets(filter, this.clock.now());
  }
}

export class GetTicketQuery {
  constructor(readonly ticketId: string) {}
}

@QueryHandler(GetTicketQuery)
export class GetTicketHandler implements IQueryHandler<GetTicketQuery, Result<TicketDetail, DomainError>> {
  constructor(
    @Inject(TICKET_REPOSITORY) private readonly tickets: TicketRepository,
    @Inject(SUPPORT_QUERIES) private readonly queries: SupportQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ ticketId }: GetTicketQuery): Promise<Result<TicketDetail, DomainError>> {
    const ticket = await this.tickets.findById(ticketId);
    if (ticket === null) return ticketNotFound();
    const props = ticket.snapshot;
    const [messages, order, related] = await Promise.all([
      this.queries.messages(ticket.id, true),
      props.orderId === null ? Promise.resolve(null) : this.queries.order(props.orderId),
      this.queries.related({
        id: ticket.id,
        customerId: props.requester.customerId,
        email: props.requester.email,
      }),
    ]);
    return ok({
      ticket: { ...props, code: ticket.code },
      sla: ticket.sla(this.clock.now()),
      messages,
      order,
      related,
    });
  }
}

export class CustomerTicketsQuery {
  constructor(
    readonly customerId: string,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(CustomerTicketsQuery)
export class CustomerTicketsHandler implements IQueryHandler<
  CustomerTicketsQuery,
  { items: CustomerTicketSummary[]; total: number }
> {
  constructor(@Inject(SUPPORT_QUERIES) private readonly queries: SupportQueries) {}

  execute({
    customerId,
    page,
    pageSize,
  }: CustomerTicketsQuery): Promise<{ items: CustomerTicketSummary[]; total: number }> {
    return this.queries.customerTickets(customerId, page, pageSize);
  }
}

export class CustomerTicketQuery {
  constructor(readonly ref: CustomerTicketRef) {}
}

@QueryHandler(CustomerTicketQuery)
export class CustomerTicketHandler implements IQueryHandler<
  CustomerTicketQuery,
  Result<CustomerTicketView, DomainError>
> {
  constructor(
    @Inject(TICKET_REPOSITORY) private readonly tickets: TicketRepository,
    @Inject(SUPPORT_LINKS) private readonly links: SupportLinks,
    @Inject(SUPPORT_QUERIES) private readonly queries: SupportQueries,
  ) {}

  async execute({ ref }: CustomerTicketQuery): Promise<Result<CustomerTicketView, DomainError>> {
    const ticket = await ticketFor(ref, this.tickets, this.links);
    if (ticket === null) return ticketNotFound();
    const props = ticket.snapshot;
    const [messages, order] = await Promise.all([
      this.queries.messages(ticket.id, false),
      props.orderId === null ? Promise.resolve(null) : this.queries.order(props.orderId),
    ]);
    return ok({
      id: ticket.id,
      code: ticketCode(props.number),
      subject: props.subject,
      category: props.category,
      status: props.status,
      orderNumber: order?.number ?? null,
      createdAt: props.createdAt,
      messages: messages.map((message) => ({
        id: message.id,
        fromStore: message.authorKind === 'staff',
        authorName: message.authorKind === 'staff' ? message.authorName : props.requester.name,
        body: message.body,
        createdAt: message.createdAt,
      })),
    });
  }
}

export class SupportMetricsQuery {
  constructor(readonly month: string) {}
}

@QueryHandler(SupportMetricsQuery)
export class SupportMetricsHandler implements IQueryHandler<
  SupportMetricsQuery,
  Result<SupportMetrics & { month: string }, DomainError>
> {
  constructor(
    @Inject(SUPPORT_QUERIES) private readonly queries: SupportQueries,
    private readonly mailer: SupportMailer,
  ) {}

  async execute({
    month,
  }: SupportMetricsQuery): Promise<Result<SupportMetrics & { month: string }, DomainError>> {
    const range = limaMonthRange(month);
    if (range === null) {
      return err(
        DomainError.validation('support.invalid_month', 'Indica el mes como AAAA-MM', { field: 'month' }),
      );
    }
    const rows = await this.queries.metricRows(range.from, range.to);
    const holidays = await this.mailer.holidays(new Date(range.from.getTime() - 60 * 86_400_000));
    const toMetric = (row: (typeof rows.created)[number]) => ({ ...row, schedule: row.slaPolicy.schedule });
    return ok({
      month,
      ...supportMetrics(
        {
          created: rows.created.map(toMetric),
          firstResponded: rows.firstResponded.map(toMetric),
          solved: rows.solved.map(toMetric),
        },
        holidays,
      ),
    });
  }
}
