import { type DomainError, type Result } from '@commerce/kernel';

import {
  evaluateReconciliation,
  type GatewayCharge,
  type GatewayRefund,
  isIsoDate,
  limaDayWindow,
  type LocalCharge,
  type LocalRefund,
  PaymentReconciliation,
  type ReconciliationFacts,
} from './reconciliation';

const DAY = '2026-12-17';
const WINDOW = limaDayWindow(DAY);
const AT = new Date('2026-12-17T15:00:00Z');
const NOW = new Date('2026-12-18T11:00:00Z');

const gatewayCharge = (overrides: Partial<GatewayCharge> = {}): GatewayCharge => ({
  chargeId: 'chr_1',
  amountCents: 12_800,
  approved: true,
  createdAt: AT,
  paymentId: 'pay-1',
  orderNumber: '10001',
  ...overrides,
});

const localCharge = (overrides: Partial<LocalCharge> = {}): LocalCharge => ({
  paymentId: 'pay-1',
  orderNumber: 10001,
  chargeId: 'chr_1',
  amountCents: 12_800,
  status: 'paid',
  paidAt: AT,
  ...overrides,
});

const gatewayRefund = (overrides: Partial<GatewayRefund> = {}): GatewayRefund => ({
  refundId: 'ref_1',
  chargeId: 'chr_1',
  amountCents: 3_000,
  status: 'completed',
  createdAt: AT,
  ...overrides,
});

const localRefund = (overrides: Partial<LocalRefund> = {}): LocalRefund => ({
  refundId: 'refund-1',
  paymentId: 'pay-1',
  orderNumber: 10001,
  chargeId: 'chr_1',
  providerRefundId: 'ref_1',
  amountCents: 3_000,
  status: 'succeeded',
  failureMessage: null,
  createdAt: AT,
  processedAt: AT,
  ...overrides,
});

const facts = (overrides: Partial<ReconciliationFacts> = {}): ReconciliationFacts => ({
  gatewayCharges: [gatewayCharge()],
  gatewayRefunds: [gatewayRefund()],
  localCharges: [localCharge()],
  localRefunds: [localRefund()],
  ...overrides,
});

const checks = (input: ReconciliationFacts) =>
  evaluateReconciliation(input, WINDOW, NOW).map((exception) => exception.check);

function errorOf(result: Result<unknown, DomainError>): DomainError {
  if (result.ok) throw new Error('se esperaba un error');
  return result.error;
}

describe('fechas de Lima', () => {
  it('el día de Lima va de las 05:00 UTC a las 05:00 del día siguiente', () => {
    expect(WINDOW).toEqual({
      from: new Date('2026-12-17T05:00:00.000Z'),
      to: new Date('2026-12-18T05:00:00.000Z'),
    });
  });

  it('valida fechas AAAA-MM-DD reales', () => {
    expect(isIsoDate('2026-12-17')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('17/12/2026')).toBe(false);
  });
});

describe('evaluateReconciliation', () => {
  it('sin diferencias cuando todo coincide', () => {
    expect(checks(facts())).toEqual([]);
  });

  it('cargo aprobado sin pago: webhook perdido o cobro sin pedido', () => {
    const exceptions = evaluateReconciliation(
      facts({
        gatewayCharges: [
          gatewayCharge(),
          gatewayCharge({ chargeId: 'chr_2', paymentId: null, orderNumber: null }),
        ],
        localCharges: [],
        localRefunds: [],
        gatewayRefunds: [],
      }),
      WINDOW,
      NOW,
    );
    expect(exceptions).toEqual([
      expect.objectContaining({
        check: 'charge_not_recorded',
        reference: 'chr_1',
        paymentId: 'pay-1',
        message: expect.stringContaining('#10001'),
      }),
      expect.objectContaining({
        check: 'charge_not_recorded',
        reference: 'chr_2',
        paymentId: null,
        message: 'Cargo aprobado en Culqi sin pago en la tienda',
      }),
    ]);
  });

  it('cargo aprobado con el pago sin aplicar y por otro monto', () => {
    const exceptions = evaluateReconciliation(
      facts({ localCharges: [localCharge({ status: 'pending', paidAt: null, amountCents: 12_000 })] }),
      WINDOW,
      NOW,
    );
    expect(exceptions.map((exception) => exception.check)).toEqual([
      'charge_not_applied',
      'charge_amount_mismatch',
    ]);
    expect(exceptions[1]).toMatchObject({ reference: '#10001', amountCents: 800 });
  });

  it('no mira cargos rechazados ni de otro día', () => {
    expect(
      checks(
        facts({
          gatewayCharges: [
            gatewayCharge({ approved: false }),
            gatewayCharge({ chargeId: 'chr_9', createdAt: new Date('2026-12-16T12:00:00Z') }),
          ],
          localCharges: [localCharge({ status: 'failed', paidAt: null })],
          gatewayRefunds: [],
          localRefunds: [],
        }),
      ),
    ).toEqual([]);
  });

  it('pago cobrado que Culqi no lista o informa como no aprobado', () => {
    expect(checks(facts({ gatewayCharges: [], gatewayRefunds: [], localRefunds: [] }))).toEqual([
      'charge_missing_in_gateway',
    ]);
    const [exception] = evaluateReconciliation(
      facts({ gatewayCharges: [gatewayCharge({ approved: false })], gatewayRefunds: [], localRefunds: [] }),
      WINDOW,
      NOW,
    );
    expect(exception).toMatchObject({
      check: 'charge_missing_in_gateway',
      message: 'Pago cobrado en la tienda que Culqi informa como no aprobado',
    });
    // Cobrado otro día: no es de este reporte.
    expect(
      checks(
        facts({
          gatewayCharges: [],
          gatewayRefunds: [],
          localRefunds: [],
          localCharges: [localCharge({ paidAt: new Date('2026-12-18T06:00:00Z') })],
        }),
      ),
    ).toEqual([]);
  });

  it('devolución en Culqi sin registrar, con o sin pago conocido', () => {
    const exceptions = evaluateReconciliation(
      facts({
        localRefunds: [],
        gatewayRefunds: [gatewayRefund(), gatewayRefund({ refundId: 'ref_2', chargeId: 'chr_x' })],
      }),
      WINDOW,
      NOW,
    );
    expect(exceptions).toEqual([
      expect.objectContaining({
        check: 'refund_not_recorded',
        paymentId: 'pay-1',
        message: expect.stringContaining('#10001'),
      }),
      expect.objectContaining({
        check: 'refund_not_recorded',
        paymentId: null,
        message: expect.stringContaining('chr_x'),
      }),
    ]);
  });

  it('devolución por otro monto o sin confirmar en la tienda', () => {
    expect(
      checks(
        facts({
          localRefunds: [localRefund({ amountCents: 2_000, status: 'processing', processedAt: null })],
        }),
      ),
    ).toEqual(['refund_amount_mismatch', 'refund_status_mismatch', 'refund_stuck']);
  });

  it('una devolución pendiente en Culqi o rechazada no es diferencia de estado', () => {
    expect(
      checks(
        facts({
          gatewayRefunds: [gatewayRefund({ status: 'pending' })],
          localRefunds: [
            localRefund({
              status: 'processing',
              processedAt: null,
              createdAt: new Date(NOW.getTime() - 60_000),
            }),
          ],
        }),
      ),
    ).toEqual([]);
    // Rechazada en Culqi: no cuenta como devuelta y la confirmada en la tienda queda sin respaldo.
    expect(checks(facts({ gatewayRefunds: [gatewayRefund({ status: 'rejected' })] }))).toEqual([
      'refund_missing_in_gateway',
    ]);
  });

  it('devolución confirmada en la tienda que Culqi no lista', () => {
    expect(checks(facts({ gatewayRefunds: [] }))).toEqual(['refund_missing_in_gateway']);
  });

  it('devoluciones fallidas del día (también las automáticas de cobros duplicados)', () => {
    const exceptions = evaluateReconciliation(
      facts({
        gatewayRefunds: [],
        localRefunds: [
          localRefund({
            status: 'failed',
            providerRefundId: null,
            processedAt: null,
            failureMessage: 'Saldo insuficiente',
          }),
          localRefund({ refundId: 'refund-2', status: 'failed', providerRefundId: null, processedAt: null }),
          localRefund({
            refundId: 'refund-3',
            status: 'failed',
            providerRefundId: null,
            processedAt: null,
            createdAt: new Date('2026-12-16T12:00:00Z'),
          }),
        ],
      }),
      WINDOW,
      NOW,
    );
    expect(exceptions.map((exception) => exception.message)).toEqual([
      'Devolución de S/ 30.00 fallida: Saldo insuficiente',
      'Devolución de S/ 30.00 fallida',
    ]);
  });
});

describe('PaymentReconciliation', () => {
  it('calcula el resumen y el estado', () => {
    const clean = PaymentReconciliation.compute(DAY, facts(), NOW).snapshot();
    expect(clean).toMatchObject({
      date: DAY,
      status: 'clean',
      runs: 1,
      version: 0,
      review: null,
      summary: {
        gatewayCharges: 1,
        gatewayChargesCents: 12_800,
        localCharges: 1,
        localChargesCents: 12_800,
        gatewayRefunds: 1,
        gatewayRefundsCents: 3_000,
        localRefunds: 1,
        localRefundsCents: 3_000,
        exceptionsByCheck: {},
      },
    });
    const dirty = PaymentReconciliation.compute(
      DAY,
      facts({
        gatewayRefunds: [],
        localRefunds: [localRefund(), localRefund({ refundId: 'r2', providerRefundId: 'ref_2' })],
      }),
      NOW,
    ).snapshot();
    expect(dirty.status).toBe('exceptions');
    expect(dirty.summary.exceptionsByCheck).toEqual({ refund_missing_in_gateway: 2 });
  });

  it('se recalcula hasta revisarse', () => {
    const reconciliation = PaymentReconciliation.compute(DAY, facts({ localCharges: [] }), NOW);
    expect(reconciliation.snapshot().status).toBe('exceptions');
    const later = new Date(NOW.getTime() + 60_000);
    expect(reconciliation.recompute(facts(), later).ok).toBe(true);
    expect(reconciliation.snapshot()).toMatchObject({
      status: 'clean',
      runs: 2,
      version: 1,
      lastRunAt: later,
    });
    expect(reconciliation.date).toBe(DAY);
    expect(reconciliation.version).toBe(1);
  });

  it('revisar exige un día terminado y, con diferencias, una explicación', () => {
    const reconciliation = PaymentReconciliation.compute(DAY, facts({ localCharges: [] }), NOW);
    expect(
      errorOf(
        reconciliation.review({ staffId: 'staff-1', notes: null, now: new Date('2026-12-17T20:00:00Z') }),
      ).code,
    ).toBe('payments.reconciliation_day_not_over');
    expect(errorOf(reconciliation.review({ staffId: 'staff-1', notes: '  corto  ', now: NOW })).code).toBe(
      'payments.reconciliation_notes_required',
    );
    expect(
      errorOf(reconciliation.review({ staffId: 'staff-1', notes: 'x'.repeat(501), now: NOW })).code,
    ).toBe('payments.invalid_reconciliation_notes');
    expect(
      reconciliation.review({ staffId: 'staff-1', notes: '  Sincronizado el pago de #10001  ', now: NOW }).ok,
    ).toBe(true);
    expect(reconciliation.snapshot()).toMatchObject({
      status: 'reviewed',
      version: 1,
      review: { staffId: 'staff-1', notes: 'Sincronizado el pago de #10001', at: NOW },
    });
    expect(errorOf(reconciliation.review({ staffId: 'staff-1', notes: null, now: NOW })).code).toBe(
      'payments.reconciliation_reviewed',
    );
    expect(errorOf(reconciliation.recompute(facts(), NOW)).code).toBe('payments.reconciliation_reviewed');
  });

  it('un día limpio se revisa sin explicación', () => {
    const reconciliation = PaymentReconciliation.compute(DAY, facts(), NOW);
    expect(reconciliation.review({ staffId: 'staff-1', notes: '   ', now: NOW }).ok).toBe(true);
    expect(reconciliation.snapshot().review).toEqual({ staffId: 'staff-1', notes: null, at: NOW });
    expect(PaymentReconciliation.rehydrate(reconciliation.snapshot()).snapshot()).toEqual(
      reconciliation.snapshot(),
    );
  });
});
