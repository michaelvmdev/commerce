import { approvalWithdrawnV1, createIntegrationEvent, verifyIntegrationWebhook } from '@commerce/contracts';
import { FixedClock } from '@commerce/kernel';
import { SignedHttpEventDelivery } from './signed-http-event-delivery';

const SECRET = 'k'.repeat(32);
const NOW = new Date('2026-12-13T15:00:00Z');
const URL_ = new URL('https://erp.empresa.pe/api/v1/integration/ecommerce-events');
const event = createIntegrationEvent(
  approvalWithdrawnV1,
  { eventId: '0193a1b2-c3d4-7e5f-8a6b-000000000001', occurredAt: NOW },
  {
    requestId: '0193a1b2-c3d4-7e5f-8a6b-000000000002',
    documentType: 'ecommerce_promotion',
    documentId: 'promo-1',
    withdrawnBy: { userId: '0193a1b2-c3d4-7e5f-8a6b-000000000003', name: 'Mía' },
    reason: null,
    withdrawnAt: NOW.toISOString(),
  },
);

describe('SignedHttpEventDelivery', () => {
  it('envía el evento como JSON con firma verificable', async () => {
    const fetchFn = jest.fn<Promise<Response>, Parameters<typeof fetch>>(
      async () => new Response(null, { status: 204 }),
    );
    const delivery = new SignedHttpEventDelivery(URL_, SECRET, new FixedClock(NOW), fetchFn as typeof fetch);

    await expect(delivery.deliver(event)).resolves.toEqual({ ok: true });

    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe(URL_);
    const headers = init!.headers as Record<string, string>;
    expect(headers['content-type']).toBe('application/json');
    expect(JSON.parse(init!.body as string)).toEqual(event);
    await expect(
      verifyIntegrationWebhook({
        id: headers['webhook-id'],
        timestamp: headers['webhook-timestamp'],
        signature: headers['webhook-signature'],
        body: init!.body as string,
        secrets: [SECRET],
        now: NOW,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('reporta respuestas no 2xx y errores de red para reintentar', async () => {
    const failing = new SignedHttpEventDelivery(
      URL_,
      SECRET,
      new FixedClock(NOW),
      (async () => new Response('{"code":"catalog.variant_not_synced"}', { status: 409 })) as typeof fetch,
    );
    await expect(failing.deliver(event)).resolves.toEqual({
      ok: false,
      error: 'HTTP 409: {"code":"catalog.variant_not_synced"}',
    });

    const offline = new SignedHttpEventDelivery(URL_, SECRET, new FixedClock(NOW), (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch);
    await expect(offline.deliver(event)).resolves.toEqual({ ok: false, error: 'TypeError: fetch failed' });

    const weird = new SignedHttpEventDelivery(URL_, SECRET, new FixedClock(NOW), (async () => {
      throw 'texto';
    }) as typeof fetch);
    await expect(weird.deliver(event)).resolves.toEqual({ ok: false, error: 'texto' });
  });
});
