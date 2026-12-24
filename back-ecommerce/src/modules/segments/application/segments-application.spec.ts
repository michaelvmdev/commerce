import { ConcurrencyConflictError } from '@commerce/kernel';

import { Segment, type SegmentRules, type SegmentType } from '../domain/segment';
import {
  type AddMembersResult,
  type CustomerRef,
  type CustomerSegmentation,
  type MembershipRefresh,
  type MetricsRefresh,
  type RfmDistribution,
  type SegmentationStore,
  type SegmentListFilter,
  type SegmentMember,
  type SegmentQueries,
  type SegmentRepository,
  type SegmentSummary,
} from './ports';
import {
  AddSegmentMembersCommand,
  AddSegmentMembersHandler,
  CreateSegmentCommand,
  CreateSegmentHandler,
  GetCustomerSegmentationHandler,
  GetCustomerSegmentationQuery,
  GetRfmOverviewHandler,
  GetSegmentHandler,
  GetSegmentQuery,
  ListSegmentMembersHandler,
  ListSegmentMembersQuery,
  ListSegmentsHandler,
  ListSegmentsQuery,
  PreviewSegmentRulesHandler,
  PreviewSegmentRulesQuery,
  RecomputeSegmentCommand,
  RecomputeSegmentHandler,
  RemoveSegmentMemberCommand,
  RemoveSegmentMemberHandler,
  RunSegmentationHandler,
  UpdateSegmentCommand,
  UpdateSegmentHandler,
} from './segment-commands';

const NOW = new Date('2027-01-10T15:00:00Z');
const RULES = { match: 'all', conditions: [{ field: 'orders_count', op: 'gte', value: 2 }] };

class FakeSegments implements SegmentRepository, SegmentQueries {
  readonly rows = new Map<string, { segment: Segment; members: Set<string> }>();
  conflictOnSave = false;

  findById(id: string): Promise<Segment | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : Segment.restore(row.segment.snapshot));
  }
  create(segment: Segment): Promise<boolean> {
    if ([...this.rows.values()].some((r) => r.segment.code === segment.code)) return Promise.resolve(false);
    this.rows.set(segment.id, { segment, members: new Set() });
    return Promise.resolve(true);
  }
  save(segment: Segment, expectedVersion: number): Promise<void> {
    const row = this.rows.get(segment.id)!;
    if (this.conflictOnSave || row.segment.version !== expectedVersion) {
      return Promise.reject(new ConcurrencyConflictError('Segment', segment.id));
    }
    row.segment = segment;
    return Promise.resolve();
  }
  summary(id: string): SegmentSummary | null {
    const row = this.rows.get(id);
    if (row === undefined) return null;
    return {
      ...row.segment.snapshot,
      membersCount: row.members.size,
      lastComputedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
  }
  list(filter: SegmentListFilter): Promise<{ items: SegmentSummary[]; total: number }> {
    const items = [...this.rows.keys()]
      .map((id) => this.summary(id)!)
      .filter((s) => filter.type === null || s.type === filter.type);
    return Promise.resolve({ items, total: items.length });
  }
  detail(id: string): Promise<SegmentSummary | null> {
    return Promise.resolve(this.summary(id));
  }
  members(segmentId: string): Promise<{ items: SegmentMember[]; total: number }> {
    const ids = [...this.rows.get(segmentId)!.members];
    return Promise.resolve({
      items: ids.map((customerId) => ({
        customerId,
        email: `${customerId}@x.pe`,
        firstName: 'A',
        lastName: 'B',
        addedAt: NOW,
        addedBy: null,
        rfmSegment: null,
        ordersCount: 0,
        totalSpentCents: 0,
        lastOrderAt: null,
      })),
      total: ids.length,
    });
  }
  customer(customerId: string): Promise<CustomerSegmentation | null> {
    return Promise.resolve(
      customerId === 'c1'
        ? { customerId, email: 'c1@x.pe', profilingConsent: true, metrics: null, segments: [] }
        : null,
    );
  }
  rfm(): Promise<{ computedAt: Date | null; ranked: number; segments: RfmDistribution[] }> {
    return Promise.resolve({
      computedAt: NOW,
      ranked: 3,
      segments: [
        { segment: 'champions', customers: 2, totalSpentCents: 500_000 },
        { segment: 'lost', customers: 1, totalSpentCents: 1_000 },
      ],
    });
  }
}

class FakeStore implements SegmentationStore {
  readonly refreshed: string[] = [];
  failOn: string | null = null;
  constructor(private readonly segments: FakeSegments) {}

  refreshMetrics(): Promise<MetricsRefresh> {
    return Promise.resolve({ customers: 10, ranked: 6 });
  }
  refreshMembers(segment: {
    id: string;
    type: SegmentType;
    rules: SegmentRules | null;
  }): Promise<MembershipRefresh> {
    if (segment.id === this.failOn) return Promise.reject(new Error('BD caída'));
    this.refreshed.push(segment.id);
    const row = this.segments.rows.get(segment.id);
    row?.members.add('c1');
    return Promise.resolve({ members: row?.members.size ?? 0, added: 1, removed: 0 });
  }
  preview(
    _rules: SegmentRules,
    _now: Date,
    sample: number,
  ): Promise<{ count: number; sample: CustomerRef[] }> {
    return Promise.resolve({
      count: 42,
      sample: [{ customerId: 'c1', email: 'c1@x.pe', firstName: 'A', lastName: 'B' }].slice(0, sample),
    });
  }
  addMembers(segmentId: string, emails: readonly string[]): Promise<AddMembersResult> {
    const known = emails.filter((e) => e.endsWith('@x.pe'));
    const members = this.segments.rows.get(segmentId)!.members;
    const added = known.filter((e) => !members.has(e));
    added.forEach((e) => members.add(e));
    return Promise.resolve({
      added: added.length,
      alreadyMembers: known.length - added.length,
      notFound: emails.filter((e) => !e.endsWith('@x.pe')),
    });
  }
  removeMember(segmentId: string, customerId: string): Promise<boolean> {
    return Promise.resolve(this.segments.rows.get(segmentId)!.members.delete(customerId));
  }
  activeDynamic(): Promise<{ id: string; code: string; rules: SegmentRules }[]> {
    return Promise.resolve(
      [...this.segments.rows.values()]
        .filter((r) => r.segment.type === 'dynamic' && r.segment.isActive)
        .map((r) => ({ id: r.segment.id, code: r.segment.code, rules: r.segment.rules! })),
    );
  }
}

function setup() {
  const segments = new FakeSegments();
  const store = new FakeStore(segments);
  const clock = { now: () => NOW };
  let counter = 0;
  const ids = { next: () => `s${++counter}` };
  return {
    segments,
    store,
    create: new CreateSegmentHandler(segments, store, segments, clock, ids),
    update: new UpdateSegmentHandler(segments, store, segments, clock),
    recompute: new RecomputeSegmentHandler(segments, store, segments, clock),
    add: new AddSegmentMembersHandler(segments, store, clock),
    remove: new RemoveSegmentMemberHandler(segments, store, clock),
    run: new RunSegmentationHandler(store, clock),
    preview: new PreviewSegmentRulesHandler(store, clock),
    list: new ListSegmentsHandler(segments),
    get: new GetSegmentHandler(segments),
    members: new ListSegmentMembersHandler(segments),
    customer: new GetCustomerSegmentationHandler(segments),
    rfm: new GetRfmOverviewHandler(segments),
  };
}

describe('segmentos: crear y editar', () => {
  it('un dinámico calcula sus miembros al crearse; un estático no', async () => {
    const t = setup();
    const dynamic = await t.create.execute(
      new CreateSegmentCommand('vip', 'dynamic', { name: 'VIP', rules: RULES }, 'u1'),
    );
    expect(dynamic.ok && dynamic.value.refresh).toEqual({ members: 1, added: 1, removed: 0 });
    expect(dynamic.ok && dynamic.value.segment.membersCount).toBe(1);
    const fixed = await t.create.execute(
      new CreateSegmentCommand('feria', 'static', { name: 'Feria' }, 'u1'),
    );
    expect(fixed.ok && fixed.value.refresh).toBeNull();
    expect(t.store.refreshed).toEqual(['s1']);
  });

  it('rechaza códigos repetidos y definiciones inválidas', async () => {
    const t = setup();
    await t.create.execute(new CreateSegmentCommand('vip', 'static', { name: 'VIP' }, 'u1'));
    const taken = await t.create.execute(new CreateSegmentCommand('VIP', 'static', { name: 'Otro' }, 'u1'));
    expect(!taken.ok && taken.error.code).toBe('segments.code_taken');
    const invalid = await t.create.execute(new CreateSegmentCommand('x', 'static', { name: 'Otro' }, 'u1'));
    expect(!invalid.ok && invalid.error.code).toBe('segments.invalid_code');
  });

  it('edita con la versión vista y recalcula si cambian las reglas', async () => {
    const t = setup();
    await t.create.execute(new CreateSegmentCommand('vip', 'dynamic', { name: 'VIP', rules: RULES }, 'u1'));
    t.store.refreshed.length = 0;

    const renamed = await t.update.execute(
      new UpdateSegmentCommand('s1', 0, { name: 'VIP 2027', rules: RULES }, true),
    );
    expect(renamed.ok && renamed.value.refresh).toBeNull();
    expect(renamed.ok && renamed.value.segment.version).toBe(1);

    const stale = await t.update.execute(
      new UpdateSegmentCommand('s1', 0, { name: 'Otro', rules: RULES }, true),
    );
    expect(!stale.ok && stale.error).toMatchObject({
      code: 'segments.version_mismatch',
      details: { currentVersion: 1 },
    });

    const rules = { match: 'any', conditions: [{ field: 'returns_count', op: 'eq', value: 0 }] };
    const ruled = await t.update.execute(
      new UpdateSegmentCommand('s1', 1, { name: 'VIP 2027', rules }, true),
    );
    expect(ruled.ok && ruled.value.refresh).not.toBeNull();
    expect(t.store.refreshed).toEqual(['s1']);

    const unchanged = await t.update.execute(
      new UpdateSegmentCommand('s1', 2, { name: 'VIP 2027', rules }, true),
    );
    expect(unchanged.ok && unchanged.value.segment.version).toBe(2);

    const invalid = await t.update.execute(new UpdateSegmentCommand('s1', 2, { name: 'V', rules }, true));
    expect(!invalid.ok && invalid.error.code).toBe('segments.invalid_segment');

    const missing = await t.update.execute(new UpdateSegmentCommand('nada', 0, { name: 'VIP' }, true));
    expect(!missing.ok && missing.error.code).toBe('segments.not_found');
  });

  it('un choque de versión al guardar es un conflicto', async () => {
    const t = setup();
    await t.create.execute(new CreateSegmentCommand('vip', 'static', { name: 'VIP' }, 'u1'));
    t.segments.conflictOnSave = true;
    const result = await t.update.execute(new UpdateSegmentCommand('s1', 0, { name: 'VIP 2' }, true));
    expect(!result.ok && result.error.code).toBe('segments.version_mismatch');
  });

  it('otros errores al guardar se propagan', async () => {
    const t = setup();
    await t.create.execute(new CreateSegmentCommand('vip', 'static', { name: 'VIP' }, 'u1'));
    t.segments.save = () => Promise.reject(new Error('BD caída'));
    await expect(
      t.update.execute(new UpdateSegmentCommand('s1', 0, { name: 'VIP 2' }, true)),
    ).rejects.toThrow('BD caída');
  });
});

describe('segmentos: miembros', () => {
  it('recalcula solo dinámicos activos', async () => {
    const t = setup();
    await t.create.execute(new CreateSegmentCommand('vip', 'dynamic', { name: 'VIP', rules: RULES }, 'u1'));
    await t.create.execute(new CreateSegmentCommand('feria', 'static', { name: 'Feria' }, 'u1'));
    expect((await t.recompute.execute(new RecomputeSegmentCommand('s1'))).ok).toBe(true);
    const fixed = await t.recompute.execute(new RecomputeSegmentCommand('s2'));
    expect(!fixed.ok && fixed.error.code).toBe('segments.not_dynamic');
    await t.update.execute(new UpdateSegmentCommand('s1', 0, { name: 'VIP', rules: RULES }, false));
    const inactive = await t.recompute.execute(new RecomputeSegmentCommand('s1'));
    expect(!inactive.ok && inactive.error.code).toBe('segments.inactive');
    const missing = await t.recompute.execute(new RecomputeSegmentCommand('nada'));
    expect(!missing.ok && missing.error.code).toBe('segments.not_found');
  });

  it('agrega por correo a un estático y quita miembros', async () => {
    const t = setup();
    await t.create.execute(new CreateSegmentCommand('feria', 'static', { name: 'Feria' }, 'u1'));
    const added = await t.add.execute(
      new AddSegmentMembersCommand('s1', [' Rosa@X.pe ', 'rosa@x.pe', 'nadie@otro.pe', ''], 'u1'),
    );
    expect(added.ok && added.value).toEqual({ added: 1, alreadyMembers: 0, notFound: ['nadie@otro.pe'] });
    const again = await t.add.execute(new AddSegmentMembersCommand('s1', ['rosa@x.pe'], 'u1'));
    expect(again.ok && again.value).toEqual({ added: 0, alreadyMembers: 1, notFound: [] });

    expect((await t.remove.execute(new RemoveSegmentMemberCommand('s1', 'rosa@x.pe'))).ok).toBe(true);
    const gone = await t.remove.execute(new RemoveSegmentMemberCommand('s1', 'rosa@x.pe'));
    expect(!gone.ok && gone.error.code).toBe('segments.member_not_found');
  });

  it('valida los correos y que el segmento sea estático', async () => {
    const t = setup();
    await t.create.execute(new CreateSegmentCommand('vip', 'dynamic', { name: 'VIP', rules: RULES }, 'u1'));
    const invalid = await t.add.execute(new AddSegmentMembersCommand('s1', ['no-es-correo'], 'u1'));
    expect(!invalid.ok && invalid.error).toMatchObject({
      code: 'segments.invalid_members',
      details: { invalid: ['no-es-correo'] },
    });
    const empty = await t.add.execute(new AddSegmentMembersCommand('s1', ['  '], 'u1'));
    expect(!empty.ok && empty.error.code).toBe('segments.invalid_members');
    const tooMany = Array.from({ length: 501 }, (_, i) => `c${i}@x.pe`);
    expect((await t.add.execute(new AddSegmentMembersCommand('s1', tooMany, 'u1'))).ok).toBe(false);
    const dynamic = await t.add.execute(new AddSegmentMembersCommand('s1', ['a@x.pe'], 'u1'));
    expect(!dynamic.ok && dynamic.error.code).toBe('segments.not_static');
    const removeDynamic = await t.remove.execute(new RemoveSegmentMemberCommand('s1', 'c1'));
    expect(!removeDynamic.ok && removeDynamic.error.code).toBe('segments.not_static');
    const missing = await t.add.execute(new AddSegmentMembersCommand('nada', ['a@x.pe'], 'u1'));
    expect(!missing.ok && missing.error.code).toBe('segments.not_found');
    const missingRemove = await t.remove.execute(new RemoveSegmentMemberCommand('nada', 'c1'));
    expect(!missingRemove.ok && missingRemove.error.code).toBe('segments.not_found');
  });
});

describe('segmentos: corrida nocturna y consultas', () => {
  it('recalcula métricas y cada dinámico activo; una falla no frena a los demás', async () => {
    const t = setup();
    await t.create.execute(new CreateSegmentCommand('aaa', 'dynamic', { name: 'AAA', rules: RULES }, 'u1'));
    await t.create.execute(new CreateSegmentCommand('bbb', 'dynamic', { name: 'BBB', rules: RULES }, 'u1'));
    await t.create.execute(new CreateSegmentCommand('ccc', 'static', { name: 'CCC' }, 'u1'));
    t.store.failOn = 's1';
    expect(await t.run.execute()).toEqual({ customers: 10, ranked: 6, segments: 1, failed: 1 });
  });

  it('previsualiza reglas válidas', async () => {
    const t = setup();
    const preview = await t.preview.execute(new PreviewSegmentRulesQuery(RULES));
    expect(preview.ok && preview.value.count).toBe(42);
    const invalid = await t.preview.execute(new PreviewSegmentRulesQuery({ match: 'all', conditions: [] }));
    expect(!invalid.ok && invalid.error.code).toBe('segments.invalid_rules');
  });

  it('lista, detalla, muestra miembros y el cliente', async () => {
    const t = setup();
    await t.create.execute(new CreateSegmentCommand('vip', 'dynamic', { name: 'VIP', rules: RULES }, 'u1'));
    const list = await t.list.execute(
      new ListSegmentsQuery({ q: null, type: 'dynamic', active: null, page: 1, pageSize: 20 }),
    );
    expect(list.total).toBe(1);
    expect((await t.get.execute(new GetSegmentQuery('s1'))).ok).toBe(true);
    const missing = await t.get.execute(new GetSegmentQuery('nada'));
    expect(!missing.ok && missing.error.code).toBe('segments.not_found');
    const members = await t.members.execute(new ListSegmentMembersQuery('s1', null, 1, 20));
    expect(members.ok && members.value.total).toBe(1);
    const noSegment = await t.members.execute(new ListSegmentMembersQuery('nada', null, 1, 20));
    expect(noSegment.ok).toBe(false);
    expect((await t.customer.execute(new GetCustomerSegmentationQuery('c1'))).ok).toBe(true);
    const noCustomer = await t.customer.execute(new GetCustomerSegmentationQuery('c9'));
    expect(!noCustomer.ok && noCustomer.error.code).toBe('segments.customer_not_found');
  });

  it('el RFM sale en el orden de la tabla, con 0 donde no hay nadie', async () => {
    const t = setup();
    const overview = await t.rfm.execute();
    expect(overview.ranked).toBe(3);
    expect(overview.segments).toHaveLength(10);
    expect(overview.segments[0]).toMatchObject({ segment: 'champions', name: 'Campeones', customers: 2 });
    expect(overview.segments.find((s) => s.segment === 'at_risk')).toMatchObject({
      customers: 0,
      totalSpentCents: 0,
    });
  });
});
