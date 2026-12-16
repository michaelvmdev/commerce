import {
  approvalRequestedV1,
  approvalWithdrawnV1,
  createIntegrationEvent,
  type IntegrationEvent,
} from '@commerce/contracts';
import { DomainError, err, ok } from '@commerce/kernel';
import { type EcommerceEventHandler } from '../../../shared/application/ecommerce-events';
import { ReceiveEcommerceEvent } from './receive-ecommerce-event';

const NOW = '2026-12-17T15:00:00.000Z';
const USER = { userId: '0193a1b2-c3d4-7e5f-8a6b-000000000201', name: 'Mía' };

const requested = () =>
  createIntegrationEvent(
    approvalRequestedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-000000000001', occurredAt: NOW },
    {
      requestId: '0193a1b2-c3d4-7e5f-8a6b-000000000101',
      documentType: 'ecommerce_promotion',
      documentId: 'promo-1',
      documentVersion: 1,
      requestedBy: USER,
      title: 'Promo',
      summary: [],
      facts: { amountCents: null, currency: 'PEN', discountPercent: 50 },
      requestedAt: NOW,
    },
  );

const withdrawn = () =>
  createIntegrationEvent(
    approvalWithdrawnV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-000000000002', occurredAt: NOW },
    {
      requestId: '0193a1b2-c3d4-7e5f-8a6b-000000000101',
      documentType: 'ecommerce_promotion',
      documentId: 'promo-1',
      withdrawnBy: USER,
      reason: null,
      withdrawnAt: NOW,
    },
  );

class FakeHandler implements EcommerceEventHandler {
  readonly handled: IntegrationEvent[] = [];
  readonly eventTypes = ['ApprovalRequested'] as const;

  async handle(event: IntegrationEvent) {
    this.handled.push(event);
    return event.payload && 'facts' in event.payload && event.payload.facts.discountPercent === 99
      ? err(DomainError.conflict('approvals.later', 'Aún no'))
      : ok('applied' as const);
  }
}

describe('ReceiveEcommerceEvent', () => {
  const approvals = new FakeHandler();
  const receive = new ReceiveEcommerceEvent([approvals]);

  it('valida el contrato y entrega el evento a su consumidor', async () => {
    const event = requested();
    const result = await receive.execute(JSON.parse(JSON.stringify(event)));
    expect(result).toEqual({
      ok: true,
      value: { eventId: event.eventId, eventType: 'ApprovalRequested', outcome: 'applied' },
    });
    expect(approvals.handled.at(-1)).toEqual(event);
  });

  it('propaga el error del consumidor (el e-commerce reintentará)', async () => {
    const event = requested();
    const later = {
      ...event,
      payload: { ...event.payload, facts: { ...event.payload.facts, discountPercent: 99 } },
    };
    await expect(receive.execute(later)).resolves.toMatchObject({
      ok: false,
      error: { kind: 'conflict', code: 'approvals.later' },
    });
  });

  it('rechaza eventos inválidos, desconocidos o sin consumidor', async () => {
    const invalid = await receive.execute({ ...requested(), payload: { requestId: 'x' } });
    expect(invalid).toMatchObject({ ok: false, error: { code: 'integration.invalid_event' } });
    const unknown = await receive.execute({ eventType: 'Inventado', eventVersion: 1 });
    expect(unknown).toMatchObject({ ok: false, error: { details: { reason: 'unknown_event' } } });
    await expect(receive.execute(withdrawn())).resolves.toMatchObject({
      ok: false,
      error: { code: 'integration.unsupported_event', details: { eventType: 'ApprovalWithdrawn' } },
    });
  });
});
