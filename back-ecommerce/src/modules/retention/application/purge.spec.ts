import { FixedClock } from '@commerce/kernel';
import { ECOMMERCE_RETENTION_RULES, type RetentionRule, type RetentionRun } from '../domain/retention-policy';
import {
  PurgeRetainedDataCommand,
  PurgeRetainedDataHandler,
  type RetentionAuditLog,
  type RetentionStore,
} from './purge';

type Code = Parameters<RetentionStore['apply']>[0];

class FakeStore implements RetentionStore {
  readonly calls: { code: Code; cutoff: Date; limit: number }[] = [];
  constructor(private readonly pending: Partial<Record<Code, number>>) {}

  apply(code: Code, cutoff: Date, limit: number): Promise<number> {
    this.calls.push({ code, cutoff, limit });
    const left = this.pending[code] ?? 0;
    const touched = Math.min(left, limit);
    this.pending[code] = left - touched;
    return Promise.resolve(touched);
  }
}

class FakeAudit implements RetentionAuditLog {
  readonly runs: RetentionRun[] = [];
  record(run: RetentionRun): Promise<void> {
    this.runs.push(run);
    return Promise.resolve();
  }
}

const rule = (code: Code, keepDays: number): RetentionRule<Code> => ({
  code,
  action: 'delete',
  keepDays,
  description: 'regla de prueba',
});

describe('PurgeRetainedDataHandler', () => {
  const now = new Date('2026-12-17T08:00:00Z');

  function setup(pending: Partial<Record<Code, number>>) {
    const store = new FakeStore(pending);
    const audit = new FakeAudit();
    const handler = new PurgeRetainedDataHandler(store, audit, new FixedClock(now), { next: () => 'run-1' });
    return { store, audit, handler };
  }

  it('aplica cada regla por lotes hasta vaciarla y registra la corrida', async () => {
    const { store, audit, handler } = setup({ outbox_published: 25, processed_events: 3 });
    const run = await handler.execute(
      new PurgeRetainedDataCommand([rule('outbox_published', 30), rule('processed_events', 90)], {
        batchSize: 10,
        maxBatchesPerRule: 5,
      }),
    );

    expect(store.calls.map((c) => c.code)).toEqual([
      'outbox_published',
      'outbox_published',
      'outbox_published',
      'processed_events',
    ]);
    expect(store.calls[0]).toEqual({
      code: 'outbox_published',
      cutoff: new Date('2026-11-17T08:00:00Z'),
      limit: 10,
    });
    expect(run).toEqual({
      id: 'run-1',
      startedAt: now.toISOString(),
      finishedAt: now.toISOString(),
      affected: 28,
      complete: true,
      rules: [
        {
          code: 'outbox_published',
          action: 'delete',
          cutoff: '2026-11-17T08:00:00.000Z',
          affected: 25,
          complete: true,
        },
        {
          code: 'processed_events',
          action: 'delete',
          cutoff: '2026-09-18T08:00:00.000Z',
          affected: 3,
          complete: true,
        },
      ],
    });
    expect(audit.runs).toEqual([run]);
  });

  it('se detiene en el tope de la corrida y deja el resto para la siguiente', async () => {
    const { store, handler } = setup({ outbox_published: 100 });
    const run = await handler.execute(
      new PurgeRetainedDataCommand([rule('outbox_published', 30)], { batchSize: 10, maxBatchesPerRule: 2 }),
    );
    expect(store.calls).toHaveLength(2);
    expect(run.affected).toBe(20);
    expect(run.complete).toBe(false);
    expect(run.rules[0]!.complete).toBe(false);
  });

  it('registra la corrida aunque no haya nada que purgar', async () => {
    const { audit, handler } = setup({});
    const run = await handler.execute(new PurgeRetainedDataCommand());
    expect(run.affected).toBe(0);
    expect(run.complete).toBe(true);
    expect(run.rules.map((r) => r.code)).toEqual(ECOMMERCE_RETENTION_RULES.map((r) => r.code));
    expect(audit.runs).toHaveLength(1);
  });
});
