import { type EventBus } from '@nestjs/cqrs';
import {
  type ApprovalDecidedV1,
  approvalRequestedV1,
  approvalWithdrawnV1,
  createIntegrationEvent,
  priceChangedV1,
} from '@commerce/contracts';
import { ConcurrencyConflictError, FixedClock, type IdGenerator, unwrap } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { ApprovalPolicy, type ApprovalPolicyInput } from '../domain/approval-policy';
import { ApprovalRequest, type ApprovalSystem } from '../domain/approval-request';
import {
  type ApprovalPolicyRepository,
  type ApprovalRequestRepository,
  type ApproverDirectory,
  type OutboxMessage,
} from '../domain/repositories';
import {
  ApprovalRequestClosed,
  ApprovalWorkflow,
  CancelApprovalCommand,
  CancelApprovalHandler,
  CreateApprovalPolicyCommand,
  CreateApprovalPolicyHandler,
  DecideApprovalCommand,
  DecideApprovalHandler,
  RequestApprovalCommand,
  RequestApprovalHandler,
  UpdateApprovalPolicyCommand,
  UpdateApprovalPolicyHandler,
} from './approval-commands';
import { EcommerceApprovalEvents } from './ecommerce-approval-events';
import {
  type ApprovalReadModel,
  GetApprovalRequestHandler,
  GetApprovalRequestQuery,
  ListApprovalPoliciesHandler,
  ListApprovalPoliciesQuery,
  ListApprovalRequestsHandler,
  ListApprovalRequestsQuery,
} from './queries';

const NOW = new Date('2026-12-17T15:00:00Z');
const REQUESTER = 'a0000000-0000-7000-8000-000000000001';
const MANAGER = 'a0000000-0000-7000-8000-000000000002';
const ADMIN = 'a0000000-0000-7000-8000-000000000003';
const OUTSIDER = 'a0000000-0000-7000-8000-000000000004';

class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `0193a1b2-c3d4-7e5f-8a6b-${String(this.n).padStart(12, '0')}`;
  }
}

class InMemoryPolicies implements ApprovalPolicyRepository {
  readonly rows = new Map<string, ApprovalPolicy>();
  readonly outbox: OutboxMessage[] = [];
  async findById(id: string) {
    const row = this.rows.get(id);
    return row ? ApprovalPolicy.restore(row.snapshot()) : null;
  }
  async findByDocumentType(documentType: string) {
    return [...this.rows.values()]
      .filter((row) => row.documentType === documentType)
      .map((row) => ApprovalPolicy.restore(row.snapshot()));
  }
  async save(policy: ApprovalPolicy, outbox: readonly OutboxMessage[]) {
    const current = this.rows.get(policy.id);
    if (current !== undefined && current.version !== policy.version) {
      throw new ConcurrencyConflictError('ApprovalPolicy', policy.id);
    }
    const version = current === undefined ? 0 : policy.version + 1;
    this.rows.set(policy.id, ApprovalPolicy.restore({ ...policy.snapshot(), version }));
    this.outbox.push(...outbox);
  }
}

class InMemoryRequests implements ApprovalRequestRepository {
  readonly rows = new Map<string, ApprovalRequest>();
  readonly outbox: OutboxMessage[] = [];
  failNextSave = false;
  async findById(id: string) {
    const row = this.rows.get(id);
    return row ? ApprovalRequest.restore(row.snapshot()) : null;
  }
  async findPendingFor(system: ApprovalSystem, documentType: string, documentId: string) {
    const row = [...this.rows.values()].find((candidate) => {
      const s = candidate.snapshot();
      return (
        s.system === system &&
        s.documentType === documentType &&
        s.documentId === documentId &&
        s.status === 'pending'
      );
    });
    return row ? ApprovalRequest.restore(row.snapshot()) : null;
  }
  async save(request: ApprovalRequest, outbox: readonly OutboxMessage[]) {
    if (this.failNextSave) {
      this.failNextSave = false;
      throw new ConcurrencyConflictError('ApprovalRequest', request.id);
    }
    const current = this.rows.get(request.id);
    if (current !== undefined && current.version !== request.version) {
      throw new ConcurrencyConflictError('ApprovalRequest', request.id);
    }
    const version = current === undefined ? 0 : request.version + 1;
    this.rows.set(request.id, ApprovalRequest.restore({ ...request.snapshot(), version }));
    this.outbox.push(...outbox);
  }
}

const directory: ApproverDirectory = {
  async rolesOf(userId: string) {
    return (
      (
        {
          [REQUESTER]: ['marketing'],
          [MANAGER]: ['manager'],
          [ADMIN]: ['admin'],
          [OUTSIDER]: ['sales'],
        } as Record<string, string[]>
      )[userId] ?? null
    );
  },
};

const staff = (
  userId: string,
  permissions: string[] = ['erp:approvals.decide'],
  otp = false,
): AuthenticatedStaff => ({
  userId,
  email: `${userId}@empresa.pe`,
  name: `Persona ${userId.slice(-1)}`,
  amr: otp ? ['pwd', 'otp'] : ['pwd'],
  pending: [],
  permissions,
});

const promotionPolicy = (overrides: Partial<ApprovalPolicyInput> = {}): ApprovalPolicyInput => ({
  name: 'Promoción con descuento desde 30 %',
  conditions: { minDiscountPercent: 30 },
  levels: [{ level: 1, roles: ['manager', 'admin'] }],
  requires2fa: false,
  priority: 10,
  isActive: true,
  validFrom: null,
  validTo: null,
  ...overrides,
});

function setup() {
  const policies = new InMemoryPolicies();
  const requests = new InMemoryRequests();
  const ids = new SequentialIds();
  const clock = new FixedClock(NOW);
  const published: unknown[] = [];
  const eventBus = { publish: (event: unknown) => published.push(event) } as unknown as EventBus;
  const workflow = new ApprovalWorkflow(policies, requests, clock, ids, eventBus);
  return {
    policies,
    requests,
    ids,
    published,
    workflow,
    request: new RequestApprovalHandler(workflow, requests),
    decide: new DecideApprovalHandler(workflow, requests, directory),
    cancel: new CancelApprovalHandler(workflow, requests),
    createPolicy: new CreateApprovalPolicyHandler(policies, clock, ids),
    updatePolicy: new UpdateApprovalPolicyHandler(policies, clock, ids),
    ecommerce: new EcommerceApprovalEvents(workflow, requests, directory),
    get: new GetApprovalRequestHandler(requests, directory),
  };
}

const purchaseOrder = (amountCents: number) =>
  new RequestApprovalCommand({
    documentType: 'purchase_order',
    documentId: 'oc-1',
    documentVersion: 1,
    title: 'OC 0001 — Proveedor SAC',
    summary: [{ label: 'Proveedor', value: 'Proveedor SAC' }],
    amountCents,
    currency: 'PEN',
    discountPercent: null,
    requestedBy: { userId: REQUESTER, name: 'Persona 1' },
  });

const requestedEvent = (requestId: string, discountPercent: number | null, documentId = 'promo-1') =>
  createIntegrationEvent(
    approvalRequestedV1,
    { eventId: `0193a1b2-c3d4-7e5f-8a6b-1${requestId.slice(-11)}`, occurredAt: NOW },
    {
      requestId,
      documentType: 'ecommerce_promotion',
      documentId,
      documentVersion: 4,
      requestedBy: { userId: REQUESTER, name: 'Mía Marketing' },
      title: 'Promoción CYBER',
      summary: [{ label: 'Acción', value: '50 % de descuento' }],
      facts: { amountCents: null, currency: 'PEN', discountPercent },
      requestedAt: NOW.toISOString(),
    },
  );

const decided = (outbox: readonly OutboxMessage[]) =>
  outbox
    .filter((message) => message.eventType === 'ApprovalDecided')
    .map((message) => message.payload as ApprovalDecidedV1['payload']);

describe('aprobaciones del ERP', () => {
  it('abre la solicitud con la política de mayor prioridad que aplica', async () => {
    const t = setup();
    unwrap(
      await t.createPolicy.execute(
        new CreateApprovalPolicyCommand(
          'purchase_order',
          promotionPolicy({
            name: 'OC menor',
            conditions: { maxAmountCents: 499_999 },
            levels: [{ level: 1, roles: ['manager'] }],
          }),
        ),
      ),
    );
    unwrap(
      await t.createPolicy.execute(
        new CreateApprovalPolicyCommand(
          'purchase_order',
          promotionPolicy({
            name: 'OC mayor',
            conditions: { minAmountCents: 500_000 },
            levels: [{ level: 1, roles: ['admin'] }],
            priority: 20,
          }),
        ),
      ),
    );
    // Los tipos del ERP no se publican a la tienda.
    expect(t.policies.outbox).toEqual([]);

    const ref = unwrap(await t.request.execute(purchaseOrder(600_000)));
    expect(ref).toMatchObject({ status: 'pending', version: 0 });
    expect((await t.requests.findById(ref.id))!.snapshot()).toMatchObject({
      policyName: 'OC mayor',
      levels: [{ level: 1, roles: ['admin'] }],
    });

    const again = await t.request.execute(purchaseOrder(600_000));
    expect(again.ok ? null : again.error.code).toBe('approvals.already_pending');
  });

  it('sin política vigente, se aprueba sola y avisa dentro del ERP', async () => {
    const t = setup();
    const ref = unwrap(await t.request.execute(purchaseOrder(100)));
    expect(ref.status).toBe('approved');
    expect(t.published).toEqual([expect.any(ApprovalRequestClosed)]);
    expect(t.published[0]).toMatchObject({ outcome: 'approved', automatic: true, system: 'erp' });
    expect(t.requests.outbox).toEqual([]);
  });

  it('decide con los roles de la BD, la versión vista y la separación de funciones', async () => {
    const t = setup();
    unwrap(
      await t.createPolicy.execute(
        new CreateApprovalPolicyCommand('purchase_order', promotionPolicy({ conditions: {} })),
      ),
    );
    const ref = unwrap(await t.request.execute(purchaseOrder(1_000)));

    const missing = await t.decide.execute(
      new DecideApprovalCommand('nope', 0, 'approved', null, staff(MANAGER)),
    );
    expect(missing.ok ? null : missing.error.code).toBe('approvals.not_found');
    const stale = await t.decide.execute(
      new DecideApprovalCommand(ref.id, 3, 'approved', null, staff(MANAGER)),
    );
    expect(stale.ok ? null : stale.error.code).toBe('approvals.version_mismatch');
    const own = await t.decide.execute(
      new DecideApprovalCommand(ref.id, 0, 'approved', null, staff(REQUESTER)),
    );
    expect(own.ok ? null : own.error.code).toBe('approvals.own_request');
    const outsider = await t.decide.execute(
      new DecideApprovalCommand(ref.id, 0, 'approved', null, staff(OUTSIDER)),
    );
    expect(outsider.ok ? null : outsider.error.code).toBe('approvals.not_an_approver');
    // Un usuario sin roles activos (dado de baja) tampoco decide.
    const unknown = await t.decide.execute(
      new DecideApprovalCommand(ref.id, 0, 'approved', null, staff('x')),
    );
    expect(unknown.ok ? null : unknown.error.code).toBe('approvals.not_an_approver');

    const approved = unwrap(
      await t.decide.execute(new DecideApprovalCommand(ref.id, 0, 'approved', 'Ok', staff(MANAGER))),
    );
    expect(approved).toEqual({ id: ref.id, status: 'approved', version: 1 });
    expect(t.published).toEqual([
      expect.objectContaining({ outcome: 'approved', automatic: false, comment: 'Ok' }),
    ]);
  });

  it('exige 2FA si la política lo pide', async () => {
    const t = setup();
    unwrap(
      await t.createPolicy.execute(
        new CreateApprovalPolicyCommand(
          'payment_batch',
          promotionPolicy({ conditions: {}, requires2fa: true }),
        ),
      ),
    );
    const ref = unwrap(
      await t.request.execute(
        new RequestApprovalCommand({ ...purchaseOrder(1).input, documentType: 'payment_batch' }),
      ),
    );
    const withoutOtp = await t.decide.execute(
      new DecideApprovalCommand(ref.id, 0, 'approved', null, staff(ADMIN)),
    );
    expect(withoutOtp.ok ? null : withoutOtp.error.code).toBe('approvals.second_factor_required');
    const withOtp = await t.decide.execute(
      new DecideApprovalCommand(ref.id, 0, 'approved', null, staff(ADMIN, ['erp:approvals.decide'], true)),
    );
    expect(withOtp.ok).toBe(true);
  });

  it('solo quien la pidió retira una solicitud del ERP', async () => {
    const t = setup();
    unwrap(
      await t.createPolicy.execute(
        new CreateApprovalPolicyCommand('purchase_order', promotionPolicy({ conditions: {} })),
      ),
    );
    const ref = unwrap(await t.request.execute(purchaseOrder(1_000)));
    const missing = await t.cancel.execute(new CancelApprovalCommand('nope', 0, null, staff(REQUESTER)));
    expect(missing.ok ? null : missing.error.code).toBe('approvals.not_found');
    const other = await t.cancel.execute(new CancelApprovalCommand(ref.id, 0, null, staff(MANAGER)));
    expect(other.ok ? null : other.error.code).toBe('approvals.not_requester');
    const stale = await t.cancel.execute(new CancelApprovalCommand(ref.id, 9, null, staff(REQUESTER)));
    expect(stale.ok ? null : stale.error.code).toBe('approvals.version_mismatch');
    const done = unwrap(
      await t.cancel.execute(new CancelApprovalCommand(ref.id, 0, 'Ya no', staff(REQUESTER))),
    );
    expect(done.status).toBe('cancelled');
    const again = await t.cancel.execute(new CancelApprovalCommand(ref.id, 1, null, staff(REQUESTER)));
    expect(again.ok ? null : again.error.code).toBe('approvals.not_pending');
  });

  it('publica la foto de políticas del e-commerce al crearlas o editarlas (solo las activas)', async () => {
    const t = setup();
    const created = unwrap(
      await t.createPolicy.execute(new CreateApprovalPolicyCommand('ecommerce_promotion', promotionPolicy())),
    );
    expect(t.policies.outbox.map((m) => m.eventType)).toEqual(['ApprovalPoliciesChanged']);
    expect(t.policies.outbox[0]!.payload).toMatchObject({
      documentType: 'ecommerce_promotion',
      policies: [{ policyId: created.id, conditions: { minDiscountPercent: 30 }, priority: 10 }],
      version: NOW.getTime(),
    });

    const invalid = await t.createPolicy.execute(new CreateApprovalPolicyCommand('Mal', promotionPolicy()));
    expect(invalid.ok ? null : invalid.error.code).toBe('approvals.invalid_document_type');

    const same = unwrap(
      await t.updatePolicy.execute(new UpdateApprovalPolicyCommand(created.id, 0, promotionPolicy())),
    );
    expect(same).toEqual({ id: created.id, version: 0 });
    expect(t.policies.outbox).toHaveLength(1);

    const off = unwrap(
      await t.updatePolicy.execute(
        new UpdateApprovalPolicyCommand(created.id, 0, promotionPolicy({ isActive: false })),
      ),
    );
    expect(off.version).toBe(1);
    expect(t.policies.outbox[1]!.payload).toMatchObject({ policies: [] });

    const stale = await t.updatePolicy.execute(
      new UpdateApprovalPolicyCommand(created.id, 0, promotionPolicy()),
    );
    expect(stale.ok ? null : stale.error.code).toBe('approvals.version_mismatch');
    const missing = await t.updatePolicy.execute(
      new UpdateApprovalPolicyCommand('nope', 0, promotionPolicy()),
    );
    expect(missing.ok ? null : missing.error.code).toBe('approvals.policy_not_found');
    const bad = await t.updatePolicy.execute(
      new UpdateApprovalPolicyCommand(created.id, 1, promotionPolicy({ levels: [] })),
    );
    expect(bad.ok ? null : bad.error.code).toBe('approvals.invalid_levels');
  });
});

describe('solicitudes del e-commerce (eventos)', () => {
  const REQUEST_A = '0193a1b2-c3d4-7e5f-8a6b-00000000a001';
  const REQUEST_B = '0193a1b2-c3d4-7e5f-8a6b-00000000a002';

  async function withPromotionPolicy() {
    const t = setup();
    unwrap(
      await t.createPolicy.execute(new CreateApprovalPolicyCommand('ecommerce_promotion', promotionPolicy())),
    );
    return t;
  }

  it('crea la solicitud con el id del e-commerce y devuelve la decisión por el outbox', async () => {
    const t = await withPromotionPolicy();
    expect(unwrap(await t.ecommerce.handle(requestedEvent(REQUEST_A, 50)))).toBe('applied');
    expect(unwrap(await t.ecommerce.handle(requestedEvent(REQUEST_A, 50)))).toBe('duplicate');
    expect((await t.requests.findById(REQUEST_A))!.status).toBe('pending');
    expect(decided(t.requests.outbox)).toEqual([]);

    const ref = unwrap(
      await t.decide.execute(
        new DecideApprovalCommand(REQUEST_A, 0, 'rejected', 'Demasiado', staff(MANAGER)),
      ),
    );
    expect(ref.status).toBe('rejected');
    expect(decided(t.requests.outbox)).toEqual([
      expect.objectContaining({
        requestId: REQUEST_A,
        documentId: 'promo-1',
        documentVersion: 4,
        outcome: 'rejected',
        automatic: false,
        decidedBy: { userId: MANAGER, name: 'Persona 2' },
        comment: 'Demasiado',
      }),
    ]);
  });

  it('si ninguna política aplica al llegar, se aprueba sola', async () => {
    const t = await withPromotionPolicy();
    unwrap(await t.ecommerce.handle(requestedEvent(REQUEST_A, 10)));
    expect(decided(t.requests.outbox)).toEqual([
      expect.objectContaining({ outcome: 'approved', automatic: true, decidedBy: null }),
    ]);
  });

  it('una solicitud con datos que el dominio rechaza (título vacío) no se crea', async () => {
    const t = await withPromotionPolicy();
    const event = requestedEvent(REQUEST_A, 50);
    const blank = { ...event, payload: { ...event.payload, title: '   ' } };
    const result = await t.ecommerce.handle(blank);
    expect(result.ok ? null : result.error.kind).toBe('validation');
    expect(await t.requests.findById(REQUEST_A)).toBeNull();
  });

  it('rechaza solicitantes que no son personal activo', async () => {
    const t = await withPromotionPolicy();
    const event = requestedEvent(REQUEST_A, 50);
    const unknown = {
      ...event,
      payload: { ...event.payload, requestedBy: { userId: OUTSIDER.replace('4', '9'), name: 'X' } },
    };
    const result = await t.ecommerce.handle(unknown);
    expect(result.ok ? null : result.error.code).toBe('approvals.unknown_requester');
  });

  it('una nueva solicitud del mismo documento reemplaza la pendiente anterior', async () => {
    const t = await withPromotionPolicy();
    unwrap(await t.ecommerce.handle(requestedEvent(REQUEST_A, 50)));
    unwrap(await t.ecommerce.handle(requestedEvent(REQUEST_B, 60)));
    expect((await t.requests.findById(REQUEST_A))!.snapshot()).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Reemplazada por una nueva solicitud',
    });
    expect((await t.requests.findById(REQUEST_B))!.status).toBe('pending');
    expect(decided(t.requests.outbox).map((d) => [d.requestId, d.outcome])).toEqual([
      [REQUEST_A, 'cancelled'],
    ]);
  });

  it('dos entregas simultáneas: la que choca con la clave primaria es un duplicado', async () => {
    const t = await withPromotionPolicy();
    const requests = t.requests;
    const original = requests.findById.bind(requests);
    let calls = 0;
    // La primera consulta no ve la fila (la otra entrega aún no confirmó); al guardar, choca.
    requests.findById = async (id: string) => (calls++ === 0 ? null : original(id));
    requests.rows.set(
      REQUEST_A,
      unwrap(
        ApprovalRequest.open({
          id: REQUEST_A,
          system: 'ecommerce',
          documentType: 'ecommerce_promotion',
          documentId: 'otro',
          documentVersion: 1,
          title: 'x',
          summary: [],
          amountCents: null,
          currency: null,
          discountPercent: 50,
          requestedBy: { userId: REQUESTER, name: 'M' },
          policy: { id: 'p', name: 'p', levels: [{ level: 1, roles: ['admin'] }], requires2fa: false },
          now: NOW,
        }),
      ),
    );
    requests.failNextSave = true;
    expect(unwrap(await t.ecommerce.handle(requestedEvent(REQUEST_A, 50, 'promo-9')))).toBe('duplicate');

    requests.findById = async () => null;
    requests.failNextSave = true;
    await expect(t.ecommerce.handle(requestedEvent(REQUEST_B, 50, 'promo-10'))).rejects.toThrow(
      ConcurrencyConflictError,
    );
  });

  it('el retiro cancela la pendiente; si ya no está pendiente no hace nada; si no llegó, reintentar', async () => {
    const t = await withPromotionPolicy();
    const withdrawn = (requestId: string) =>
      createIntegrationEvent(
        approvalWithdrawnV1,
        { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000b001', occurredAt: NOW },
        {
          requestId,
          documentType: 'ecommerce_promotion',
          documentId: 'promo-1',
          withdrawnBy: { userId: REQUESTER, name: 'Mía Marketing' },
          reason: null,
          withdrawnAt: NOW.toISOString(),
        },
      );
    const early = await t.ecommerce.handle(withdrawn(REQUEST_A));
    expect(early.ok ? null : early.error.code).toBe('approvals.request_not_received');

    unwrap(await t.ecommerce.handle(requestedEvent(REQUEST_A, 50)));
    expect(unwrap(await t.ecommerce.handle(withdrawn(REQUEST_A)))).toBe('applied');
    expect((await t.requests.findById(REQUEST_A))!.snapshot()).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Retirada desde el e-commerce',
    });
    expect(unwrap(await t.ecommerce.handle(withdrawn(REQUEST_A)))).toBe('stale');

    // Una solicitud del e-commerce no se retira desde el ERP.
    unwrap(await t.ecommerce.handle(requestedEvent(REQUEST_B, 50)));
    const fromErp = await t.cancel.execute(new CancelApprovalCommand(REQUEST_B, 0, null, staff(REQUESTER)));
    expect(fromErp.ok ? null : fromErp.error.code).toBe('approvals.cancel_from_origin');
  });

  it('no consume otros eventos', async () => {
    const t = setup();
    const other = createIntegrationEvent(
      priceChangedV1,
      { eventId: '0193a1b2-c3d4-7e5f-8a6b-00000000c001', occurredAt: NOW },
      {
        variantId: '0193a1b2-c3d4-7e5f-8a6b-00000000c002',
        priceListCode: 'DEFAULT',
        currency: 'PEN',
        priceCents: 100,
        compareAtPriceCents: null,
        minimumPriceCents: null,
        taxCategory: 'gravado',
        validFrom: null,
        validTo: null,
        version: 1,
      },
    );
    const result = await t.ecommerce.handle(other);
    expect(result.ok ? null : result.error.code).toBe('integration.unsupported_event');
    expect(t.ecommerce.eventTypes).toEqual(['ApprovalRequested', 'ApprovalWithdrawn']);
  });
});

describe('consultas de aprobaciones', () => {
  it('el detalle lo ve quien decide o quien pidió; a los demás, 404', async () => {
    const t = setup();
    unwrap(
      await t.createPolicy.execute(
        new CreateApprovalPolicyCommand('purchase_order', promotionPolicy({ conditions: {} })),
      ),
    );
    const ref = unwrap(await t.request.execute(purchaseOrder(1_000)));

    const asManager = unwrap(await t.get.execute(new GetApprovalRequestQuery(ref.id, staff(MANAGER))));
    expect(asManager).toMatchObject({
      canDecide: true,
      levelCount: 1,
      policy: { name: expect.any(String) },
      automatic: false,
    });
    const asRequester = unwrap(
      await t.get.execute(new GetApprovalRequestQuery(ref.id, staff(REQUESTER, []))),
    );
    expect(asRequester.canDecide).toBe(false);
    const asOther = await t.get.execute(new GetApprovalRequestQuery(ref.id, staff(OUTSIDER, [])));
    expect(asOther.ok ? null : asOther.error.code).toBe('approvals.not_found');
    const unknownUser = unwrap(await t.get.execute(new GetApprovalRequestQuery(ref.id, staff('x'))));
    expect(unknownUser.canDecide).toBe(false);

    const automatic = unwrap(
      await t.request.execute(
        new RequestApprovalCommand({ ...purchaseOrder(1).input, documentType: 'x_doc' }),
      ),
    );
    expect(
      unwrap(await t.get.execute(new GetApprovalRequestQuery(automatic.id, staff(MANAGER)))),
    ).toMatchObject({
      policy: null,
      automatic: true,
    });
  });

  it('la bandeja usa los roles de la BD; «mías» filtra por quien pidió', async () => {
    const calls: unknown[] = [];
    const readModel: ApprovalReadModel = {
      async listRequests(filter) {
        calls.push(filter);
        return { items: [], page: filter.page, pageSize: filter.pageSize, total: 0 };
      },
      async listPolicies(documentType) {
        calls.push(documentType);
        return [];
      },
    };
    const list = new ListApprovalRequestsHandler(readModel, directory);
    const base = { page: 1, pageSize: 20 };
    await list.execute(new ListApprovalRequestsQuery('to_decide', staff(MANAGER), base));
    await list.execute(new ListApprovalRequestsQuery('to_decide', staff('x'), base));
    await list.execute(new ListApprovalRequestsQuery('mine', staff(REQUESTER), base));
    await list.execute(new ListApprovalRequestsQuery('all', staff(MANAGER), { ...base, status: 'approved' }));
    await new ListApprovalPoliciesHandler(readModel).execute(new ListApprovalPoliciesQuery('purchase_order'));
    expect(calls).toEqual([
      { ...base, status: 'pending', decidableBy: { userId: MANAGER, roles: ['manager'] } },
      { ...base, status: 'pending', decidableBy: { userId: 'x', roles: [] } },
      { ...base, requestedBy: REQUESTER },
      { ...base, status: 'approved' },
      'purchase_order',
    ]);
  });
});
