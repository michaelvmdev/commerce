import { type IntegrationEvent } from '@commerce/contracts';
import { FixedClock } from '@commerce/kernel';
import {
  type BackgroundTasks,
  DEFAULT_RELAY_POLICY,
  type DeliveryOutcome,
  type EventDelivery,
  type OutboxFailure,
  OutboxRelay,
  type OutboxStore,
  type PendingOutboxEvent,
  RelayTrigger,
  retryDelaySeconds,
} from './outbox-relay';

const NOW = new Date('2026-12-13T15:00:00Z');
const PRODUCT_ID = '0193a1b2-c3d4-7e5f-8a6b-0000000000aa';
const VARIANT_ID = '0193a1b2-c3d4-7e5f-8a6b-0000000000bb';

function productCreated(id: string, overrides: Partial<PendingOutboxEvent> = {}): PendingOutboxEvent {
  return {
    id,
    eventType: 'ProductCreated',
    eventVersion: 1,
    occurredAt: new Date('2026-12-13T14:59:00Z'),
    correlationId: null,
    attempts: 0,
    payload: {
      productId: PRODUCT_ID,
      name: 'Polo básico',
      kind: 'simple',
      status: 'active',
      version: 0,
      variants: [
        {
          variantId: VARIANT_ID,
          sku: 'POLO-001',
          name: 'Polo básico',
          optionValues: {},
          taxCategory: 'gravado',
          isSellable: true,
          weightGrams: 200,
          status: 'active',
        },
      ],
    },
    ...overrides,
  };
}

class InMemoryOutboxStore implements OutboxStore {
  readonly published = new Map<string, Date>();
  readonly failures = new Map<string, OutboxFailure>();
  readonly claims: { limit: number; now: Date; leaseUntil: Date; maxAttempts: number }[] = [];

  constructor(private pending: PendingOutboxEvent[]) {}

  async claimDue(
    limit: number,
    now: Date,
    leaseUntil: Date,
    maxAttempts: number,
  ): Promise<PendingOutboxEvent[]> {
    this.claims.push({ limit, now, leaseUntil, maxAttempts });
    const batch = this.pending.slice(0, limit);
    this.pending = this.pending.slice(limit);
    return batch;
  }

  async markPublished(id: string, at: Date): Promise<void> {
    this.published.set(id, at);
  }

  async markFailed(id: string, failure: OutboxFailure): Promise<void> {
    this.failures.set(id, failure);
  }

  add(...events: PendingOutboxEvent[]): void {
    this.pending.push(...events);
  }
}

class ScriptedDelivery implements EventDelivery {
  readonly delivered: IntegrationEvent[] = [];

  constructor(
    private readonly outcome: (event: IntegrationEvent) => DeliveryOutcome = () => ({ ok: true }),
    private readonly onDeliver: () => void = () => undefined,
  ) {}

  async deliver(event: IntegrationEvent): Promise<DeliveryOutcome> {
    this.delivered.push(event);
    this.onDeliver();
    return this.outcome(event);
  }
}

describe('retryDelaySeconds', () => {
  it('crece exponencialmente desde 30 s y se detiene en 1 h', () => {
    expect([0, 1, 2, 3, 4].map((attempts) => retryDelaySeconds(attempts))).toEqual([30, 30, 60, 120, 240]);
    expect(retryDelaySeconds(8)).toBe(3600);
    expect(retryDelaySeconds(30)).toBe(3600);
  });
});

describe('OutboxRelay', () => {
  it('arma el sobre (productor, fecha ISO, correlación), lo entrega y lo marca publicado', async () => {
    const clock = new FixedClock(NOW);
    const store = new InMemoryOutboxStore([
      productCreated('0193a1b2-c3d4-7e5f-8a6b-000000000001', { correlationId: 'req-123' }),
      productCreated('0193a1b2-c3d4-7e5f-8a6b-000000000002'),
    ]);
    const delivery = new ScriptedDelivery();

    const report = await new OutboxRelay(store, delivery, clock, 'erp').runOnce();

    expect(report).toEqual({ claimed: 2, published: 2, failed: 0, parked: 0 });
    expect(store.claims).toEqual([
      {
        limit: DEFAULT_RELAY_POLICY.batchSize,
        now: NOW,
        leaseUntil: new Date(NOW.getTime() + 120_000),
        maxAttempts: DEFAULT_RELAY_POLICY.maxAttempts,
      },
    ]);
    expect(delivery.delivered[0]).toEqual(
      expect.objectContaining({
        eventId: '0193a1b2-c3d4-7e5f-8a6b-000000000001',
        eventType: 'ProductCreated',
        producer: 'erp',
        occurredAt: '2026-12-13T14:59:00.000Z',
        correlationId: 'req-123',
      }),
    );
    expect(delivery.delivered[1]).not.toHaveProperty('correlationId');
    expect([...store.published.keys()]).toHaveLength(2);
    expect(store.failures.size).toBe(0);
  });

  it('si la entrega falla, agenda el reintento con espera creciente', async () => {
    const clock = new FixedClock(NOW);
    const store = new InMemoryOutboxStore([
      productCreated('0193a1b2-c3d4-7e5f-8a6b-000000000003', { attempts: 2 }),
    ]);
    const delivery = new ScriptedDelivery(() => ({ ok: false, error: 'HTTP 503: ' + 'x'.repeat(3000) }));

    const report = await new OutboxRelay(store, delivery, clock, 'erp').runOnce();

    expect(report).toEqual({ claimed: 1, published: 0, failed: 1, parked: 0 });
    const failure = store.failures.get('0193a1b2-c3d4-7e5f-8a6b-000000000003')!;
    expect(failure.attempts).toBe(3);
    expect(failure.nextAttemptAt).toEqual(new Date(NOW.getTime() + 120_000));
    expect(failure.error).toHaveLength(2000);
  });

  it('estaciona el evento al agotar los intentos', async () => {
    const store = new InMemoryOutboxStore([
      productCreated('0193a1b2-c3d4-7e5f-8a6b-000000000004', { attempts: 9 }),
    ]);
    const delivery = new ScriptedDelivery(() => ({ ok: false, error: 'timeout' }));

    const report = await new OutboxRelay(store, delivery, new FixedClock(NOW), 'erp').runOnce();

    expect(report).toEqual({ claimed: 1, published: 0, failed: 0, parked: 1 });
    expect(store.failures.get('0193a1b2-c3d4-7e5f-8a6b-000000000004')!.attempts).toBe(10);
  });

  it('no entrega eventos inválidos o desconocidos: los estaciona con el detalle', async () => {
    const store = new InMemoryOutboxStore([
      productCreated('0193a1b2-c3d4-7e5f-8a6b-000000000005', { payload: { productId: 'no-uuid' } }),
      productCreated('0193a1b2-c3d4-7e5f-8a6b-000000000006', { eventType: 'Desconocido' }),
    ]);
    const delivery = new ScriptedDelivery();

    const report = await new OutboxRelay(store, delivery, new FixedClock(NOW), 'erp').runOnce();

    expect(report).toEqual({ claimed: 2, published: 0, failed: 0, parked: 2 });
    expect(delivery.delivered).toHaveLength(0);
    const invalid = store.failures.get('0193a1b2-c3d4-7e5f-8a6b-000000000005')!;
    expect(invalid.attempts).toBe(DEFAULT_RELAY_POLICY.maxAttempts);
    expect(invalid.error).toMatch(/^invalid_event: payload\.productId/);
    expect(store.failures.get('0193a1b2-c3d4-7e5f-8a6b-000000000006')!.error).toMatch(/Desconocido@1/);
  });

  it('respeta el presupuesto de tiempo: lo no enviado queda para cuando venza el lease', async () => {
    const clock = new FixedClock(NOW);
    const store = new InMemoryOutboxStore([
      productCreated('0193a1b2-c3d4-7e5f-8a6b-000000000007'),
      productCreated('0193a1b2-c3d4-7e5f-8a6b-000000000008'),
    ]);
    const delivery = new ScriptedDelivery(undefined, () => clock.advanceMs(46_000));

    const report = await new OutboxRelay(store, delivery, clock, 'erp').runOnce();

    expect(report).toEqual({ claimed: 2, published: 1, failed: 0, parked: 0 });
    expect(delivery.delivered).toHaveLength(1);
  });
});

describe('RelayTrigger', () => {
  class ManualBackground implements BackgroundTasks {
    readonly tasks: Promise<unknown>[] = [];
    run(task: Promise<unknown>): void {
      this.tasks.push(task);
    }
  }

  it('ejecuta el relay en segundo plano y agrupa los disparos concurrentes en UNA ejecución extra', async () => {
    const store = new InMemoryOutboxStore([productCreated('0193a1b2-c3d4-7e5f-8a6b-000000000009')]);
    const background = new ManualBackground();
    const relay = new OutboxRelay(store, new ScriptedDelivery(), new FixedClock(NOW), 'erp');
    const runOnce = jest.spyOn(relay, 'runOnce');
    const trigger = new RelayTrigger(relay, background, () => undefined);

    trigger.trigger();
    trigger.trigger();
    trigger.trigger();
    expect(background.tasks).toHaveLength(1);
    await Promise.all(background.tasks);
    expect(runOnce).toHaveBeenCalledTimes(2);

    store.add(productCreated('0193a1b2-c3d4-7e5f-8a6b-00000000000a'));
    trigger.trigger();
    expect(background.tasks).toHaveLength(2);
    await Promise.all(background.tasks);
    expect(store.published.size).toBe(2);
  });

  it('informa los errores sin romper la request y permite volver a disparar', async () => {
    const background = new ManualBackground();
    const relay = new OutboxRelay(
      new InMemoryOutboxStore([]),
      new ScriptedDelivery(),
      new FixedClock(NOW),
      'erp',
    );
    jest.spyOn(relay, 'runOnce').mockRejectedValueOnce(new Error('BD caída'));
    const errors: unknown[] = [];
    const trigger = new RelayTrigger(relay, background, (error) => errors.push(error));

    trigger.trigger();
    await Promise.all(background.tasks);
    expect(errors).toEqual([new Error('BD caída')]);

    trigger.trigger();
    await Promise.all(background.tasks);
    expect(background.tasks).toHaveLength(2);
    expect(errors).toHaveLength(1);
  });
});
