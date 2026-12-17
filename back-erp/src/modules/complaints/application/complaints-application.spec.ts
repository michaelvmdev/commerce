import {
  complaintFiledV1,
  complaintUpdatedV1,
  createIntegrationEvent,
  type IntegrationEvent,
} from '@commerce/contracts';
import { ConcurrencyConflictError, FixedClock } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { ComplaintCase, type StaffRef } from '../domain/complaint-case';
import {
  AssignComplaintCaseCommand,
  AssignComplaintCaseHandler,
  ComplaintEvents,
  GetComplaintCaseHandler,
  GetComplaintCaseQuery,
  ListComplaintCasesHandler,
  ListComplaintCasesQuery,
  RecordComplaintActionCommand,
  RecordComplaintActionHandler,
} from './complaint-commands';
import {
  type ComplaintAssignees,
  type ComplaintCaseFilter,
  type ComplaintCaseQueries,
  type ComplaintCaseRepository,
  type ComplaintCaseRow,
} from './ports';

const NOW = new Date('2026-12-16T15:00:00.000Z');
const COMPLAINT_ID = '0193a1b2-c3d4-7e5f-8a6b-000000c00001';
const STAFF: AuthenticatedStaff = {
  userId: 'u-luis',
  name: 'Luis Soto',
  email: 'luis@empresa.pe',
  permissions: [],
  amr: ['pwd'],
  pending: [],
};

class InMemoryCases implements ComplaintCaseRepository {
  readonly rows = new Map<string, ComplaintCase>();
  readonly inserted: string[] = [];
  raceOnCreate = false;
  conflictOnSave = false;

  async findById(id: string): Promise<ComplaintCase | null> {
    const found = this.rows.get(id);
    return found === undefined ? null : ComplaintCase.restore(found.snapshot());
  }
  async findByExternal(externalId: string): Promise<ComplaintCase | null> {
    const found = [...this.rows.values()].find((c) => c.snapshot().sheet.complaintId === externalId);
    return found === undefined ? null : ComplaintCase.restore(found.snapshot());
  }
  async create(complaintCase: ComplaintCase): Promise<boolean> {
    if (this.raceOnCreate) return false;
    complaintCase.pullNewActions();
    this.rows.set(complaintCase.id, ComplaintCase.restore(complaintCase.snapshot()));
    return true;
  }
  async save(complaintCase: ComplaintCase, expectedVersion: number): Promise<void> {
    const stored = this.rows.get(complaintCase.id);
    if (this.conflictOnSave || stored?.version !== expectedVersion) {
      throw new ConcurrencyConflictError('ComplaintCase', complaintCase.id);
    }
    this.inserted.push(...complaintCase.pullNewActions().map((a) => a.kind));
    complaintCase.persistedAs(expectedVersion + 1);
    this.rows.set(complaintCase.id, ComplaintCase.restore(complaintCase.snapshot()));
  }
}

class FakeAssignees implements ComplaintAssignees {
  readonly users = new Map<string, StaffRef>([['u-ana', { userId: 'u-ana', name: 'Ana Ramos' }]]);
  async find(userId: string): Promise<StaffRef | null> {
    return this.users.get(userId) ?? null;
  }
}

class FakeQueries implements ComplaintCaseQueries {
  filters: ComplaintCaseFilter[] = [];
  rows: ComplaintCaseRow[] = [];
  async list(filter: ComplaintCaseFilter): Promise<{ items: ComplaintCaseRow[]; total: number }> {
    this.filters.push(filter);
    return { items: this.rows, total: this.rows.length };
  }
}

const filed = (): IntegrationEvent =>
  createIntegrationEvent(
    complaintFiledV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-000000e00001', occurredAt: NOW },
    {
      complaintId: COMPLAINT_ID,
      code: '2026-000001',
      kind: 'claim',
      consumer: {
        name: 'Rosa Díaz',
        documentType: 'dni',
        documentNumber: '45678912',
        address: 'Av. Lima 1',
        phone: null,
        email: 'rosa@example.com',
        isMinor: false,
        guardianName: null,
      },
      good: {
        type: 'product',
        description: 'Polo',
        amountClaimedCents: null,
        orderNumber: null,
        orderId: null,
      },
      detail: 'Llegó roto',
      consumerRequest: 'Cambio',
      responseChannel: 'email',
      filedAt: NOW.toISOString(),
      dueOn: '2027-01-08',
    },
  );

const updated = (status: 'in_review' | 'answered' | 'closed', version: number): IntegrationEvent =>
  createIntegrationEvent(
    complaintUpdatedV1,
    { eventId: `0193a1b2-c3d4-7e5f-8a6b-000000e0010${version}`, occurredAt: NOW },
    {
      complaintId: COMPLAINT_ID,
      code: '2026-000001',
      status,
      response: status === 'in_review' ? null : 'Le enviamos otro',
      respondedAt: status === 'in_review' ? null : NOW.toISOString(),
      closedAt: status === 'closed' ? NOW.toISOString() : null,
      version,
    },
  );

function setup() {
  const cases = new InMemoryCases();
  const assignees = new FakeAssignees();
  const queries = new FakeQueries();
  const clock = new FixedClock(NOW);
  let n = 0;
  const ids = { next: () => `00000000-0000-7000-8000-${String(++n).padStart(12, '0')}` };
  return {
    cases,
    assignees,
    queries,
    events: new ComplaintEvents(cases, ids, clock),
    assign: new AssignComplaintCaseHandler(cases, assignees, ids, clock),
    record: new RecordComplaintActionHandler(cases, ids, clock),
    list: new ListComplaintCasesHandler(queries, clock),
    get: new GetComplaintCaseHandler(cases, clock),
  };
}

const caseId = (t: ReturnType<typeof setup>) => [...t.cases.rows.keys()][0]!;

describe('complaints: eventos de la tienda', () => {
  it('ComplaintFiled abre la hoja; repetida o en carrera = duplicate', async () => {
    const t = setup();
    expect(await t.events.handle(filed())).toEqual({ ok: true, value: 'applied' });
    expect(await t.events.handle(filed())).toEqual({ ok: true, value: 'duplicate' });
    const raced = setup();
    raced.cases.raceOnCreate = true;
    expect(await raced.events.handle(filed())).toEqual({ ok: true, value: 'duplicate' });
    expect((await t.get.execute(new GetComplaintCaseQuery(caseId(t)))).ok).toBe(true);
  });

  it('ComplaintUpdated proyecta el estado; antes de la hoja pide reintentar; atrasado = stale', async () => {
    const t = setup();
    expect(await t.events.handle(updated('in_review', 2))).toMatchObject({
      ok: false,
      error: { code: 'complaints.case_not_received', kind: 'conflict' },
    });
    await t.events.handle(filed());
    expect(await t.events.handle(updated('answered', 3))).toEqual({ ok: true, value: 'applied' });
    expect(await t.events.handle(updated('answered', 3))).toEqual({ ok: true, value: 'duplicate' });
    expect(await t.events.handle(updated('in_review', 2))).toEqual({ ok: true, value: 'stale' });
    t.cases.conflictOnSave = true;
    expect(await t.events.handle(updated('closed', 5))).toMatchObject({
      ok: false,
      error: { code: 'complaints.version_mismatch', kind: 'conflict' },
    });
    t.cases.conflictOnSave = false;
    expect(await t.events.handle(updated('closed', 5))).toEqual({ ok: true, value: 'applied' });
    expect(t.cases.inserted).toEqual(['status', 'status']);
    const detail = await t.get.execute(new GetComplaintCaseQuery(caseId(t)));
    expect(detail).toMatchObject({
      ok: true,
      value: { status: 'closed', response: 'Le enviamos otro', deadline: { state: 'answered_on_time' } },
    });
  });

  it('no consume otros eventos', async () => {
    const t = setup();
    const other = { ...filed(), eventType: 'OrderPaid' } as unknown as IntegrationEvent;
    expect(await t.events.handle(other)).toMatchObject({
      ok: false,
      error: { code: 'integration.unsupported_event' },
    });
  });
});

describe('complaints: gestión', () => {
  it('asigna a quien gestiona reclamos con la versión vista; desconocido o inactivo = 422', async () => {
    const t = setup();
    await t.events.handle(filed());
    const id = caseId(t);
    expect(await t.assign.execute(new AssignComplaintCaseCommand(id, 1, 'u-ana', STAFF))).toMatchObject({
      ok: false,
      error: { code: 'complaints.version_mismatch', details: { currentVersion: 0 } },
    });
    expect(await t.assign.execute(new AssignComplaintCaseCommand(id, 0, 'u-otro', STAFF))).toMatchObject({
      ok: false,
      error: { code: 'complaints.invalid_assignee' },
    });
    const assigned = await t.assign.execute(new AssignComplaintCaseCommand(id, 0, 'u-ana', STAFF));
    expect(assigned).toMatchObject({
      ok: true,
      value: { version: 1, assignee: { userId: 'u-ana', name: 'Ana Ramos' }, assignedAt: NOW },
    });
    // La misma persona otra vez: nada cambia ni se anota.
    expect(await t.assign.execute(new AssignComplaintCaseCommand(id, 1, 'u-ana', STAFF))).toMatchObject({
      ok: true,
      value: { version: 1 },
    });
    expect(await t.assign.execute(new AssignComplaintCaseCommand(id, 1, null, STAFF))).toMatchObject({
      ok: true,
      value: { version: 2, assignee: null },
    });
    await t.events.handle(updated('closed', 5));
    expect(await t.assign.execute(new AssignComplaintCaseCommand(id, 3, 'u-ana', STAFF))).toMatchObject({
      ok: false,
      error: { code: 'complaints.case_closed' },
    });
    expect(await t.assign.execute(new AssignComplaintCaseCommand('nada', 0, null, STAFF))).toMatchObject({
      ok: false,
      error: { code: 'complaints.not_found' },
    });
  });

  it('registra acciones con autor (sin versión: solo se agregan)', async () => {
    const t = setup();
    await t.events.handle(filed());
    const id = caseId(t);
    const recorded = await t.record.execute(
      new RecordComplaintActionCommand(id, 'remedy', 'Cupón de S/ 20', STAFF),
    );
    expect(recorded).toMatchObject({
      ok: true,
      value: {
        version: 1,
        actions: [{ kind: 'remedy', note: 'Cupón de S/ 20', by: { userId: 'u-luis', name: 'Luis Soto' } }],
      },
    });
    expect(await t.record.execute(new RecordComplaintActionCommand(id, 'note', 'no', STAFF))).toMatchObject({
      ok: false,
      error: { code: 'complaints.invalid_action' },
    });
    expect(
      await t.record.execute(new RecordComplaintActionCommand('nada', 'note', 'Hola', STAFF)),
    ).toMatchObject({
      ok: false,
      error: { code: 'complaints.not_found' },
    });
    expect(await t.get.execute(new GetComplaintCaseQuery('nada'))).toMatchObject({ ok: false });
  });

  it('la bandeja traduce «vencidas» y «por vencer» a fechas de Lima y suma el semáforo', async () => {
    const t = setup();
    t.queries.rows = [
      {
        id: 'c1',
        code: '2026-000001',
        kind: 'claim',
        status: 'open',
        consumerName: 'Rosa',
        orderNumber: null,
        filedAt: NOW,
        dueOn: '2026-12-15',
        respondedAt: null,
        assignee: null,
        actions: 0,
        lastActionAt: null,
      },
    ];
    const base = {
      status: null,
      kind: null,
      assignee: { kind: 'any' as const },
      q: null,
      page: 1,
      pageSize: 20,
    };
    const overdue = await t.list.execute(new ListComplaintCasesQuery({ ...base, deadline: 'overdue' }));
    expect(overdue.items[0]).toMatchObject({ deadline: { state: 'overdue', daysLeft: -1 } });
    await t.list.execute(new ListComplaintCasesQuery({ ...base, deadline: 'due_soon' }));
    await t.list.execute(new ListComplaintCasesQuery({ ...base, deadline: null }));
    expect(t.queries.filters.map((f) => f.dueBetween)).toEqual([
      { from: null, to: '2026-12-15' },
      { from: '2026-12-16', to: '2026-12-19' },
      null,
    ]);
    expect(t.queries.filters[0]).not.toHaveProperty('deadline');
  });
});
