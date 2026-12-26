import { ConcurrencyConflictError } from '@commerce/kernel';

import { type HolidayCalendar } from '../../../shared/application/geography';
import { type NotificationRequest, type Notifier } from '../../../shared/application/notifications';
import { ReceiveInboundEmailCommand } from '../../../shared/application/inbound-email';
import { type InboundEmail } from '../domain/inbound-email';
import { DEFAULT_SLA_POLICY } from '../domain/sla';
import { SupportTicket } from '../domain/ticket';
import {
  type CustomerContact,
  DuplicateInboundEmailError,
  type EmailStatus,
  type InboundEmailLog,
  type InboundEmailReader,
  type InboundEmailRecord,
  type MessageView,
  type OrderRef,
  type SupportDirectory,
  type SupportLinks,
  type SupportQueries,
  type SupportSettings,
  type TicketRepository,
} from './ports';
import {
  AutoCloseTicketsHandler,
  CustomerReplyCommand,
  CustomerReplyHandler,
  CustomerTicketHandler,
  CustomerTicketQuery,
  CustomerTicketsHandler,
  CustomerTicketsQuery,
  GetTicketHandler,
  GetTicketQuery,
  ListTicketsHandler,
  ListTicketsQuery,
  OpenTicketCommand,
  OpenTicketHandler,
  ReceiveSupportEmailHandler,
  RegisterTicketCommand,
  RegisterTicketHandler,
  StaffTicketActionCommand,
  StaffTicketActionHandler,
  SupportMetricsHandler,
  SupportMetricsQuery,
} from './support-commands';
import { SupportMailer } from './support-mailer';

// Lunes 4 de enero de 2027, 10:00 en Lima.
let now = new Date('2027-01-04T15:00:00Z');
const clock = { now: () => now };
let seq = 0;
const ids = { next: () => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}` };
const staff = { staffId: '00000000-0000-7000-8000-0000000000aa', name: 'Carla' };
const CUSTOMER_ID = '00000000-0000-7000-8000-0000000000c1';
const ORDER_ID = '00000000-0000-7000-8000-0000000000d1';

class FakeTickets implements TicketRepository {
  readonly byId = new Map<string, SupportTicket>();
  readonly inbound: InboundEmailRecord[] = [];
  readonly emails: { messageId: string; status: EmailStatus }[] = [];
  number = 100;
  conflicts = 0;
  duplicateInbound = false;

  async nextNumber() {
    return ++this.number;
  }
  // Como la BD: cada lectura es una copia (un guardado fallido no deja cambios).
  async findById(id: string) {
    const ticket = this.byId.get(id);
    return ticket === undefined ? null : SupportTicket.restore(ticket.snapshot);
  }
  async findByNumber(number: number) {
    const ticket = [...this.byId.values()].find((t) => t.number === number);
    return ticket === undefined ? null : SupportTicket.restore(ticket.snapshot);
  }
  async create(ticket: SupportTicket, inbound?: InboundEmailRecord) {
    if (inbound !== undefined && this.duplicateInbound) throw new DuplicateInboundEmailError(inbound.id);
    if (inbound !== undefined) this.inbound.push(inbound);
    ticket.persisted(0);
    this.byId.set(ticket.id, ticket);
  }
  async save(ticket: SupportTicket, expectedVersion: number, inbound?: InboundEmailRecord) {
    if (this.conflicts > 0) {
      this.conflicts--;
      throw new ConcurrencyConflictError('SupportTicket', ticket.id);
    }
    if (inbound !== undefined) this.inbound.push(inbound);
    ticket.persisted(expectedVersion + 1);
    this.byId.set(ticket.id, ticket);
  }
  async recordEmail(messageId: string, status: EmailStatus) {
    this.emails.push({ messageId, status });
  }
  async solvedBefore(cutoff: Date) {
    return [...this.byId.values()]
      .filter((t) => t.status === 'solved' && t.snapshot.solvedAt! < cutoff)
      .map((t) => t.id);
  }
}

class FakeNotifier implements Notifier {
  readonly sent: NotificationRequest[] = [];
  async notify(request: NotificationRequest) {
    this.sent.push(request);
    return { status: 'sent' as const, logId: `log-${this.sent.length}` };
  }
}

const ana: CustomerContact = {
  id: CUSTOMER_ID,
  name: 'Ana Pérez',
  email: 'ana@correo.pe',
  emailVerified: true,
  active: true,
};

class FakeDirectory implements SupportDirectory {
  customers = new Map<string, CustomerContact>([[CUSTOMER_ID, ana]]);
  orders = new Map<string, OrderRef>([
    [ORDER_ID, { id: ORDER_ID, number: 10050, customerId: CUSTOMER_ID, email: 'ana@correo.pe' }],
  ]);
  async customer(id: string) {
    return this.customers.get(id) ?? null;
  }
  async verifiedCustomerByEmail(email: string) {
    return [...this.customers.values()].find((c) => c.email === email && c.emailVerified) ?? null;
  }
  async order(id: string) {
    return this.orders.get(id) ?? null;
  }
}

const calendar: HolidayCalendar = { between: async () => new Set<string>() };
/** Enlaces «firmados» de prueba (la firma HMAC real se prueba en infrastructure). */
class FakeLinks implements SupportLinks {
  constructor(readonly enabled = true) {}
  accessToken(n: number) {
    return this.enabled ? `${n}.${'a'.repeat(32)}` : null;
  }
  verifyAccess(token: string) {
    const match = /^(\d+)\.a{32}$/.exec(token);
    return this.enabled && match !== null ? Number(match[1]) : null;
  }
  replyToken(n: number) {
    return this.enabled ? `t${n}-${'b'.repeat(20)}` : null;
  }
  verifyReply(token: string) {
    const match = /^t(\d+)-b{20}$/i.exec(token);
    return this.enabled && match !== null ? Number(match[1]) : null;
  }
}
const links = new FakeLinks();
const settings: SupportSettings = {
  storefrontUrl: 'https://tienda.pe/',
  inboundAddress: 'soporte@inbound.tienda.pe',
  ownAddresses: ['Tienda <no-reply@tienda.pe>'],
};

function setup() {
  const tickets = new FakeTickets();
  const notifier = new FakeNotifier();
  const directory = new FakeDirectory();
  const policies = { policyAt: async () => DEFAULT_SLA_POLICY };
  const mailer = new SupportMailer(notifier, tickets, links, settings, calendar);
  const open = new OpenTicketHandler(tickets, directory, policies, links, mailer, ids, clock);
  const register = new RegisterTicketHandler(tickets, directory, policies, mailer, ids, clock);
  const reply = new CustomerReplyHandler(tickets, links, mailer, ids, clock);
  const act = new StaffTicketActionHandler(tickets, mailer, ids, clock);
  return { tickets, notifier, directory, policies, mailer, open, register, reply, act };
}

const guestInput = {
  customerId: null,
  name: 'Luis Rojas',
  email: 'luis@correo.pe',
  subject: '¿Hacen envíos a Piura?',
  category: 'shipping',
  body: 'Quisiera saber si llegan a Piura.',
  orderId: null,
};

describe('Abrir un ticket', () => {
  it('abre el de un invitado, manda el acuse con Reply-To y devuelve su enlace', async () => {
    const { open, tickets, notifier } = setup();
    const result = await open.execute(new OpenTicketCommand(guestInput));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.code).toBe('TCK-000101');
    expect(links.verifyAccess(result.value.accessToken!)).toBe(101);
    expect(notifier.sent).toHaveLength(1);
    const mail = notifier.sent[0]!;
    expect(mail).toMatchObject({
      template: 'support_ticket_received',
      to: 'luis@correo.pe',
      idempotencyKey: `support_ticket_received:${result.value.id}`,
    });
    expect(mail.variables.ticketUrl).toBe(`https://tienda.pe/ayuda/consultas/${result.value.accessToken}`);
    expect(mail.variables.replyTo).toBe(`soporte+t101-${'b'.repeat(20)}@inbound.tienda.pe`);
    expect(tickets.emails).toEqual([{ messageId: expect.any(String), status: 'sent' }]);
  });

  it('con cuenta usa sus datos, valida el pedido y no da enlace de invitado', async () => {
    const { open, directory, notifier } = setup();
    const result = await open.execute(
      new OpenTicketCommand({
        ...guestInput,
        customerId: CUSTOMER_ID,
        name: null,
        email: null,
        orderId: ORDER_ID,
      }),
    );
    expect(result.ok && result.value.accessToken).toBeNull();
    expect(notifier.sent[0]!.variables.ticketUrl).toMatch(/\/cuenta\/consultas\//);

    const otherOrder = await open.execute(new OpenTicketCommand({ ...guestInput, orderId: ORDER_ID }));
    expect(!otherOrder.ok && otherOrder.error.code).toBe('support.order_not_found');
    const missing = await open.execute(
      new OpenTicketCommand({ ...guestInput, orderId: '00000000-0000-7000-8000-0000000000ff' }),
    );
    expect(!missing.ok && missing.error.code).toBe('support.order_not_found');

    directory.customers.set(CUSTOMER_ID, { ...ana, active: false });
    const inactive = await open.execute(new OpenTicketCommand({ ...guestInput, customerId: CUSTOMER_ID }));
    expect(!inactive.ok && inactive.error.code).toBe('support.customer_not_found');
    const invalid = await open.execute(new OpenTicketCommand({ ...guestInput, subject: 'x' }));
    expect(!invalid.ok && invalid.error.code).toBe('support.invalid_subject');
  });

  it('el personal registra uno de WhatsApp con prioridad', async () => {
    const { register, tickets } = setup();
    const result = await register.execute(
      new RegisterTicketCommand(
        { ...guestInput, channel: 'whatsapp', priority: 'high', customerId: null },
        staff,
      ),
    );
    expect(result.ok).toBe(true);
    const ticket = [...tickets.byId.values()][0]!;
    expect(ticket.snapshot).toMatchObject({
      channel: 'whatsapp',
      priority: 'high',
      createdByStaffId: staff.staffId,
    });
    const unknown = await register.execute(
      new RegisterTicketCommand(
        { ...guestInput, channel: 'phone', priority: null, customerId: 'nope' },
        staff,
      ),
    );
    expect(!unknown.ok && unknown.error.code).toBe('support.customer_not_found');
    const invalid = await register.execute(
      new RegisterTicketCommand({ ...guestInput, channel: 'phone', priority: 'max' }, staff),
    );
    expect(!invalid.ok && invalid.error.code).toBe('support.invalid_priority');
  });
});

describe('Conversación', () => {
  it('el personal responde (correo), anota, cambia datos y resuelve; el cliente reabre', async () => {
    const { open, act, reply, tickets, notifier } = setup();
    const opened = await open.execute(
      new OpenTicketCommand({ ...guestInput, customerId: CUSTOMER_ID, name: null, email: null }),
    );
    if (!opened.ok) throw new Error('no abrió');
    const id = opened.value.id;

    const stale = await act.execute(new StaffTicketActionCommand(id, 5, { type: 'note', body: 'x' }, staff));
    expect(!stale.ok && stale.error.code).toBe('support.version_mismatch');
    const missing = await act.execute(new StaffTicketActionCommand('nope', 0, { type: 'solve' }, staff));
    expect(!missing.ok && missing.error.code).toBe('support.ticket_not_found');

    now = new Date('2027-01-04T15:30:00Z');
    const replied = await act.execute(
      new StaffTicketActionCommand(
        id,
        0,
        { type: 'reply', body: ' Sí, llegamos. ', status: 'solved' },
        staff,
      ),
    );
    expect(replied).toEqual({ ok: true, value: { version: 1 } });
    const mail = notifier.sent[1]!;
    expect(mail).toMatchObject({
      template: 'support_reply',
      variables: { message: 'Sí, llegamos.', solved: true },
    });

    expect(
      await act.execute(new StaffTicketActionCommand(id, 1, { type: 'note', body: 'Interna' }, staff)),
    ).toEqual({
      ok: true,
      value: { version: 2 },
    });
    // Sin cambios: no guarda.
    expect(
      await act.execute(new StaffTicketActionCommand(id, 2, { type: 'update', category: 'shipping' }, staff)),
    ).toEqual({ ok: true, value: { version: 2 } });
    expect(
      await act.execute(
        new StaffTicketActionCommand(
          id,
          2,
          { type: 'update', priority: 'high', category: 'other', assignee: 'me' },
          staff,
        ),
      ),
    ).toEqual({ ok: true, value: { version: 3 } });
    const badUpdate = await act.execute(
      new StaffTicketActionCommand(id, 3, { type: 'update', priority: 'max' }, staff),
    );
    expect(!badUpdate.ok && badUpdate.error.code).toBe('support.invalid_priority');
    const badCategory = await act.execute(
      new StaffTicketActionCommand(id, 3, { type: 'update', category: 'x' }, staff),
    );
    expect(!badCategory.ok && badCategory.error.code).toBe('support.invalid_category');
    const badReply = await act.execute(
      new StaffTicketActionCommand(id, 3, { type: 'reply', body: ' ', status: 'open' }, staff),
    );
    expect(!badReply.ok && badReply.error.code).toBe('support.invalid_body');
    const badNote = await act.execute(new StaffTicketActionCommand(id, 3, { type: 'note', body: '' }, staff));
    expect(!badNote.ok && badNote.error.code).toBe('support.invalid_body');
    const solvedAgain = await act.execute(new StaffTicketActionCommand(id, 3, { type: 'solve' }, staff));
    expect(!solvedAgain.ok && solvedAgain.error.code).toBe('support.already_solved');

    // El cliente responde desde su cuenta: reabre (con un conflicto que se reintenta).
    tickets.conflicts = 1;
    const answered = await reply.execute(
      new CustomerReplyCommand(
        { kind: 'customer', customerId: CUSTOMER_ID, ticketId: id },
        '¿Y cuánto cuesta?',
      ),
    );
    expect(answered.ok).toBe(true);
    expect(tickets.byId.get(id)!.status).toBe('open');
    const notMine = await reply.execute(
      new CustomerReplyCommand({ kind: 'customer', customerId: 'otro', ticketId: id }, 'Hola'),
    );
    expect(!notMine.ok && notMine.error.code).toBe('support.ticket_not_found');
    const empty = await reply.execute(
      new CustomerReplyCommand({ kind: 'customer', customerId: CUSTOMER_ID, ticketId: id }, ' '),
    );
    expect(!empty.ok && empty.error.code).toBe('support.invalid_body');

    expect(await act.execute(new StaffTicketActionCommand(id, 4, { type: 'reopen' }, staff))).toMatchObject({
      ok: false,
    });
    expect(
      await act.execute(
        new StaffTicketActionCommand(
          id,
          4,
          { type: 'customer_message', body: 'Llamó', channel: 'phone' },
          staff,
        ),
      ),
    ).toEqual({ ok: true, value: { version: 5 } });
    expect(await act.execute(new StaffTicketActionCommand(id, 5, { type: 'solve' }, staff))).toEqual({
      ok: true,
      value: { version: 6 },
    });
    expect(await act.execute(new StaffTicketActionCommand(id, 6, { type: 'reopen' }, staff))).toEqual({
      ok: true,
      value: { version: 7 },
    });
    const badMessage = await act.execute(
      new StaffTicketActionCommand(id, 7, { type: 'customer_message', body: '', channel: 'phone' }, staff),
    );
    expect(!badMessage.ok && badMessage.error.code).toBe('support.invalid_body');

    // Un conflicto al guardar una acción del personal se informa como versión vieja.
    tickets.conflicts = 1;
    const conflict = await act.execute(
      new StaffTicketActionCommand(id, 7, { type: 'note', body: 'x' }, staff),
    );
    expect(!conflict.ok && conflict.error.code).toBe('support.version_mismatch');
  });

  it('el invitado escribe con su enlace y un enlace falso no encuentra nada', async () => {
    const { open, reply, tickets } = setup();
    const opened = await open.execute(new OpenTicketCommand(guestInput));
    if (!opened.ok) throw new Error('no abrió');
    const token = opened.value.accessToken!;
    expect((await reply.execute(new CustomerReplyCommand({ kind: 'token', token }, 'Gracias'))).ok).toBe(
      true,
    );
    expect(tickets.byId.get(opened.value.id)!.version).toBe(1);
    const fake = await reply.execute(
      new CustomerReplyCommand({ kind: 'token', token: '101.' + '0'.repeat(32) }, 'x'),
    );
    expect(!fake.ok && fake.error.code).toBe('support.ticket_not_found');
    tickets.conflicts = 5;
    await expect(
      reply.execute(new CustomerReplyCommand({ kind: 'token', token }, 'Otra')),
    ).rejects.toBeInstanceOf(ConcurrencyConflictError);
  });

  it('cierra los resueltos hace 7 días', async () => {
    const { open, act, tickets } = setup();
    const opened = await open.execute(new OpenTicketCommand(guestInput));
    if (!opened.ok) throw new Error('no abrió');
    now = new Date('2027-01-05T15:00:00Z');
    await act.execute(new StaffTicketActionCommand(opened.value.id, 0, { type: 'solve' }, staff));
    const close = new AutoCloseTicketsHandler(tickets, ids, clock);
    now = new Date('2027-01-08T15:00:00Z');
    expect(await close.execute()).toEqual({ checked: 0, closed: 0 });
    now = new Date('2027-01-12T16:00:00Z');
    tickets.conflicts = 1;
    expect(await close.execute()).toEqual({ checked: 1, closed: 0 });
    expect(await close.execute()).toEqual({ checked: 1, closed: 1 });
    expect(tickets.byId.get(opened.value.id)!.status).toBe('closed');
  });
});

class FakeLog implements InboundEmailLog {
  readonly rows: InboundEmailRecord[] = [];
  constructor(private readonly tickets: FakeTickets) {}
  async exists(_provider: 'resend', id: string) {
    return [...this.rows, ...this.tickets.inbound].some((r) => r.providerEmailId === id);
  }
  async record(row: InboundEmailRecord) {
    this.rows.push(row);
  }
}

class FakeReader implements InboundEmailReader {
  enabled = true;
  readonly emails = new Map<string, InboundEmail>();
  async read(id: string) {
    return this.emails.get(id) ?? null;
  }
}

describe('Correo entrante', () => {
  const email = (id: string, overrides: Partial<InboundEmail> = {}): InboundEmail => ({
    providerEmailId: id,
    from: 'Luis Rojas <luis@correo.pe>',
    to: ['soporte@inbound.tienda.pe'],
    subject: 'Consulta de envío',
    text: 'Hola, ¿llegan a Piura?',
    html: null,
    authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    attachments: [],
    receivedAt: now,
    ...overrides,
  });

  function inbound(inboundAddress: string | null = settings.inboundAddress) {
    const base = setup();
    const log = new FakeLog(base.tickets);
    const reader = new FakeReader();
    const handler = new ReceiveSupportEmailHandler(
      base.tickets,
      log,
      reader,
      base.directory,
      base.policies,
      links,
      { ...settings, inboundAddress },
      base.mailer,
      ids,
      clock,
    );
    const receive = (id: string, mail?: InboundEmail) => {
      if (mail !== undefined) reader.emails.set(id, mail);
      return handler.execute(new ReceiveInboundEmailCommand('resend', id));
    };
    return { ...base, log, reader, receive };
  }

  it('abre un ticket nuevo y agrega las respuestas por el token o por el asunto', async () => {
    const { receive, tickets, notifier, act } = inbound();
    expect(await receive('em_1', email('em_1'))).toBe('created');
    const ticket = [...tickets.byId.values()][0]!;
    expect(ticket.snapshot).toMatchObject({
      channel: 'email',
      category: 'other',
      subject: 'Consulta de envío',
    });
    expect(tickets.inbound[0]).toMatchObject({ status: 'created', reason: null, ticketId: ticket.id });
    expect(notifier.sent[0]!.template).toBe('support_ticket_received');

    const replyTo = notifier.sent[0]!.variables.replyTo as string;
    expect(await receive('em_2', email('em_2', { to: [replyTo], subject: 'Re: Consulta' }))).toBe('attached');
    expect(tickets.inbound[1]).toMatchObject({ status: 'attached', reason: 'reply_token' });

    expect(
      await receive(
        'em_3',
        email('em_3', { subject: `Re: [${ticket.code}] Consulta`, from: 'luis@correo.pe' }),
      ),
    ).toBe('attached');
    expect(tickets.inbound[2]).toMatchObject({ reason: 'subject' });

    // Otro remitente con el token: entra, marcado.
    expect(await receive('em_4', email('em_4', { to: [replyTo], from: 'Hermana <hermana@correo.pe>' }))).toBe(
      'attached',
    );
    expect(tickets.inbound[3]).toMatchObject({ reason: 'reply_token_other_sender' });
    // Otro remitente con el número en el asunto: ticket nuevo.
    expect(await receive('em_5', email('em_5', { subject: `[${ticket.code}]`, from: 'x@otro.pe' }))).toBe(
      'created',
    );

    // Cerrado: abre uno nuevo enlazado al anterior.
    const current = tickets.byId.get(ticket.id)!;
    await act.execute(new StaffTicketActionCommand(ticket.id, current.version, { type: 'solve' }, staff));
    now = new Date(now.getTime() + 8 * 86_400_000);
    const closed = tickets.byId.get(ticket.id)!;
    closed.autoClose(ids.next(), now);
    await tickets.save(closed, closed.version);
    expect(await receive('em_6', email('em_6', { to: [replyTo] }))).toBe('created');
    const last = tickets.inbound[tickets.inbound.length - 1]!;
    expect(last).toMatchObject({ status: 'created', reason: 'previous_ticket_closed' });
    expect(tickets.byId.get(last.ticketId!)!.snapshot.previousTicketId).toBe(ticket.id);

    expect(await receive('em_6')).toBe('duplicate');
  });

  it('vincula al cliente verificado y descarta lo propio, lo falso y lo inválido', async () => {
    const { receive, tickets, log } = inbound();
    expect(await receive('em_1', email('em_1', { from: 'ana@correo.pe' }))).toBe('created');
    expect([...tickets.byId.values()][0]!.snapshot.requester).toEqual({
      customerId: CUSTOMER_ID,
      name: 'Ana Pérez',
      email: 'ana@correo.pe',
    });
    expect(await receive('em_2', email('em_2', { from: 'no es correo' }))).toBe('rejected');
    expect(await receive('em_3', email('em_3', { from: 'Tienda <no-reply@tienda.pe>' }))).toBe('ignored');
    expect(await receive('em_4', email('em_4', { from: 'rebote@inbound.tienda.pe' }))).toBe('ignored');
    expect(
      await receive('em_5', email('em_5', { authentication: { spf: 'fail', dkim: 'fail', dmarc: null } })),
    ).toBe('rejected');
    expect(log.rows.map((r) => r.reason)).toEqual([
      'invalid_sender',
      'own_address',
      'own_address',
      'authentication_failed',
    ]);
    expect(await receive('em_404')).toBe('not_found');
  });

  it('sin buzón o sin lector no hace nada; un correo ya registrado es duplicado', async () => {
    expect(await inbound(null).receive('em_1', email('em_1'))).toBe('disabled');
    const disabled = inbound();
    disabled.reader.enabled = false;
    expect(await disabled.receive('em_1', email('em_1'))).toBe('disabled');
    const dup = inbound();
    dup.tickets.duplicateInbound = true;
    expect(await dup.receive('em_1', email('em_1'))).toBe('duplicate');
  });

  it('reintenta los conflictos al agregar y se rinde a los 3', async () => {
    const { receive, tickets, notifier } = inbound();
    await receive('em_1', email('em_1'));
    const replyTo = notifier.sent[0]!.variables.replyTo as string;
    tickets.conflicts = 1;
    expect(await receive('em_2', email('em_2', { to: [replyTo] }))).toBe('attached');
    tickets.conflicts = 5;
    await expect(receive('em_3', email('em_3', { to: [replyTo] }))).rejects.toBeInstanceOf(
      ConcurrencyConflictError,
    );
  });
});

describe('Consultas', () => {
  const message = (over: Partial<MessageView>): MessageView => ({
    id: 'm1',
    kind: 'message',
    authorKind: 'customer',
    authorName: 'Luis',
    staffId: null,
    channel: 'web',
    body: 'Hola',
    event: null,
    emailStatus: null,
    redacted: false,
    createdAt: now,
    ...over,
  });

  function queriesFake(): SupportQueries {
    return {
      tickets: async () => ({ items: [], total: 0 }),
      messages: async (_id, internal) => [
        message({}),
        message({ id: 'm2', authorKind: 'staff', authorName: 'Carla', staffId: staff.staffId }),
        ...(internal ? [message({ id: 'm3', kind: 'note', authorKind: 'staff' })] : []),
      ],
      order: async (id) => ({
        id,
        number: 10050,
        status: 'confirmed',
        paymentStatus: 'paid',
        fulfillmentStatus: 'unfulfilled',
        totalCents: 15990,
        placedAt: now,
      }),
      related: async () => [],
      customerTickets: async () => ({ items: [], total: 0 }),
      metricRows: async () => ({ created: [], firstResponded: [], solved: [] }),
    };
  }

  it('arma el detalle del personal y la vista del cliente', async () => {
    const { open, tickets, mailer } = setup();
    const opened = await open.execute(
      new OpenTicketCommand({
        ...guestInput,
        customerId: CUSTOMER_ID,
        name: null,
        email: null,
        orderId: ORDER_ID,
      }),
    );
    if (!opened.ok) throw new Error('no abrió');
    const queries = queriesFake();
    const detail = await new GetTicketHandler(tickets, queries, clock).execute(
      new GetTicketQuery(opened.value.id),
    );
    expect(detail.ok && detail.value.messages).toHaveLength(3);
    expect(detail.ok && detail.value.order?.number).toBe(10050);
    const none = await new GetTicketHandler(tickets, queries, clock).execute(new GetTicketQuery('nope'));
    expect(!none.ok && none.error.code).toBe('support.ticket_not_found');

    const view = await new CustomerTicketHandler(tickets, links, queries).execute(
      new CustomerTicketQuery({ kind: 'customer', customerId: CUSTOMER_ID, ticketId: opened.value.id }),
    );
    expect(view.ok && view.value.messages.map((m) => [m.fromStore, m.authorName])).toEqual([
      [false, 'Ana Pérez'],
      [true, 'Carla'],
    ]);
    expect(view.ok && view.value.orderNumber).toBe(10050);
    const hidden = await new CustomerTicketHandler(tickets, links, queries).execute(
      new CustomerTicketQuery({ kind: 'token', token: 'malo' }),
    );
    expect(!hidden.ok && hidden.error.code).toBe('support.ticket_not_found');

    expect(await new ListTicketsHandler(queries, clock).execute(new ListTicketsQuery({} as never))).toEqual({
      items: [],
      total: 0,
    });
    expect(
      await new CustomerTicketsHandler(queries).execute(new CustomerTicketsQuery(CUSTOMER_ID, 1, 20)),
    ).toEqual({
      items: [],
      total: 0,
    });
    const metrics = new SupportMetricsHandler(queries, mailer);
    const month = await metrics.execute(new SupportMetricsQuery('2027-01'));
    expect(month.ok && month.value).toMatchObject({ month: '2027-01', created: 0 });
    const bad = await metrics.execute(new SupportMetricsQuery('2027-13'));
    expect(!bad.ok && bad.error.code).toBe('support.invalid_month');
  });

  it('el enlace del correo cae en la ayuda sin secreto y no hay Reply-To sin buzón', () => {
    const mailer = new SupportMailer(
      new FakeNotifier(),
      new FakeTickets(),
      new FakeLinks(false),
      { ...settings, inboundAddress: null },
      calendar,
    );
    const ticket = {
      id: 't1',
      number: 1,
      snapshot: { requester: { customerId: null } },
    } as unknown as SupportTicket;
    expect(mailer.ticketUrl(ticket)).toBe('https://tienda.pe/ayuda');
    expect(mailer.replyTo(ticket)).toBeNull();
  });

  it('sin firma tampoco hay Reply-To aunque haya buzón, y pide los feriados alrededor de la fecha', async () => {
    const asked: string[] = [];
    const mailer = new SupportMailer(new FakeNotifier(), new FakeTickets(), new FakeLinks(false), settings, {
      between: async (from, to) => {
        asked.push(from, to);
        return new Set<string>(['2027-01-01']);
      },
    });
    const ticket = {
      id: 't1',
      number: 1,
      snapshot: { requester: { customerId: null } },
    } as unknown as SupportTicket;
    expect(mailer.replyTo(ticket)).toBeNull();
    expect(await mailer.holidays(new Date('2027-01-04T15:00:00Z'))).toEqual(new Set(['2027-01-01']));
    expect(asked[0]).toBe('2026-12-05');
  });
});
