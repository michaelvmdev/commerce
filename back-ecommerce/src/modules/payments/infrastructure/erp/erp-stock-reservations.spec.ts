import { verifyIntegrationWebhook } from '@commerce/contracts';
import { FixedClock } from '@commerce/kernel';
import { ErpStockReservations, SkippedStockReservations } from './erp-stock-reservations';

const NOW = new Date('2026-12-18T15:00:00Z');
const SECRET = 's'.repeat(32);
const URL_ERP = new URL('http://erp.test/api/v1/stock-reservations');
const ORDER = '0193a1b2-c3d4-7e5f-8a6b-000000000001';
const LINE = '0193a1b2-c3d4-7e5f-8a6b-000000000011';
const VARIANT = '0193a1b2-c3d4-7e5f-8a6b-000000000021';
const request = { orderId: ORDER, lines: [{ orderLineId: LINE, variantId: VARIANT, quantity: 2 }] };

function adapter(respond: () => Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: URL, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return respond();
  }) as unknown as typeof fetch;
  return { reservations: new ErpStockReservations(URL_ERP, SECRET, new FixedClock(NOW), fetchFn), calls };
}

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );

describe('ErpStockReservations', () => {
  it('firma la petición con el contrato y devuelve la reserva', async () => {
    const { reservations, calls } = adapter(() =>
      json({
        status: 'reserved',
        expiresAt: '2026-12-18T15:15:00.000Z',
        reservations: [{ orderLineId: LINE, reservationId: '0193a1b2-c3d4-7e5f-8a6b-000000000031' }],
      }),
    );
    expect(await reservations.reserve(request)).toEqual({
      kind: 'reserved',
      expiresAt: new Date('2026-12-18T15:15:00.000Z'),
    });
    const { init } = calls[0]!;
    const headers = init.headers as Record<string, string>;
    const verified = await verifyIntegrationWebhook({
      id: headers['webhook-id'],
      timestamp: headers['webhook-timestamp'],
      signature: headers['webhook-signature'],
      body: new TextEncoder().encode(init.body as string),
      secrets: [SECRET],
      now: NOW,
    });
    expect(verified.ok).toBe(true);
    expect(JSON.parse(init.body as string)).toEqual({ ...request, channel: 'ecommerce' });
  });

  it('informa la falta de stock por SKU', async () => {
    const { reservations } = adapter(() =>
      json({ status: 'insufficient_stock', lines: [{ variantId: VARIANT, requested: 2, available: 0 }] }),
    );
    expect(await reservations.reserve(request)).toEqual({
      kind: 'insufficient_stock',
      lines: [{ variantId: VARIANT, requested: 2, available: 0 }],
    });
  });

  it('un error, una caída o una respuesta fuera de contrato dejan el pago sin cobrar', async () => {
    const cases: [() => Promise<Response>, RegExp][] = [
      [() => json({ code: 'x' }, 503), /^HTTP 503/],
      [() => Promise.reject(new TypeError('fetch failed')), /fetch failed/],
      [() => Promise.reject('raro'), /raro/],
      [() => Promise.resolve(new Response('<html>', { status: 200 })), /no es JSON/],
      [() => json({ status: 'otro' }), /fuera de contrato/],
    ];
    for (const [respond, message] of cases) {
      const result = await adapter(respond).reservations.reserve(request);
      expect(result.kind).toBe('unavailable');
      expect(result.kind === 'unavailable' && result.message).toMatch(message);
    }
  });

  it('sin ERP configurado no reserva y deja cobrar', async () => {
    expect(await new SkippedStockReservations().reserve()).toEqual({ kind: 'reserved', expiresAt: null });
  });
});
