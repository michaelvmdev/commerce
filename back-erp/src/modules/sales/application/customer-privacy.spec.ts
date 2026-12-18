import { createIntegrationEvent, customerAnonymizedV1, complaintUpdatedV1 } from '@commerce/contracts';
import { CustomerPrivacyEvents, type SalesAnonymizationResult, type SalesPrivacy } from './customer-privacy';

const ORDER = '01890a5d-ac96-774b-bcce-b302099a0002';
const meta = {
  eventId: '01890a5d-ac96-774b-bcce-b302099a0009',
  occurredAt: new Date('2026-12-17T15:00:00Z'),
};

class FakePrivacy implements SalesPrivacy {
  calls: Parameters<SalesPrivacy['anonymize']>[0][] = [];
  constructor(private readonly result: SalesAnonymizationResult) {}
  async anonymize(input: Parameters<SalesPrivacy['anonymize']>[0]) {
    this.calls.push(input);
    return this.result;
  }
}

const anonymized = createIntegrationEvent(customerAnonymizedV1, meta, {
  requestId: '01890a5d-ac96-774b-bcce-b302099a0001',
  customerId: null,
  orderIds: [ORDER],
  anonymizedAt: '2026-12-17T15:00:00.000Z',
});

describe('CustomerPrivacyEvents', () => {
  it('anonimiza los pedidos del evento y deduplica por id', async () => {
    const privacy = new FakePrivacy({ outcome: 'applied' });
    expect(await new CustomerPrivacyEvents(privacy).handle(anonymized)).toEqual({
      ok: true,
      value: 'applied',
    });
    expect(privacy.calls[0]).toEqual({
      eventId: meta.eventId,
      externalOrderIds: [ORDER],
      at: new Date('2026-12-17T15:00:00.000Z'),
    });
    const repeated = new CustomerPrivacyEvents(new FakePrivacy({ outcome: 'duplicate' }));
    expect(await repeated.handle(anonymized)).toEqual({ ok: true, value: 'duplicate' });
  });

  it('pide reintentar si algún pedido aún no llegó', async () => {
    const handler = new CustomerPrivacyEvents(new FakePrivacy({ outcome: 'missing', missing: [ORDER] }));
    expect(await handler.handle(anonymized)).toMatchObject({
      ok: false,
      error: { code: 'sales.orders_not_received', kind: 'conflict', details: { missing: [ORDER] } },
    });
  });

  it('no consume otros eventos', async () => {
    const other = createIntegrationEvent(complaintUpdatedV1, meta, {
      complaintId: ORDER,
      code: '2026-000001',
      status: 'closed',
      response: 'Atendido',
      respondedAt: '2026-12-16T15:00:00.000Z',
      closedAt: '2026-12-17T15:00:00.000Z',
      version: 3,
    });
    expect(
      await new CustomerPrivacyEvents(new FakePrivacy({ outcome: 'applied' })).handle(other),
    ).toMatchObject({
      ok: false,
      error: { code: 'integration.unsupported_event' },
    });
  });
});
