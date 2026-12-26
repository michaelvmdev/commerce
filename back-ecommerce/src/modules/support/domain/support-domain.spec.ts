import {
  authenticationVerdict,
  htmlToText,
  inboundMessageBody,
  type InboundEmail,
  parseAddress,
  replyAddress,
  replyTokenIn,
  stripQuotedReply,
  ticketNumberInSubject,
  ticketSubjectOf,
} from './inbound-email';
import { limaMonthRange, median, supportMetrics } from './metrics';
import { DEFAULT_SLA_POLICY, slaDueDates, slaState } from './sla';
import {
  describeEvent,
  messageBody,
  parseTicketCode,
  SupportTicket,
  ticketCode,
  validRequester,
} from './ticket';

const NO_HOLIDAYS = new Set<string>();
// Lunes 4 de enero de 2027, 10:00 en Lima (15:00 UTC).
const MONDAY_10 = new Date('2027-01-04T15:00:00Z');
const minutes = (n: number) => n * 60_000;
const at = (base: Date, mins: number) => new Date(base.getTime() + minutes(mins));
const staff = { staffId: '00000000-0000-7000-8000-0000000000aa', name: 'Carla' };

let seq = 0;
const id = () => `00000000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

function open(overrides: Partial<Parameters<typeof SupportTicket.open>[0]> = {}) {
  const result = SupportTicket.open({
    id: id(),
    number: 123,
    messageId: id(),
    channel: 'web',
    subject: '  ¿Cuándo llega   mi pedido? ',
    category: 'order_status',
    body: 'Hola, hice un pedido el lunes.\r\n',
    requester: { customerId: null, name: ' Ana  Pérez ', email: ' ANA@Correo.pe ' },
    orderId: null,
    registeredBy: null,
    previousTicketId: null,
    inboundEmailId: null,
    slaPolicy: DEFAULT_SLA_POLICY,
    holidays: NO_HOLIDAYS,
    at: MONDAY_10,
    ...overrides,
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe('SLA', () => {
  it('calcula los plazos en horas hábiles desde la creación', () => {
    const due = slaDueDates(MONDAY_10, 'normal', DEFAULT_SLA_POLICY, 0, NO_HOLIDAYS);
    // 8 h hábiles desde el lunes 10:00 (jornada 09–18): el mismo lunes a las 18:00.
    expect(due.firstResponseDueAt.toISOString()).toBe('2027-01-04T23:00:00.000Z');
    // 27 h: lunes 8 h, martes 9, miércoles 9 → jueves 10:00.
    expect(due.resolutionDueAt.toISOString()).toBe('2027-01-07T15:00:00.000Z');
    const paused = slaDueDates(MONDAY_10, 'normal', DEFAULT_SLA_POLICY, 60, NO_HOLIDAYS);
    expect(paused.resolutionDueAt.toISOString()).toBe('2027-01-07T16:00:00.000Z');
    const holiday = slaDueDates(MONDAY_10, 'urgent', DEFAULT_SLA_POLICY, 0, new Set(['2027-01-04']));
    // Feriado: empieza el martes a las 09:00.
    expect(holiday.firstResponseDueAt.toISOString()).toBe('2027-01-05T16:00:00.000Z');
  });

  it('da el semáforo de cada plazo', () => {
    const due = at(MONDAY_10, 120);
    expect(slaState(due, null, MONDAY_10)).toBe('on_time');
    expect(slaState(due, null, at(MONDAY_10, 90))).toBe('due_soon');
    expect(slaState(due, null, at(MONDAY_10, 121))).toBe('overdue');
    expect(slaState(due, at(MONDAY_10, 30), at(MONDAY_10, 500))).toBe('met');
    expect(slaState(due, at(MONDAY_10, 130), MONDAY_10)).toBe('missed');
    expect(slaState(due, null, at(MONDAY_10, 500), true)).toBe('paused');
  });
});

describe('SupportTicket', () => {
  it('abre un ticket con el primer mensaje y los plazos', () => {
    const ticket = open();
    const p = ticket.snapshot;
    expect(ticket.code).toBe('TCK-000123');
    expect(p.subject).toBe('¿Cuándo llega mi pedido?');
    expect(p.requester).toEqual({ customerId: null, name: 'Ana Pérez', email: 'ana@correo.pe' });
    expect(p.status).toBe('open');
    expect(p.priority).toBe('normal');
    expect(ticket.newMessages).toHaveLength(1);
    expect(ticket.newMessages[0]).toMatchObject({
      kind: 'message',
      authorKind: 'customer',
      authorName: 'Ana Pérez',
      body: 'Hola, hice un pedido el lunes.',
      channel: 'web',
    });
    expect(ticket.sla(MONDAY_10).firstResponse.state).toBe('on_time');
    ticket.persisted(0);
    expect(ticket.newMessages).toHaveLength(0);
  });

  it('valida asunto, tema, prioridad, mensaje, solicitante y canal', () => {
    const code = (overrides: Partial<Parameters<typeof SupportTicket.open>[0]>) => {
      const result = SupportTicket.open({
        id: id(),
        number: 1,
        messageId: id(),
        channel: 'web',
        subject: 'Asunto válido',
        category: 'other',
        body: 'Hola',
        requester: { customerId: null, name: 'Ana', email: 'ana@correo.pe' },
        orderId: null,
        registeredBy: null,
        previousTicketId: null,
        inboundEmailId: null,
        slaPolicy: DEFAULT_SLA_POLICY,
        holidays: NO_HOLIDAYS,
        at: MONDAY_10,
        ...overrides,
      });
      return result.ok ? null : result.error.code;
    };
    expect(code({})).toBeNull();
    expect(code({ subject: 'ab' })).toBe('support.invalid_subject');
    expect(code({ category: 'x' })).toBe('support.invalid_category');
    expect(code({ priority: 'max' })).toBe('support.invalid_priority');
    expect(code({ body: '   ' })).toBe('support.invalid_body');
    expect(code({ body: 'x'.repeat(10_001) })).toBe('support.invalid_body');
    expect(code({ requester: { customerId: null, name: ' ', email: 'a@b.pe' } })).toBe(
      'support.invalid_name',
    );
    expect(code({ requester: { customerId: null, name: 'Ana', email: 'no-es-correo' } })).toBe(
      'support.invalid_email',
    );
    expect(code({ channel: 'phone' })).toBe('support.invalid_channel');
    expect(code({ channel: 'phone', registeredBy: staff })).toBeNull();
  });

  it('responde, espera al cliente y pausa la resolución hasta que contesta', () => {
    const ticket = open();
    const resolutionDue = ticket.snapshot.resolutionDueAt;
    const replied = ticket.reply({
      id: id(),
      body: 'Sale hoy.',
      by: staff,
      status: 'pending',
      eventId: id(),
      holidays: NO_HOLIDAYS,
      at: at(MONDAY_10, 30),
    });
    expect(replied.ok).toBe(true);
    let p = ticket.snapshot;
    expect(p.status).toBe('pending');
    expect(p.firstRespondedAt).toEqual(at(MONDAY_10, 30));
    expect(p.pendingSince).toEqual(at(MONDAY_10, 30));
    expect(ticket.sla(at(MONDAY_10, 60)).resolution.state).toBe('paused');
    expect(ticket.sla(at(MONDAY_10, 60)).firstResponse.state).toBe('met');
    expect(ticket.newMessages.map((m) => m.kind)).toEqual(['message', 'message', 'event']);
    expect(ticket.newMessages[2]!.event).toEqual({ type: 'status', from: 'open', to: 'pending' });

    // El cliente responde 2 h hábiles después: vuelve a abierto y la resolución se corre 120 min.
    const answered = ticket.addCustomerMessage({
      id: id(),
      body: 'Gracias, ¿y el número de guía?',
      channel: 'email',
      eventId: id(),
      holidays: NO_HOLIDAYS,
      at: at(MONDAY_10, 150),
    });
    expect(answered.ok).toBe(true);
    p = ticket.snapshot;
    expect(p.status).toBe('open');
    expect(p.pendingSince).toBeNull();
    expect(p.pausedMinutes).toBe(120);
    expect(p.resolutionDueAt).toEqual(at(resolutionDue, 120));
    const last = ticket.newMessages[ticket.newMessages.length - 1]!;
    expect(last).toMatchObject({ authorKind: 'system', channel: 'system', staffId: null });
  });

  it('resuelve, reabre y cierra a los 7 días sin respuesta', () => {
    const ticket = open();
    expect(ticket.solve(staff, id(), NO_HOLIDAYS, at(MONDAY_10, 10)).ok).toBe(true);
    expect(ticket.snapshot.solvedAt).toEqual(at(MONDAY_10, 10));
    const again = ticket.solve(staff, id(), NO_HOLIDAYS, at(MONDAY_10, 11));
    expect(!again.ok && again.error.code).toBe('support.already_solved');
    expect(ticket.sla(at(MONDAY_10, 20)).resolution.state).toBe('met');
    expect(ticket.reopen(staff, id(), NO_HOLIDAYS, at(MONDAY_10, 20)).ok).toBe(true);
    expect(ticket.snapshot.solvedAt).toBeNull();
    const reopened = ticket.reopen(staff, id(), NO_HOLIDAYS, at(MONDAY_10, 21));
    expect(!reopened.ok && reopened.error.code).toBe('support.already_open');

    expect(ticket.autoClose(id(), at(MONDAY_10, 30))).toBe(false);
    ticket.solve(staff, id(), NO_HOLIDAYS, at(MONDAY_10, 30));
    expect(ticket.autoClose(id(), at(MONDAY_10, 30 + 6 * 24 * 60))).toBe(false);
    expect(ticket.autoClose(id(), at(MONDAY_10, 30 + 7 * 24 * 60))).toBe(true);
    const p = ticket.snapshot;
    expect(p.status).toBe('closed');
    expect(p.pendingSince).toBeNull();
    expect(p.closedAt).not.toBeNull();

    // Cerrado: solo notas internas.
    const closedCode = (result: { ok: boolean; error?: { code: string } }) =>
      result.ok ? null : result.error!.code;
    expect(
      closedCode(
        ticket.addCustomerMessage({
          id: id(),
          body: 'Hola',
          channel: 'web',
          eventId: id(),
          holidays: NO_HOLIDAYS,
          at: MONDAY_10,
        }),
      ),
    ).toBe('support.ticket_closed');
    expect(
      closedCode(
        ticket.reply({
          id: id(),
          body: 'x',
          by: staff,
          status: 'open',
          eventId: id(),
          holidays: NO_HOLIDAYS,
          at: MONDAY_10,
        }),
      ),
    ).toBe('support.ticket_closed');
    expect(closedCode(ticket.assign(staff, staff, id(), MONDAY_10))).toBe('support.ticket_closed');
    expect(closedCode(ticket.changePriority('high', staff, id(), NO_HOLIDAYS, MONDAY_10))).toBe(
      'support.ticket_closed',
    );
    expect(closedCode(ticket.changeCategory('other', staff, id(), MONDAY_10))).toBe('support.ticket_closed');
    expect(closedCode(ticket.solve(staff, id(), NO_HOLIDAYS, MONDAY_10))).toBe('support.ticket_closed');
    expect(closedCode(ticket.reopen(staff, id(), NO_HOLIDAYS, MONDAY_10))).toBe('support.ticket_closed');
    expect(ticket.addNote({ id: id(), body: 'Llamó de nuevo', by: staff, at: MONDAY_10 }).ok).toBe(true);
  });

  it('asigna, cambia prioridad (recalcula plazos) y tema, y anota cada cambio', () => {
    const ticket = open();
    expect(ticket.assign(staff, staff, id(), MONDAY_10)).toEqual({ ok: true, value: true });
    expect(ticket.assign(staff, staff, id(), MONDAY_10)).toEqual({ ok: true, value: false });
    expect(ticket.snapshot.assigneeName).toBe('Carla');
    expect(ticket.assign(null, staff, id(), MONDAY_10)).toEqual({ ok: true, value: true });
    expect(ticket.changePriority('urgent', staff, id(), NO_HOLIDAYS, MONDAY_10)).toEqual({
      ok: true,
      value: true,
    });
    expect(ticket.snapshot.firstResponseDueAt).toEqual(at(MONDAY_10, 120));
    expect(ticket.changePriority('urgent', staff, id(), NO_HOLIDAYS, MONDAY_10)).toEqual({
      ok: true,
      value: false,
    });
    const bad = ticket.changePriority('max', staff, id(), NO_HOLIDAYS, MONDAY_10);
    expect(!bad.ok && bad.error.code).toBe('support.invalid_priority');
    expect(ticket.changeCategory('shipping', staff, id(), MONDAY_10)).toEqual({ ok: true, value: true });
    expect(ticket.changeCategory('shipping', staff, id(), MONDAY_10)).toEqual({ ok: true, value: false });
    const badCategory = ticket.changeCategory('x', staff, id(), MONDAY_10);
    expect(!badCategory.ok && badCategory.error.code).toBe('support.invalid_category');
    const events = ticket.newMessages.filter((m) => m.kind === 'event').map((m) => m.body);
    expect(events).toEqual([
      'Responsable: Carla',
      'Sin responsable (antes: Carla)',
      'Prioridad: normal → urgent',
      'Tema: order_status → shipping',
    ]);
  });

  it('registra mensajes de WhatsApp o teléfono solo con quien los registra', () => {
    const ticket = open();
    const without = ticket.addCustomerMessage({
      id: id(),
      body: 'Por WhatsApp',
      channel: 'whatsapp',
      eventId: id(),
      holidays: NO_HOLIDAYS,
      at: MONDAY_10,
    });
    expect(!without.ok && without.error.code).toBe('support.invalid_channel');
    const withStaff = ticket.addCustomerMessage({
      id: id(),
      body: 'Por WhatsApp',
      channel: 'whatsapp',
      registeredBy: staff,
      eventId: id(),
      holidays: NO_HOLIDAYS,
      at: MONDAY_10,
    });
    expect(withStaff.ok).toBe(true);
    expect(ticket.newMessages[1]).toMatchObject({ authorKind: 'customer', staffId: staff.staffId });
    const empty = ticket.addNote({ id: id(), body: ' ', by: staff, at: MONDAY_10 });
    expect(!empty.ok && empty.error.code).toBe('support.invalid_body');
    const emptyReply = ticket.reply({
      id: id(),
      body: '',
      by: staff,
      status: 'open',
      eventId: id(),
      holidays: NO_HOLIDAYS,
      at: MONDAY_10,
    });
    expect(!emptyReply.ok && emptyReply.error.code).toBe('support.invalid_body');
  });

  it('formatea y lee el número del ticket', () => {
    expect(ticketCode(7)).toBe('TCK-000007');
    expect(parseTicketCode('TCK-000007')).toBe(7);
    expect(parseTicketCode('tck7')).toBe(7);
    expect(parseTicketCode('15')).toBe(15);
    expect(parseTicketCode('0')).toBeNull();
    expect(parseTicketCode('abc')).toBeNull();
    expect(messageBody('  hola \r\n')).toBe('hola');
    expect(validRequester({ customerId: null, name: 'x'.repeat(201), email: 'a@b.pe' }).ok).toBe(false);
    expect(describeEvent({ type: 'status', from: 'open', to: 'solved' })).toBe('Estado: abierto → resuelto');
    expect(describeEvent({ type: 'assignee', from: null, to: null })).toBe('Sin responsable (antes: —)');
  });
});

describe('Correo entrante', () => {
  const email = (overrides: Partial<InboundEmail> = {}): InboundEmail => ({
    providerEmailId: 'em_1',
    from: 'Ana <ana@correo.pe>',
    to: ['soporte+t123-abc@inbound.tienda.pe'],
    subject: 'Re: [TCK-000123] ¿Cuándo llega?',
    text: 'Gracias.\n\nEl lun, 4 ene 2027 a las 10:00, Tienda escribió:\n> Sale hoy.',
    html: null,
    authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    attachments: [],
    receivedAt: MONDAY_10,
    ...overrides,
  });

  it('lee remitentes y arma la dirección de respuesta', () => {
    expect(parseAddress('"Ana Pérez" <ANA@Correo.pe>')).toEqual({
      name: 'Ana Pérez',
      email: 'ana@correo.pe',
    });
    expect(parseAddress('ana@correo.pe')).toEqual({ name: null, email: 'ana@correo.pe' });
    expect(parseAddress('no es correo')).toBeNull();
    expect(replyAddress('Soporte <soporte@inbound.tienda.pe>', 't1-ab')).toBe(
      'soporte+t1-ab@inbound.tienda.pe',
    );
    expect(replyAddress('x', 't1')).toBeNull();
    expect(
      replyTokenIn(['otro@x.pe', 'Soporte <SOPORTE+T9-FF@inbound.tienda.pe>'], 'soporte@inbound.tienda.pe'),
    ).toBe('t9-ff');
    expect(
      replyTokenIn(['soporte+t9@otro.pe', 'ventas+t9@inbound.tienda.pe'], 'soporte@inbound.tienda.pe'),
    ).toBeNull();
    expect(replyTokenIn(['soporte@inbound.tienda.pe'], 'soporte@inbound.tienda.pe')).toBeNull();
    expect(replyTokenIn(['soporte+x@inbound.tienda.pe'], 'no es correo')).toBeNull();
  });

  it('encuentra el número en el asunto y limpia el asunto de un ticket nuevo', () => {
    expect(ticketNumberInSubject('Re: [TCK-000123] Hola')).toBe(123);
    expect(ticketNumberInSubject('Sin número')).toBeNull();
    expect(ticketNumberInSubject(null)).toBeNull();
    expect(ticketSubjectOf('RE: Fwd:  Mi   pedido [TCK-1]')).toBe('Mi pedido');
    expect(ticketSubjectOf('Re:')).toBe('Consulta por correo');
    expect(ticketSubjectOf('x'.repeat(200))).toHaveLength(150);
  });

  it('rechaza lo que falla la autenticación', () => {
    expect(authenticationVerdict(null)).toBe('unknown');
    expect(authenticationVerdict({ spf: 'pass', dkim: 'pass', dmarc: 'pass' })).toBe('pass');
    expect(authenticationVerdict({ spf: 'fail', dkim: 'pass', dmarc: null })).toBe('pass');
    expect(authenticationVerdict({ spf: 'softfail', dkim: 'fail', dmarc: null })).toBe('fail');
    expect(authenticationVerdict({ spf: 'pass', dkim: 'pass', dmarc: 'fail' })).toBe('fail');
  });

  it('guarda el texto sin la parte citada y anota los adjuntos', () => {
    expect(stripQuotedReply('Hola\n\nOn Mon, Jan 4 wrote:\n> antes')).toBe('Hola');
    expect(stripQuotedReply('Uno\n> citado\nDos\n\n> fin\n')).toBe('Uno\nDos');
    expect(stripQuotedReply('Texto\n-----Original Message-----\nDe: x')).toBe('Texto');
    expect(inboundMessageBody(email())).toBe('Gracias.');
    expect(
      inboundMessageBody(
        email({
          text: null,
          html: '<p>Hola&nbsp;&amp; gracias&#33;</p><blockquote>citado</blockquote><br>Ana&zz;',
          attachments: [
            { filename: 'foto.jpg', size: 2048 },
            { filename: 'otro.pdf', size: null },
          ],
        }),
      ),
    ).toBe('Hola & gracias!\n\nAna&zz;\n\n[Adjuntos no guardados: foto.jpg (2 KB), otro.pdf]');
    expect(inboundMessageBody(email({ text: '   ', html: null }))).toBe('(correo sin texto)');
    expect(inboundMessageBody(email({ text: 'x'.repeat(12_000) }))).toHaveLength(10_000);
    expect(htmlToText('<style>p{}</style><div>A</div><div>B</div>')).toBe('A\nB');
  });
});

describe('Métricas', () => {
  const row = (createdAt: Date, firstRespondedAt: Date | null, solvedAt: Date | null) => ({
    createdAt,
    channel: 'web' as const,
    category: 'shipping' as const,
    schedule: DEFAULT_SLA_POLICY.schedule,
    firstResponseDueAt: at(createdAt, 120),
    firstRespondedAt,
    resolutionDueAt: at(createdAt, 480),
    solvedAt,
  });

  it('calcula creados, % en plazo y la mediana en minutos hábiles', () => {
    const a = row(MONDAY_10, at(MONDAY_10, 60), at(MONDAY_10, 300));
    const b = row(MONDAY_10, at(MONDAY_10, 180), at(MONDAY_10, 600));
    const metrics = supportMetrics({ created: [a, b], firstResponded: [a, b], solved: [a] }, NO_HOLIDAYS);
    expect(metrics).toEqual({
      created: 2,
      solved: 1,
      firstResponded: 2,
      firstResponseOnTimePercent: 50,
      resolutionOnTimePercent: 100,
      medianFirstResponseMinutes: 120,
      byCategory: { shipping: 2 },
      byChannel: { web: 2 },
    });
    const empty = supportMetrics({ created: [], firstResponded: [], solved: [] }, NO_HOLIDAYS);
    expect(empty.firstResponseOnTimePercent).toBeNull();
    expect(empty.medianFirstResponseMinutes).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
  });

  it('da el rango del mes de Lima', () => {
    expect(limaMonthRange('2027-12')).toEqual({
      from: new Date('2027-12-01T05:00:00Z'),
      to: new Date('2028-01-01T05:00:00Z'),
    });
    expect(limaMonthRange('2027-13')).toBeNull();
  });
});
