import { ConcurrencyConflictError, FixedClock, type IdGenerator } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type HolidayCalendar } from '../../../shared/application/geography';
import { type OutboxMessage } from '../../../shared/application/outbox';
import { type EmailAddress } from '../domain/contact';
import { Customer, type CustomerProps } from '../domain/customer';
import {
  DataSubjectRequest,
  type DataSubjectRequestProps,
  type PendingObligations,
} from '../domain/data-subject-request';
import { type CustomerRepository } from '../domain/repositories';
import { type PasswordHasher } from './ports';
import {
  CancelMyAccountCommand,
  CancelMyAccountHandler,
  CompleteDataSubjectRequestCommand,
  CompleteDataSubjectRequestHandler,
  ExportDataSubjectRequestHandler,
  ExportDataSubjectRequestQuery,
  ExportMyDataCommand,
  ExportMyDataHandler,
  GetDataSubjectRequestHandler,
  GetDataSubjectRequestQuery,
  ListDataSubjectRequestsHandler,
  ListDataSubjectRequestsQuery,
  RegisterDataSubjectRequestCommand,
  RegisterDataSubjectRequestHandler,
  RejectDataSubjectRequestCommand,
  RejectDataSubjectRequestHandler,
  StartDataSubjectRequestCommand,
  StartDataSubjectRequestHandler,
} from './privacy';
import {
  type AnonymizationInput,
  type DataSubject,
  type DataSubjectRequestFilter,
  type DataSubjectRequestQueries,
  type DataSubjectRequestRepository,
  type DataSubjectRequestRow,
  type PersonalDataExport,
  type PersonalDataVault,
} from './privacy-ports';

const NOW = new Date('2026-12-16T15:00:00Z');
const CUSTOMER_ID = '01890a5d-ac96-774b-bcce-b302099a0001';
const PAID_ORDER = '01890a5d-ac96-774b-bcce-b302099a0002';
const STAFF: AuthenticatedStaff = {
  userId: 'staff-1',
  email: 'arco@empresa.pe',
  name: 'Atención',
  amr: ['pwd'],
  pending: [],
  permissions: ['ecommerce:customers.data_requests'],
};

function customerProps(overrides: Partial<CustomerProps> = {}): CustomerProps {
  return {
    id: CUSTOMER_ID,
    email: 'ana@correo.pe',
    emailNormalized: 'ana@correo.pe',
    emailVerifiedAt: NOW,
    phone: null,
    firstName: 'Ana',
    lastName: 'Torres',
    document: null,
    status: 'active',
    passwordHash: 'hashed:secreta',
    passwordUpdatedAt: NOW,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    createdAt: NOW,
    version: 0,
    ...overrides,
  };
}

class FakeCustomers implements Pick<CustomerRepository, 'findById' | 'findByEmail'> {
  rows = new Map<string, CustomerProps>([[CUSTOMER_ID, customerProps()]]);
  async findById(id: string) {
    const row = this.rows.get(id);
    return row ? Customer.restore(row) : null;
  }
  async findByEmail(email: EmailAddress) {
    const row = [...this.rows.values()].find((r) => r.email === email.value);
    return row ? Customer.restore(row) : null;
  }
}

class FakeRequests implements DataSubjectRequestRepository {
  rows = new Map<string, DataSubjectRequestProps>();
  async findById(id: string) {
    const row = this.rows.get(id);
    return row ? DataSubjectRequest.restore(row) : null;
  }
  async create(request: DataSubjectRequest) {
    this.rows.set(request.snapshot().id, request.snapshot());
  }
  async save(request: DataSubjectRequest, expectedVersion: number) {
    const s = request.snapshot();
    if (this.rows.get(s.id)?.version !== expectedVersion) throw new ConcurrencyConflictError('Dsr', s.id);
    this.rows.set(s.id, { ...s, version: expectedVersion + 1 });
  }
}

class FakeVault implements PersonalDataVault {
  obligationsResult: PendingObligations = { unpaidOrders: [], ordersInProgress: [], returnsInProgress: [] };
  paidOrderIds: string[] = [PAID_ORDER];
  anonymized: AnonymizationInput[] = [];
  outbox: OutboxMessage[] = [];
  constructor(private readonly requests: FakeRequests) {}
  async obligations(_subject: DataSubject) {
    return this.obligationsResult;
  }
  async export(subject: DataSubject, now: Date): Promise<PersonalDataExport> {
    return {
      generatedAt: now.toISOString(),
      subject,
      profile: null,
      addresses: [],
      companies: [],
      consents: [],
      orders: [],
      returns: [],
      complaints: [],
      reviews: [],
      questions: [],
      answers: [],
      surveyResponses: [],
      segmentation: null,
      loyaltyPoints: [],
      marketing: {},
      wishlists: [],
      supportTickets: [],
      dataRequests: [],
    };
  }
  async anonymize(input: AnonymizationInput) {
    this.anonymized.push(input);
    if (input.expectedVersion === null) await this.requests.create(input.request);
    else await this.requests.save(input.request, input.expectedVersion);
    if (this.paidOrderIds.length > 0) this.outbox.push(input.event(this.paidOrderIds));
    return { paidOrderIds: this.paidOrderIds };
  }
}

class FakeQueries implements DataSubjectRequestQueries {
  last: DataSubjectRequestFilter | null = null;
  constructor(private readonly requests: FakeRequests) {}
  async list(filter: DataSubjectRequestFilter) {
    this.last = filter;
    const items: DataSubjectRequestRow[] = [...this.requests.rows.values()].map((r) => ({ ...r }));
    return { items, total: items.length };
  }
}

const hasher: PasswordHasher = {
  hash: async (plain) => `hashed:${plain}`,
  verify: async (hash, plain) => hash === `hashed:${plain}`,
};
const holidays: HolidayCalendar = { between: async () => new Set(['2026-12-25']) };

function setup() {
  let n = 0;
  const ids: IdGenerator = { next: () => `01890a5d-ac96-774b-bcce-${String(++n).padStart(12, '0')}` };
  const clock = new FixedClock(NOW);
  const customers = new FakeCustomers();
  const requests = new FakeRequests();
  const vault = new FakeVault(requests);
  const queries = new FakeQueries(requests);
  const repo = customers as unknown as CustomerRepository;
  return {
    customers,
    requests,
    vault,
    queries,
    exportMine: new ExportMyDataHandler(requests, vault, holidays, clock, ids, repo),
    cancelMine: new CancelMyAccountHandler(requests, vault, holidays, clock, ids, repo, hasher),
    register: new RegisterDataSubjectRequestHandler(requests, vault, holidays, clock, ids, repo),
    start: new StartDataSubjectRequestHandler(requests, vault, holidays, clock, ids),
    complete: new CompleteDataSubjectRequestHandler(requests, vault, holidays, clock, ids),
    reject: new RejectDataSubjectRequestHandler(requests, vault, holidays, clock, ids),
    list: new ListDataSubjectRequestsHandler(queries, clock),
    get: new GetDataSubjectRequestHandler(requests, clock),
    exportFor: new ExportDataSubjectRequestHandler(requests, vault, clock),
  };
}

describe('Derechos ARCO desde la cuenta', () => {
  it('la descarga de datos queda registrada como acceso atendido', async () => {
    const t = setup();
    const result = await t.exportMine.execute(new ExportMyDataCommand(CUSTOMER_ID));
    expect(result).toMatchObject({ ok: true, value: { subject: { customerId: CUSTOMER_ID } } });
    const [request] = [...t.requests.rows.values()];
    expect(request).toMatchObject({
      type: 'access',
      channel: 'self_service',
      status: 'completed',
      email: 'ana@correo.pe',
      dueOn: '2027-01-14',
    });
    expect(await t.exportMine.execute(new ExportMyDataCommand('otro'))).toMatchObject({
      ok: false,
      error: { code: 'customers.not_found' },
    });
  });

  it('eliminar la cuenta exige la contraseña y nada en curso; anonimiza y avisa al ERP', async () => {
    const t = setup();
    expect(await t.cancelMine.execute(new CancelMyAccountCommand(CUSTOMER_ID, 'otra', null))).toMatchObject({
      ok: false,
      error: { code: 'customers.wrong_password' },
    });
    t.vault.obligationsResult = { unpaidOrders: [], ordersInProgress: [10_001], returnsInProgress: [] };
    expect(
      await t.cancelMine.execute(new CancelMyAccountCommand(CUSTOMER_ID, 'secreta', null)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.cancellation_blocked', details: { ordersInProgress: [10_001] } },
    });
    expect(t.requests.rows.size).toBe(0);

    t.vault.obligationsResult = { unpaidOrders: [], ordersInProgress: [], returnsInProgress: [] };
    const done = await t.cancelMine.execute(
      new CancelMyAccountCommand(CUSTOMER_ID, 'secreta', 'Ya no compro'),
    );
    expect(done.ok).toBe(true);
    const [input] = t.vault.anonymized;
    expect(input).toMatchObject({
      subject: { customerId: CUSTOMER_ID, email: 'ana@correo.pe' },
      expectedVersion: null,
      replacementEmail: `anonimizado+${CUSTOMER_ID}@anonimizado.invalid`,
    });
    expect([...t.requests.rows.values()][0]).toMatchObject({
      type: 'cancellation',
      status: 'completed',
      details: 'Ya no compro',
    });
    expect(t.vault.outbox[0]).toMatchObject({
      eventType: 'CustomerAnonymized',
      aggregateType: 'data_subject_request',
      payload: { customerId: CUSTOMER_ID, orderIds: [PAID_ORDER], anonymizedAt: NOW.toISOString() },
    });
  });

  it('una cuenta anonimizada o inexistente ya no se elimina', async () => {
    const t = setup();
    t.customers.rows.set(CUSTOMER_ID, customerProps({ status: 'anonymized' }));
    expect(
      await t.cancelMine.execute(new CancelMyAccountCommand(CUSTOMER_ID, 'secreta', null)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.not_found' },
    });
  });
});

describe('Solicitudes ARCO en el backoffice', () => {
  it('registra por otro canal, la vincula a la cuenta y la atiende con concurrencia', async () => {
    const t = setup();
    const registered = await t.register.execute(
      new RegisterDataSubjectRequestCommand('rectification', 'ANA@correo.pe', 'Corregir apellido', STAFF),
    );
    expect(registered).toMatchObject({
      ok: true,
      value: { status: 'received', version: 0, customerId: CUSTOMER_ID, dueOn: '2026-12-31' },
    });
    if (!registered.ok) return;
    const id = registered.value.id;
    expect(await t.start.execute(new StartDataSubjectRequestCommand(id, 3, STAFF))).toMatchObject({
      ok: false,
      error: { code: 'customers.request_version_mismatch', details: { currentVersion: 0 } },
    });
    expect(await t.start.execute(new StartDataSubjectRequestCommand(id, 0, STAFF))).toMatchObject({
      ok: true,
      value: { status: 'in_progress', version: 1 },
    });
    expect(
      await t.complete.execute(new CompleteDataSubjectRequestCommand(id, 1, 'Apellido corregido', STAFF)),
    ).toMatchObject({ ok: true, value: { status: 'completed', version: 2 } });
    expect(t.vault.anonymized).toHaveLength(0);
    expect(
      await t.reject.execute(new RejectDataSubjectRequestCommand(id, 2, 'No procede', STAFF)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.request_not_open' },
    });
  });

  it('atender una cancelación anonimiza al titular (también sin cuenta)', async () => {
    const t = setup();
    const registered = await t.register.execute(
      new RegisterDataSubjectRequestCommand('cancellation', 'invitado@correo.pe', null, STAFF),
    );
    if (!registered.ok) throw new Error('esperaba la solicitud');
    expect(registered.value.customerId).toBeNull();
    t.vault.obligationsResult = { unpaidOrders: [10_005], ordersInProgress: [], returnsInProgress: [] };
    expect(
      await t.complete.execute(
        new CompleteDataSubjectRequestCommand(registered.value.id, 0, 'Atendida', STAFF),
      ),
    ).toMatchObject({ ok: false, error: { code: 'customers.cancellation_blocked' } });

    t.vault.obligationsResult = { unpaidOrders: [], ordersInProgress: [], returnsInProgress: [] };
    t.vault.paidOrderIds = [];
    const done = await t.complete.execute(
      new CompleteDataSubjectRequestCommand(registered.value.id, 0, 'Datos anonimizados', STAFF),
    );
    expect(done).toMatchObject({ ok: true, value: { status: 'completed', version: 1 } });
    expect(t.vault.anonymized[0]).toMatchObject({
      subject: { customerId: null, email: 'invitado@correo.pe' },
      expectedVersion: 0,
      replacementEmail: `anonimizado+${registered.value.id}@anonimizado.invalid`,
    });
    // Sin pedidos pagados el ERP no tiene nada: no hay evento.
    expect(t.vault.outbox).toHaveLength(0);
  });

  it('deniega, valida el correo y responde 404 a lo que no existe', async () => {
    const t = setup();
    expect(
      await t.register.execute(new RegisterDataSubjectRequestCommand('access', 'no-es-correo', null, STAFF)),
    ).toMatchObject({ ok: false, error: { code: 'customers.invalid_email' } });
    const registered = await t.register.execute(
      new RegisterDataSubjectRequestCommand('access', 'ana@correo.pe', null, STAFF),
    );
    if (!registered.ok) throw new Error('esperaba la solicitud');
    expect(
      await t.reject.execute(
        new RejectDataSubjectRequestCommand(registered.value.id, 0, 'Identidad no verificada', STAFF),
      ),
    ).toMatchObject({ ok: true, value: { status: 'rejected', version: 1 } });
    for (const run of [
      () => t.start.execute(new StartDataSubjectRequestCommand('nada', 0, STAFF)),
      () => t.get.execute(new GetDataSubjectRequestQuery('nada')),
      () => t.exportFor.execute(new ExportDataSubjectRequestQuery('nada')),
    ]) {
      expect(await run()).toMatchObject({ ok: false, error: { code: 'customers.request_not_found' } });
    }
  });

  it('valida el detalle, el estado y la existencia antes de cada cambio', async () => {
    const t = setup();
    const tooLong = 'x'.repeat(2_001);
    expect(
      await t.register.execute(
        new RegisterDataSubjectRequestCommand('access', 'ana@correo.pe', tooLong, STAFF),
      ),
    ).toMatchObject({ ok: false, error: { code: 'customers.invalid_request_details' } });
    expect(
      await t.cancelMine.execute(new CancelMyAccountCommand(CUSTOMER_ID, 'secreta', tooLong)),
    ).toMatchObject({
      ok: false,
      error: { code: 'customers.invalid_request_details' },
    });
    const access = await t.register.execute(
      new RegisterDataSubjectRequestCommand('access', 'ana@correo.pe', null, STAFF),
    );
    const cancellation = await t.register.execute(
      new RegisterDataSubjectRequestCommand('cancellation', 'ana@correo.pe', null, STAFF),
    );
    if (!access.ok || !cancellation.ok) throw new Error('esperaba las solicitudes');
    await t.reject.execute(
      new RejectDataSubjectRequestCommand(access.value.id, 0, 'Identidad no verificada', STAFF),
    );
    await t.reject.execute(
      new RejectDataSubjectRequestCommand(cancellation.value.id, 0, 'Identidad no verificada', STAFF),
    );
    const closed = { ok: false, error: { code: 'customers.request_not_open' } };
    expect(
      await t.start.execute(new StartDataSubjectRequestCommand(access.value.id, 1, STAFF)),
    ).toMatchObject(closed);
    expect(
      await t.complete.execute(new CompleteDataSubjectRequestCommand(access.value.id, 1, 'Atendida', STAFF)),
    ).toMatchObject(closed);
    expect(
      await t.complete.execute(
        new CompleteDataSubjectRequestCommand(cancellation.value.id, 1, 'Atendida', STAFF),
      ),
    ).toMatchObject(closed);
    expect(t.vault.anonymized).toHaveLength(0);
    const missing = { ok: false, error: { code: 'customers.request_not_found' } };
    expect(
      await t.complete.execute(new CompleteDataSubjectRequestCommand('nada', 0, 'Atendida', STAFF)),
    ).toMatchObject(missing);
    expect(
      await t.reject.execute(new RejectDataSubjectRequestCommand('nada', 0, 'No procede', STAFF)),
    ).toMatchObject(missing);
  });

  it('lista con vencidas desde la fecha de Lima y muestra el detalle y la exportación', async () => {
    const t = setup();
    const registered = await t.register.execute(
      new RegisterDataSubjectRequestCommand('access', 'ana@correo.pe', null, STAFF),
    );
    if (!registered.ok) throw new Error('esperaba la solicitud');
    const list = await t.list.execute(
      new ListDataSubjectRequestsQuery('received', 'access', true, 'ana', 1, 20),
    );
    expect(t.queries.last).toMatchObject({
      status: 'received',
      type: 'access',
      overdueBefore: '2026-12-16',
      q: 'ana',
    });
    expect(list.items[0]).toMatchObject({ id: registered.value.id, overdue: false });
    await t.list.execute(new ListDataSubjectRequestsQuery(null, null, false, null, 1, 20));
    expect(t.queries.last?.overdueBefore).toBeNull();

    expect(await t.get.execute(new GetDataSubjectRequestQuery(registered.value.id))).toMatchObject({
      ok: true,
      value: { type: 'access', overdue: false, version: 0 },
    });
    expect(await t.exportFor.execute(new ExportDataSubjectRequestQuery(registered.value.id))).toMatchObject({
      ok: true,
      value: { subject: { customerId: CUSTOMER_ID, email: 'ana@correo.pe' } },
    });
  });
});
