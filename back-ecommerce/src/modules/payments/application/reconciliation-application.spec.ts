import { ConcurrencyConflictError, type DomainError, FixedClock, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import {
  type DayWindow,
  type GatewayCharge,
  type GatewayRefund,
  type LocalCharge,
  type LocalRefund,
  PaymentReconciliation,
  type PaymentReconciliationProps,
} from '../domain/reconciliation';
import {
  type PaymentGateway,
  type PaymentReconciliationRepository,
  type ReconciliationListFilter,
  type ReconciliationSource,
} from './ports';
import {
  GetPaymentReconciliationHandler,
  GetPaymentReconciliationQuery,
  ListPaymentReconciliationsHandler,
  ListPaymentReconciliationsQuery,
  previousDate,
  ReviewPaymentReconciliationCommand,
  ReviewPaymentReconciliationHandler,
  RunPaymentReconciliationCommand,
  RunPaymentReconciliationHandler,
} from './reconciliation-commands';

const NOW = new Date('2026-12-18T11:00:00Z'); // 06:00 en Lima
const AT = new Date('2026-12-17T15:00:00Z');

class FakeGateway implements Pick<PaymentGateway, 'listCharges' | 'listRefunds'> {
  charges: GatewayCharge[] = [];
  refunds: GatewayRefund[] = [];
  failure: Error | null = null;
  readonly windows: DayWindow[] = [];

  listCharges(window: DayWindow): Promise<GatewayCharge[]> {
    this.windows.push(window);
    return this.failure === null ? Promise.resolve(this.charges) : Promise.reject(this.failure);
  }
  listRefunds(): Promise<GatewayRefund[]> {
    return Promise.resolve(this.refunds);
  }
}

class FakeSource implements ReconciliationSource {
  charges: LocalCharge[] = [];
  refunds: LocalRefund[] = [];
  readonly requests: { chargeIds: readonly string[]; providerRefundIds: readonly string[] }[] = [];

  localFacts(input: {
    window: DayWindow;
    chargeIds: readonly string[];
    providerRefundIds: readonly string[];
  }): Promise<{ localCharges: LocalCharge[]; localRefunds: LocalRefund[] }> {
    this.requests.push({ chargeIds: input.chargeIds, providerRefundIds: input.providerRefundIds });
    return Promise.resolve({ localCharges: this.charges, localRefunds: this.refunds });
  }
}

class InMemoryReconciliations implements PaymentReconciliationRepository {
  readonly rows = new Map<IsoDate, PaymentReconciliationProps>();
  saveError: Error | null = null;

  find(date: IsoDate): Promise<PaymentReconciliation | null> {
    const row = this.rows.get(date);
    return Promise.resolve(row === undefined ? null : PaymentReconciliation.rehydrate(row));
  }
  save(reconciliation: PaymentReconciliation, expectedVersion: number | null): Promise<void> {
    if (this.saveError !== null) {
      const error = this.saveError;
      this.saveError = null;
      return Promise.reject(error);
    }
    const current = this.rows.get(reconciliation.date);
    if ((current?.version ?? null) !== expectedVersion) {
      return Promise.reject(new ConcurrencyConflictError('PaymentReconciliation', reconciliation.date));
    }
    this.rows.set(reconciliation.date, reconciliation.snapshot());
    return Promise.resolve();
  }
  list(filter: ReconciliationListFilter): Promise<{ items: PaymentReconciliationProps[]; total: number }> {
    const items = [...this.rows.values()].filter(
      (row) => filter.status === null || row.status === filter.status,
    );
    return Promise.resolve({ items, total: items.length });
  }
}

function setup() {
  const gateway = new FakeGateway();
  const source = new FakeSource();
  const reconciliations = new InMemoryReconciliations();
  const clock = new FixedClock(NOW);
  return {
    gateway,
    source,
    reconciliations,
    run: new RunPaymentReconciliationHandler(
      gateway as unknown as PaymentGateway,
      source,
      reconciliations,
      clock,
    ),
    review: new ReviewPaymentReconciliationHandler(reconciliations, clock),
    list: new ListPaymentReconciliationsHandler(reconciliations),
    get: new GetPaymentReconciliationHandler(reconciliations),
  };
}

function value<T>(result: Result<T, DomainError>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

function errorOf(result: Result<unknown, DomainError>): DomainError {
  if (result.ok) throw new Error('se esperaba un error');
  return result.error;
}

const charge: GatewayCharge = {
  chargeId: 'chr_1',
  amountCents: 12_800,
  approved: true,
  createdAt: AT,
  paymentId: 'pay-1',
  orderNumber: '10001',
};
const local: LocalCharge = {
  paymentId: 'pay-1',
  orderNumber: 10001,
  chargeId: 'chr_1',
  amountCents: 12_800,
  status: 'paid',
  paidAt: AT,
};

describe('previousDate', () => {
  it('cruza meses y años', () => {
    expect(previousDate('2027-01-01')).toBe('2026-12-31');
    expect(previousDate('2026-03-01')).toBe('2026-02-28');
  });
});

describe('correr la conciliación', () => {
  it('por defecto concilia ayer en Lima con los ids que listó Culqi', async () => {
    const { run, gateway, source } = setup();
    gateway.charges = [charge];
    gateway.refunds = [
      { refundId: 'ref_1', chargeId: 'chr_1', amountCents: 100, status: 'rejected', createdAt: AT },
    ];
    source.charges = [local];
    const result = value(await run.execute(new RunPaymentReconciliationCommand(null)));
    expect(result).toMatchObject({ date: '2026-12-17', status: 'clean', runs: 1, version: 0 });
    expect(gateway.windows[0]).toEqual({
      from: new Date('2026-12-17T05:00:00.000Z'),
      to: new Date('2026-12-18T05:00:00.000Z'),
    });
    expect(source.requests).toEqual([{ chargeIds: ['chr_1'], providerRefundIds: ['ref_1'] }]);
  });

  it('volver a correr recalcula: lo sincronizado deja de ser diferencia', async () => {
    const { run, gateway, source } = setup();
    gateway.charges = [charge];
    const first = value(await run.execute(new RunPaymentReconciliationCommand('2026-12-17')));
    expect(first).toMatchObject({
      status: 'exceptions',
      exceptions: [expect.objectContaining({ check: 'charge_not_recorded' })],
    });
    source.charges = [local];
    const second = value(await run.execute(new RunPaymentReconciliationCommand('2026-12-17')));
    expect(second).toMatchObject({ status: 'clean', runs: 2, version: 1, exceptions: [] });
  });

  it('acepta hoy (parcial) pero no fechas futuras ni inválidas', async () => {
    const { run } = setup();
    expect(value(await run.execute(new RunPaymentReconciliationCommand('2026-12-18'))).date).toBe(
      '2026-12-18',
    );
    for (const date of ['2026-12-19', '2026-13-01']) {
      expect(errorOf(await run.execute(new RunPaymentReconciliationCommand(date))).code).toBe(
        'payments.invalid_reconciliation_date',
      );
    }
  });

  it('sin respuesta de Culqi no guarda nada', async () => {
    const { run, gateway, reconciliations } = setup();
    gateway.failure = new Error('timeout');
    const error = errorOf(await run.execute(new RunPaymentReconciliationCommand(null)));
    expect(error).toMatchObject({
      code: 'payments.reconciliation_gateway_unavailable',
      details: { reason: 'timeout' },
    });
    gateway.failure = 'caído' as unknown as Error;
    expect(errorOf(await run.execute(new RunPaymentReconciliationCommand(null))).details).toEqual({
      reason: 'caído',
    });
    expect(reconciliations.rows.size).toBe(0);
  });

  it('revisada ya no se recalcula; dos corridas a la vez chocan', async () => {
    const { run, review, reconciliations } = setup();
    value(await run.execute(new RunPaymentReconciliationCommand(null)));
    value(await review.execute(new ReviewPaymentReconciliationCommand('2026-12-17', 'staff-1', null, 0)));
    expect(errorOf(await run.execute(new RunPaymentReconciliationCommand(null))).code).toBe(
      'payments.reconciliation_reviewed',
    );
    reconciliations.saveError = new ConcurrencyConflictError('PaymentReconciliation', '2026-12-16');
    expect(errorOf(await run.execute(new RunPaymentReconciliationCommand('2026-12-16'))).code).toBe(
      'payments.reconciliation_in_progress',
    );
    reconciliations.saveError = new Error('BD caída');
    await expect(run.execute(new RunPaymentReconciliationCommand('2026-12-16'))).rejects.toThrow('BD caída');
  });
});

describe('revisar la conciliación', () => {
  it('con diferencias exige explicación y guarda quién revisó', async () => {
    const { run, review, gateway } = setup();
    gateway.charges = [charge];
    value(await run.execute(new RunPaymentReconciliationCommand(null)));
    expect(
      errorOf(await review.execute(new ReviewPaymentReconciliationCommand('2026-12-17', 'staff-1', null, 0)))
        .code,
    ).toBe('payments.reconciliation_notes_required');
    const reviewed = value(
      await review.execute(
        new ReviewPaymentReconciliationCommand(
          '2026-12-17',
          'staff-1',
          'Cobro sin pedido devuelto en Culqi',
          0,
        ),
      ),
    );
    expect(reviewed).toMatchObject({
      status: 'reviewed',
      version: 1,
      review: { staffId: 'staff-1', at: NOW },
    });
  });

  it('inexistente, con otra versión o cambiada mientras tanto', async () => {
    const { run, review, reconciliations } = setup();
    for (const date of ['2026-12-17', 'ayer']) {
      expect(
        errorOf(await review.execute(new ReviewPaymentReconciliationCommand(date, 's', null, 0))).code,
      ).toBe('payments.reconciliation_not_found');
    }
    value(await run.execute(new RunPaymentReconciliationCommand(null)));
    expect(
      errorOf(await review.execute(new ReviewPaymentReconciliationCommand('2026-12-17', 's', null, 3))),
    ).toMatchObject({ code: 'payments.reconciliation_version_mismatch', details: { currentVersion: 0 } });
    reconciliations.saveError = new ConcurrencyConflictError('PaymentReconciliation', '2026-12-17');
    expect(
      errorOf(await review.execute(new ReviewPaymentReconciliationCommand('2026-12-17', 's', null, 0))).code,
    ).toBe('payments.reconciliation_version_mismatch');
    reconciliations.saveError = new Error('BD caída');
    await expect(
      review.execute(new ReviewPaymentReconciliationCommand('2026-12-17', 's', null, 0)),
    ).rejects.toThrow('BD caída');
  });
});

describe('consultas', () => {
  it('lista y obtiene por fecha', async () => {
    const { run, list, get } = setup();
    value(await run.execute(new RunPaymentReconciliationCommand(null)));
    const filter = { from: null, to: null, status: null, page: 1, pageSize: 31 };
    expect((await list.execute(new ListPaymentReconciliationsQuery(filter))).total).toBe(1);
    expect(value(await get.execute(new GetPaymentReconciliationQuery('2026-12-17'))).status).toBe('clean');
    for (const date of ['2026-12-16', 'nada']) {
      expect(errorOf(await get.execute(new GetPaymentReconciliationQuery(date))).code).toBe(
        'payments.reconciliation_not_found',
      );
    }
  });
});
