import { Logger } from '@nestjs/common';
import { ConcurrencyConflictError, FixedClock, uuidv7 } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import {
  type NotificationOutcome,
  type NotificationRequest,
  NotificationSentLater,
  type Notifier,
} from '../../../shared/application/notifications';
import { type HolidayCalendar } from '../../../shared/application/geography';
import { type OutboxMessage } from '../../../shared/application/outbox';
import { Complaint, type ComplaintSheet } from '../domain/complaint';
import {
  CloseComplaintHandler,
  ComplaintNotificationSentLaterHandler,
  CloseComplaintCommand,
  complaintFiledMessage,
  FileComplaintCommand,
  FileComplaintHandler,
  GetComplaintHandler,
  GetComplaintQuery,
  ListComplaintsHandler,
  ListComplaintsQuery,
  LookupComplaintHandler,
  LookupComplaintQuery,
  ResendComplaintEmailCommand,
  ResendComplaintEmailHandler,
  RespondToComplaintCommand,
  RespondToComplaintHandler,
  StartComplaintReviewCommand,
  StartComplaintReviewHandler,
} from './complaint-commands';
import { builtinTemplate } from '../../notifications/domain/default-templates';
import { renderContent, validateContent } from '../../notifications/domain/template';
import { acknowledgmentVariables, responseVariables } from './complaint-notifications';
import {
  type ComplaintListFilter,
  type ComplaintQueries,
  type ComplaintRepository,
  type ComplaintSummaryRow,
  type ProviderIdentity,
} from './ports';

class InMemoryComplaints implements ComplaintRepository {
  readonly rows = new Map<string, Complaint>();
  readonly counters = new Map<number, number>();
  readonly outbox: OutboxMessage[] = [];
  failNextSave = false;

  file(
    year: number,
    build: (sequence: number) => Complaint,
    event: (complaint: Complaint) => OutboxMessage,
  ): Promise<Complaint> {
    const sequence = (this.counters.get(year) ?? 0) + 1;
    const complaint = build(sequence);
    const message = event(complaint);
    this.counters.set(year, sequence);
    this.rows.set(complaint.id, Complaint.restore(complaint.snapshot));
    this.outbox.push(message);
    return Promise.resolve(complaint);
  }

  findById(id: string): Promise<Complaint | null> {
    const found = this.rows.get(id);
    return Promise.resolve(found === undefined ? null : Complaint.restore(found.snapshot));
  }

  findByCode(code: string): Promise<Complaint | null> {
    const found = [...this.rows.values()].find((c) => c.code === code);
    return Promise.resolve(found === undefined ? null : Complaint.restore(found.snapshot));
  }

  save(
    complaint: Complaint,
    expectedVersion: number,
    event?: (saved: Complaint) => OutboxMessage,
  ): Promise<void> {
    const stored = this.rows.get(complaint.id);
    if (this.failNextSave || stored?.version !== expectedVersion) {
      this.failNextSave = false;
      return Promise.reject(new ConcurrencyConflictError('Complaint', complaint.id));
    }
    complaint.persistedAs(expectedVersion + 1);
    if (event !== undefined) this.outbox.push(event(complaint));
    this.rows.set(complaint.id, Complaint.restore(complaint.snapshot));
    return Promise.resolve();
  }
}

class FakeQueries implements ComplaintQueries {
  provider: ProviderIdentity | null = {
    legalName: 'Tienda Demo S.A.C.',
    ruc: '20131312955',
    fiscalAddress: 'Av. Larco 100, Miraflores',
  };
  orders = new Map<string, string>([['10023', '01890a5d-ac96-774b-bcce-b302099a8057']]);
  lastFilter: ComplaintListFilter | null = null;
  rows: ComplaintSummaryRow[] = [];
  providerFails = false;

  list(filter: ComplaintListFilter): Promise<{ items: ComplaintSummaryRow[]; total: number }> {
    this.lastFilter = filter;
    return Promise.resolve({ items: this.rows, total: this.rows.length });
  }

  orderIdByNumber(orderNumber: string): Promise<string | null> {
    return Promise.resolve(this.orders.get(orderNumber) ?? null);
  }

  providerIdentity(): Promise<ProviderIdentity | null> {
    return this.providerFails ? Promise.reject(new Error('db caída')) : Promise.resolve(this.provider);
  }
}

/** Renderiza con la plantilla de fábrica, como el módulo `notifications` sin versión activa. */
function renderBuiltin(code: string, variables: Readonly<Record<string, unknown>>) {
  const template = builtinTemplate(code)!;
  const parsed = validateContent(template.content, template.required);
  if (!parsed.ok) throw parsed.error;
  return renderContent(parsed.value, variables);
}

class FakeNotifier implements Notifier {
  readonly requests: NotificationRequest[] = [];
  readonly sent: { to: string; subject: string; text: string; html: string }[] = [];
  failing = false;

  notify(request: NotificationRequest): Promise<NotificationOutcome> {
    this.requests.push(request);
    if (this.failing) return Promise.resolve({ status: 'failed', logId: null });
    this.sent.push({ to: request.to, ...renderBuiltin(request.template, request.variables) });
    return Promise.resolve({ status: 'sent', logId: `log-${this.sent.length}` });
  }
}

const holidays: HolidayCalendar = {
  between: (from: IsoDate, to: IsoDate) =>
    Promise.resolve(new Set(['2026-12-25', '2027-01-01'].filter((d) => d >= from && d <= to))),
};

function sheet(overrides: Partial<ComplaintSheet> = {}): ComplaintSheet {
  return {
    kind: 'claim',
    consumer: {
      name: 'Ana Pérez',
      documentType: 'dni',
      documentNumber: '12345678',
      address: 'Av. Arequipa 123, Lima',
      phone: '987654321',
      email: 'Ana@Example.com',
      isMinor: false,
      guardianName: null,
    },
    good: {
      type: 'product',
      description: 'Polo básico <rojo>',
      amountClaimedCents: 124_990,
      orderNumber: '#10023',
    },
    detail: 'Llegó roto\ny sin etiqueta',
    consumerRequest: 'Cambio del producto',
    responseChannel: 'email',
    ...overrides,
  };
}

function setup() {
  const complaints = new InMemoryComplaints();
  const queries = new FakeQueries();
  const email = new FakeNotifier();
  const clock = new FixedClock(new Date('2026-12-15T15:00:00Z'));
  const ids = { next: () => uuidv7() };
  const file = new FileComplaintHandler(complaints, queries, email, clock, holidays, ids);
  const context = { ip: '203.0.113.5', userAgent: 'jest' };
  const fileOne = async (overrides: Partial<ComplaintSheet> = {}) => {
    const result = await file.execute(new FileComplaintCommand(sheet(overrides), context));
    if (!result.ok) throw result.error;
    return result.value;
  };
  return {
    complaints,
    queries,
    email,
    clock,
    fileOne,
    file,
    context,
    lookup: new LookupComplaintHandler(complaints),
    list: new ListComplaintsHandler(queries, clock),
    get: new GetComplaintHandler(complaints, clock),
    review: new StartComplaintReviewHandler(complaints, clock, ids),
    respond: new RespondToComplaintHandler(complaints, queries, email, clock, ids),
    close: new CloseComplaintHandler(complaints, clock, ids),
    resend: new ResendComplaintEmailHandler(complaints, queries, email, clock, ids),
  };
}

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

describe('Registrar una hoja', () => {
  it('asigna el correlativo, calcula el plazo, enlaza el pedido, deja el evento y envía la constancia', async () => {
    const t = setup();
    const filed = await t.fileOne();
    expect(filed).toMatchObject({
      code: '2026-000001',
      kind: 'claim',
      dueOn: '2027-01-07',
      acknowledgmentSent: true,
      filedAt: new Date('2026-12-15T15:00:00Z'),
    });
    const stored = t.complaints.rows.get(filed.id)!.snapshot;
    expect(stored).toMatchObject({
      orderId: '01890a5d-ac96-774b-bcce-b302099a8057',
      acknowledgmentSentAt: new Date('2026-12-15T15:00:00Z'),
      ip: '203.0.113.5',
      userAgent: 'jest',
      version: 1,
    });
    expect(stored.sheet.consumer.email).toBe('ana@example.com');

    expect(t.complaints.outbox).toHaveLength(1);
    expect(t.complaints.outbox[0]).toMatchObject({
      eventType: 'ComplaintFiled',
      eventVersion: 1,
      aggregateType: 'complaint',
      aggregateId: filed.id,
      payload: {
        code: '2026-000001',
        consumer: { email: 'ana@example.com', phone: '+51987654321' },
        good: { orderNumber: '10023', orderId: '01890a5d-ac96-774b-bcce-b302099a8057' },
        dueOn: '2027-01-07',
      },
    });

    const [mail] = t.email.sent;
    expect(mail).toMatchObject({
      to: 'ana@example.com',
      subject: 'Constancia de tu reclamo N.° 2026-000001',
    });
    expect(mail!.text).toContain('Tienda Demo S.A.C. (RUC 20131312955)');
    expect(mail!.text).toContain('Monto reclamado: S/ 1,249.90');
    expect(mail!.text).toContain('a más tardar el 07/01/2027');
    expect(mail!.text).toContain('15/12/2026 10:00 (hora de Lima)');
    expect(mail!.text).toContain('INDECOPI');
    expect(mail!.html).toContain('Polo básico &lt;rojo&gt;');
    expect(mail!.html).toContain('Llegó roto<br>y sin etiqueta');
  });

  it('el correlativo sigue por año sin huecos y no exige pedido', async () => {
    const t = setup();
    await t.fileOne();
    const second = await t.fileOne({
      kind: 'grievance',
      good: {
        type: 'service',
        description: 'Atención por WhatsApp',
        amountClaimedCents: null,
        orderNumber: null,
      },
    });
    expect(second.code).toBe('2026-000002');
    expect(t.complaints.rows.get(second.id)!.snapshot.orderId).toBeNull();
    t.clock.set(new Date('2027-01-02T15:00:00Z'));
    expect((await t.fileOne()).code).toBe('2027-000001');
  });

  it('un número de pedido que no existe se guarda igual, sin enlace', async () => {
    const t = setup();
    const filed = await t.fileOne({
      good: { type: 'product', description: 'Polo', amountClaimedCents: null, orderNumber: '99999' },
    });
    expect(t.complaints.rows.get(filed.id)!.snapshot).toMatchObject({ orderId: null });
  });

  it('si el correo falla, la hoja queda registrada y la constancia pendiente', async () => {
    const t = setup();
    t.email.failing = true;
    const filed = await t.fileOne();
    expect(filed.acknowledgmentSent).toBe(false);
    expect(t.complaints.rows.get(filed.id)!.snapshot).toMatchObject({
      acknowledgmentSentAt: null,
      version: 0,
    });
  });

  it('sin datos del proveedor la constancia sale igual, con guiones', async () => {
    const t = setup();
    t.queries.provider = null;
    await t.fileOne({ consumer: { ...sheet().consumer, isMinor: true, guardianName: 'Luis Pérez' } });
    expect(t.email.sent[0]!.text).toContain('Proveedor: —');
    expect(t.email.sent[0]!.text).toContain('Padre, madre o apoderado: Luis Pérez');
  });

  it('si no se puede anotar el envío, la hoja igual se registra', async () => {
    const t = setup();
    t.complaints.failNextSave = true;
    const filed = await t.fileOne();
    expect(filed.acknowledgmentSent).toBe(true);
    expect(t.complaints.rows.get(filed.id)!.snapshot.acknowledgmentSentAt).toBeNull();
  });

  it('rechaza una hoja inválida sin consumir el correlativo', async () => {
    const t = setup();
    const result = await t.file.execute(new FileComplaintCommand(sheet({ detail: ' ' }), t.context));
    expect(result).toMatchObject({ ok: false, error: { code: 'complaints.invalid_detail' } });
    expect(t.complaints.counters.size).toBe(0);
    expect(t.email.sent).toHaveLength(0);
  });
});

describe('Consulta del consumidor', () => {
  it('con el correlativo y su correo ve el estado y la respuesta', async () => {
    const t = setup();
    const filed = await t.fileOne();
    const view = await t.lookup.execute(new LookupComplaintQuery(' 2026-000001 ', 'ANA@example.com'));
    expect(view).toEqual({
      ok: true,
      value: {
        code: '2026-000001',
        kind: 'claim',
        status: 'filed',
        filedAt: filed.filedAt,
        dueOn: '2027-01-07',
        response: null,
        respondedAt: null,
      },
    });
  });

  it('el mismo «no existe» si el correo no coincide o el código no está', async () => {
    const t = setup();
    await t.fileOne();
    for (const query of [
      new LookupComplaintQuery('2026-000001', 'otro@example.com'),
      new LookupComplaintQuery('2026-000009', 'ana@example.com'),
    ]) {
      expect(await t.lookup.execute(query)).toMatchObject({
        ok: false,
        error: { code: 'complaints.not_found' },
      });
    }
  });
});

describe('Backoffice', () => {
  it('revisa, responde por correo y cierra con concurrencia optimista', async () => {
    const t = setup();
    const { id } = await t.fileOne();
    t.email.sent.length = 0;

    expect(await t.review.execute(new StartComplaintReviewCommand(id, 0))).toMatchObject({
      ok: false,
      error: { code: 'complaints.version_mismatch', details: { currentVersion: 1 } },
    });
    expect(await t.review.execute(new StartComplaintReviewCommand(id, 1))).toEqual({
      ok: true,
      value: { version: 2 },
    });

    t.clock.set(new Date('2026-12-20T16:30:00Z'));
    const answered = await t.respond.execute(
      new RespondToComplaintCommand(id, 2, 'Le enviaremos un polo nuevo.', 'staff-1'),
    );
    expect(answered).toEqual({ ok: true, value: { version: 4, responseSent: true } });
    const [mail] = t.email.sent;
    expect(mail).toMatchObject({ to: 'ana@example.com', subject: 'Respuesta a tu reclamo N.° 2026-000001' });
    expect(mail!.text).toContain('Le enviaremos un polo nuevo.');
    expect(mail!.text).toContain('Fecha de respuesta: 20/12/2026 11:30 (hora de Lima)');
    expect(mail!.text).toContain('Tienda Demo S.A.C.');

    const detail = await t.get.execute(new GetComplaintQuery(id));
    expect(detail).toMatchObject({
      ok: true,
      value: {
        status: 'answered',
        respondedByStaffId: 'staff-1',
        responseSentAt: new Date('2026-12-20T16:30:00Z'),
        deadline: { state: 'answered_on_time', daysLeft: null },
      },
    });

    expect(await t.respond.execute(new RespondToComplaintCommand(id, 4, 'Otra', 'staff-2'))).toMatchObject({
      ok: false,
      error: { code: 'complaints.already_answered' },
    });
    expect(await t.close.execute(new CloseComplaintCommand(id, 4))).toEqual({
      ok: true,
      value: { version: 5 },
    });
    expect(await t.close.execute(new CloseComplaintCommand(id, 5))).toMatchObject({
      ok: false,
      error: { code: 'complaints.not_answered' },
    });
    // Cada cambio de estado avisa al ERP con la foto y la versión ya guardada (no el envío del correo).
    const statusOf = (payload: unknown) => payload as { status?: string; version?: number };
    expect(
      t.complaints.outbox.map((m) => [m.eventType, statusOf(m.payload).status, statusOf(m.payload).version]),
    ).toEqual([
      ['ComplaintFiled', undefined, undefined],
      ['ComplaintUpdated', 'in_review', 2],
      ['ComplaintUpdated', 'answered', 3],
      ['ComplaintUpdated', 'closed', 5],
    ]);
    expect(t.complaints.outbox[2]!.payload).toMatchObject({
      response: 'Le enviaremos un polo nuevo.',
      respondedAt: '2026-12-20T16:30:00.000Z',
      closedAt: null,
    });

    const view = await t.lookup.execute(new LookupComplaintQuery('2026-000001', 'ana@example.com'));
    expect(view).toMatchObject({
      ok: true,
      value: { status: 'closed', response: 'Le enviaremos un polo nuevo.' },
    });
  });

  it('si pidió la respuesta en su domicilio, no se envía por correo', async () => {
    const t = setup();
    const { id } = await t.fileOne({ responseChannel: 'address' });
    t.email.sent.length = 0;
    expect(
      await t.respond.execute(new RespondToComplaintCommand(id, 1, 'Respuesta impresa', 'staff-1')),
    ).toEqual({
      ok: true,
      value: { version: 2, responseSent: false },
    });
    expect(t.email.sent).toHaveLength(0);
    expect(await t.resend.execute(new ResendComplaintEmailCommand(id, 'response'))).toMatchObject({
      ok: false,
      error: { code: 'complaints.response_by_address' },
    });
  });

  it('registra la respuesta aunque el correo falle y permite reenviarla', async () => {
    const t = setup();
    const { id } = await t.fileOne();
    t.email.failing = true;
    expect(await t.respond.execute(new RespondToComplaintCommand(id, 1, 'Respuesta', 'staff-1'))).toEqual({
      ok: true,
      value: { version: 2, responseSent: false },
    });
    expect(await t.resend.execute(new ResendComplaintEmailCommand(id, 'response'))).toMatchObject({
      ok: false,
      error: { code: 'complaints.email_failed' },
    });
    t.email.failing = false;
    t.clock.set(new Date('2026-12-16T15:00:00Z'));
    expect(await t.resend.execute(new ResendComplaintEmailCommand(id, 'response'))).toEqual({
      ok: true,
      value: { version: 3, sentAt: new Date('2026-12-16T15:00:00Z') },
    });
  });

  it('reenvía la constancia; la respuesta solo si ya existe', async () => {
    const t = setup();
    t.email.failing = true;
    const { id } = await t.fileOne();
    t.email.failing = false;
    t.queries.providerFails = true;
    expect(await t.resend.execute(new ResendComplaintEmailCommand(id, 'acknowledgment'))).toMatchObject({
      ok: false,
      error: { code: 'complaints.email_failed' },
    });
    t.queries.providerFails = false;
    expect(await t.resend.execute(new ResendComplaintEmailCommand(id, 'acknowledgment'))).toMatchObject({
      ok: true,
      value: { version: 1 },
    });
    expect(await t.resend.execute(new ResendComplaintEmailCommand(id, 'response'))).toMatchObject({
      ok: false,
      error: { code: 'complaints.not_answered' },
    });
    expect(await t.resend.execute(new ResendComplaintEmailCommand('nope', 'acknowledgment'))).toMatchObject({
      ok: false,
      error: { code: 'complaints.not_found' },
    });
  });

  it('las transiciones inválidas y las hojas inexistentes devuelven error', async () => {
    const t = setup();
    const { id } = await t.fileOne();
    await t.respond.execute(new RespondToComplaintCommand(id, 1, 'Respuesta', 'staff-1'));
    expect(await t.review.execute(new StartComplaintReviewCommand(id, 3))).toMatchObject({
      ok: false,
      error: { code: 'complaints.not_filed' },
    });
    expect(await t.respond.execute(new RespondToComplaintCommand(id, 3, ' ', 'staff-1'))).toMatchObject({
      ok: false,
      error: { code: 'complaints.already_answered' },
    });
    for (const result of [
      await t.review.execute(new StartComplaintReviewCommand('nope', 0)),
      await t.respond.execute(new RespondToComplaintCommand('nope', 0, 'x', 's')),
      await t.close.execute(new CloseComplaintCommand('nope', 0)),
      await t.close.execute(new CloseComplaintCommand(id, 0)),
      await t.get.execute(new GetComplaintQuery('nope')),
    ]) {
      expect(result.ok).toBe(false);
    }
    const second = await t.fileOne();
    expect(
      await t.respond.execute(new RespondToComplaintCommand(second.id, 1, '  ', 'staff-1')),
    ).toMatchObject({
      ok: false,
      error: { code: 'complaints.invalid_response' },
    });
  });

  it('la bandeja traduce los filtros de plazo y agrega el semáforo', async () => {
    const t = setup();
    const row: ComplaintSummaryRow = {
      id: 'c-1',
      code: '2026-000001',
      kind: 'claim',
      status: 'filed',
      consumerName: 'Ana Pérez',
      consumerEmail: 'ana@example.com',
      orderNumber: null,
      filedAt: new Date('2026-12-01T15:00:00Z'),
      dueOn: '2026-12-17',
      respondedAt: null,
    };
    t.queries.rows = [
      row,
      { ...row, id: 'c-2', dueOn: '2026-12-10' },
      { ...row, id: 'c-3', dueOn: '2027-01-30' },
    ];

    const page = await t.list.execute(new ListComplaintsQuery('filed', 'claim', '  ana ', 'due_soon', 2, 10));
    expect(t.queries.lastFilter).toEqual({
      status: 'filed',
      kind: 'claim',
      q: 'ana',
      dueBetween: { from: '2026-12-15', to: '2026-12-18' },
      page: 2,
      pageSize: 10,
    });
    expect(page.total).toBe(3);
    expect(page.items.map((i) => [i.deadline, i.daysLeft])).toEqual([
      ['due_soon', 2],
      ['overdue', -5],
      ['on_time', 46],
    ]);

    await t.list.execute(new ListComplaintsQuery(null, null, ' ', 'overdue', 1, 20));
    expect(t.queries.lastFilter).toMatchObject({ q: null, dueBetween: { from: null, to: '2026-12-14' } });
    await t.list.execute(new ListComplaintsQuery(null, null, null, null, 1, 20));
    expect(t.queries.lastFilter).toMatchObject({ dueBetween: null });
  });
});

describe('Evento y correos', () => {
  it('ComplaintFiled lleva la hoja completa y valida el contrato', () => {
    const complaint = Complaint.file({
      id: uuidv7(),
      sequence: 7,
      sheet: { ...sheet(), consumer: { ...sheet().consumer, email: 'ana@example.com' } },
      orderId: null,
      filedAt: new Date('2026-12-15T15:00:00Z'),
      holidays: new Set(),
      ip: null,
      userAgent: null,
    });
    const eventId = uuidv7();
    expect(complaintFiledMessage(complaint.snapshot, eventId)).toMatchObject({
      eventId,
      payload: { code: '2026-000007', filedAt: '2026-12-15T15:00:00.000Z', good: { orderId: null } },
    });
    expect(() => complaintFiledMessage(complaint.snapshot, 'no-es-uuid')).toThrow();
  });

  it('las plantillas describen la queja y omiten lo que falta', () => {
    const complaint = Complaint.restore({
      ...Complaint.file({
        id: 'c-1',
        sequence: 3,
        sheet: {
          ...sheet({ kind: 'grievance', responseChannel: 'address' }),
          consumer: { ...sheet().consumer, phone: null },
          good: { type: 'service', description: 'Atención', amountClaimedCents: null, orderNumber: null },
        },
        orderId: null,
        filedAt: new Date('2026-12-15T15:00:00Z'),
        holidays: new Set(),
        ip: null,
        userAgent: null,
      }).snapshot,
    });
    const ack = renderBuiltin('complaint_acknowledgment', acknowledgmentVariables(complaint.snapshot, null));
    expect(ack.subject).toBe('Constancia de tu queja N.° 2026-000003');
    expect(ack.text).toContain('Tipo: Queja (atención al público)');
    expect(ack.text).toContain('Bien contratado: Servicio: Atención');
    expect(ack.text).toContain('Monto reclamado: —');
    expect(ack.text).toContain('Respuesta por: Domicilio');
    const reply = renderBuiltin('complaint_response', responseVariables(complaint.snapshot, null));
    expect(reply.subject).toBe('Respuesta a tu queja N.° 2026-000003');
    expect(reply.html).not.toContain('Fecha de respuesta');
  });
});

describe('envíos por el módulo notifications', () => {
  it('usa claves idempotentes por hoja y una nueva en cada reenvío', async () => {
    const t = setup();
    const { id } = await t.fileOne();
    await t.resend.execute(new ResendComplaintEmailCommand(id, 'acknowledgment'));
    const [first, again] = t.email.requests;
    expect(first).toMatchObject({
      template: 'complaint_acknowledgment',
      to: 'ana@example.com',
      idempotencyKey: `complaint_acknowledgment:${id}`,
      source: { type: 'complaint.acknowledgment', id },
    });
    expect(again!.idempotencyKey).toMatch(new RegExp(`^complaint_acknowledgment:${id}:resend:`));
  });

  it('anota la fecha cuando el correo sale en un reintento', async () => {
    const t = setup();
    t.email.failing = true;
    const { id } = await t.fileOne();
    await t.respond.execute(new RespondToComplaintCommand(id, 1, 'Respuesta', 'staff-1'));
    const handler = new ComplaintNotificationSentLaterHandler(t.complaints);
    const later = new Date('2026-12-15T15:05:00Z');
    await handler.handle(
      new NotificationSentLater(
        'l-1',
        'complaint_acknowledgment',
        { type: 'complaint.acknowledgment', id },
        later,
      ),
    );
    await handler.handle(
      new NotificationSentLater('l-2', 'complaint_response', { type: 'complaint.response', id }, later),
    );
    const saved = await t.complaints.findById(id);
    expect(saved!.snapshot).toMatchObject({ acknowledgmentSentAt: later, responseSentAt: later });

    // Repetido, de otro origen, sin id o de una hoja inexistente: no hace nada.
    const version = saved!.version;
    await handler.handle(
      new NotificationSentLater(
        'l-3',
        'complaint_acknowledgment',
        { type: 'complaint.acknowledgment', id },
        new Date(),
      ),
    );
    await handler.handle(
      new NotificationSentLater('l-4', 'complaint_response', { type: 'complaint.response', id }, new Date()),
    );
    await handler.handle(
      new NotificationSentLater('l-5', 'order_confirmation', { type: 'order.paid', id }, new Date()),
    );
    await handler.handle(new NotificationSentLater('l-6', 'complaint_response', null, new Date()));
    await handler.handle(
      new NotificationSentLater(
        'l-7',
        'complaint_response',
        { type: 'complaint.response', id: null },
        new Date(),
      ),
    );
    await handler.handle(
      new NotificationSentLater(
        'l-8',
        'complaint_response',
        { type: 'complaint.response', id: uuidv7() },
        new Date(),
      ),
    );
    expect((await t.complaints.findById(id))!.version).toBe(version);

    jest.spyOn(t.complaints, 'findById').mockRejectedValueOnce(new Error('db caída'));
    await expect(
      handler.handle(
        new NotificationSentLater(
          'l-9',
          'complaint_response',
          { type: 'complaint.response', id },
          new Date(),
        ),
      ),
    ).resolves.toBeUndefined();
  });
});
