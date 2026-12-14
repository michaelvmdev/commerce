import { createHmac } from 'node:crypto';
import {
  INTEGRATION_WEBHOOK_HEADERS,
  integrationWebhookHeaders,
  signIntegrationWebhook,
  verifyIntegrationWebhook,
} from './integration-webhook';

const SECRET = 'a'.repeat(32);
const OLD_SECRET = 'b'.repeat(32);
const NOW = new Date('2026-12-13T15:00:00Z');
const TIMESTAMP = Math.floor(NOW.getTime() / 1000);
const ID = '0193a1b2-c3d4-7e5f-8a6b-000000000001';
const BODY = '{"eventType":"ProductCreated","payload":{"name":"Polo – algodón"}}';

describe('firma de eventos de integración (webhook-*)', () => {
  it('firma con HMAC-SHA256 sobre "id.timestamp.cuerpo" (compatible con node:crypto)', async () => {
    const signature = await signIntegrationWebhook({
      id: ID,
      timestamp: TIMESTAMP,
      body: BODY,
      secret: SECRET,
    });
    const expected = createHmac('sha256', SECRET).update(`${ID}.${TIMESTAMP}.${BODY}`).digest('base64');
    expect(signature).toBe(`v1,${expected}`);
  });

  it('arma las tres cabeceras y las verifica (cuerpo como texto o bytes)', async () => {
    const headers = await integrationWebhookHeaders({
      id: ID,
      timestamp: TIMESTAMP,
      body: BODY,
      secret: SECRET,
    });
    expect(Object.keys(headers)).toEqual(Object.values(INTEGRATION_WEBHOOK_HEADERS));
    const base = {
      id: headers['webhook-id'],
      timestamp: headers['webhook-timestamp'],
      signature: headers['webhook-signature'],
      secrets: [SECRET],
      now: NOW,
    };
    await expect(verifyIntegrationWebhook({ ...base, body: BODY })).resolves.toEqual({ ok: true });
    await expect(
      verifyIntegrationWebhook({ ...base, body: new TextEncoder().encode(BODY) }),
    ).resolves.toEqual({ ok: true });
  });

  it('acepta el secreto anterior durante una rotación y varias firmas en la cabecera', async () => {
    const old = await signIntegrationWebhook({
      id: ID,
      timestamp: TIMESTAMP,
      body: BODY,
      secret: OLD_SECRET,
    });
    const verify = (signature: string, secrets: string[]) =>
      verifyIntegrationWebhook({
        id: ID,
        timestamp: String(TIMESTAMP),
        signature,
        body: BODY,
        secrets,
        now: NOW,
      });
    await expect(verify(old, [SECRET, OLD_SECRET])).resolves.toEqual({ ok: true });
    await expect(verify(old, [SECRET, ''])).resolves.toEqual({ ok: false, reason: 'invalid_signature' });
    await expect(verify(`v1,AAAA ${old}`, [OLD_SECRET])).resolves.toEqual({ ok: true });
  });

  it('rechaza cuerpo, id o firma alterados', async () => {
    const signature = await signIntegrationWebhook({
      id: ID,
      timestamp: TIMESTAMP,
      body: BODY,
      secret: SECRET,
    });
    const verify = (overrides: Partial<{ id: string; body: string; signature: string }>) =>
      verifyIntegrationWebhook({
        id: ID,
        timestamp: String(TIMESTAMP),
        signature,
        body: BODY,
        secrets: [SECRET],
        now: NOW,
        ...overrides,
      });
    const invalid = { ok: false, reason: 'invalid_signature' };
    await expect(verify({ body: BODY.replace('Polo', 'Pol0') })).resolves.toEqual(invalid);
    await expect(verify({ id: '0193a1b2-c3d4-7e5f-8a6b-000000000002' })).resolves.toEqual(invalid);
    await expect(verify({ signature: signature.replace('v1,', 'v2,') })).resolves.toEqual(invalid);
    await expect(verify({ signature: 'v1,%%%no-es-base64' })).resolves.toEqual(invalid);
    await expect(verify({ signature: 'v1' })).resolves.toEqual(invalid);
  });

  it('rechaza cabeceras faltantes o mal formadas y marcas de tiempo fuera de tolerancia', async () => {
    const signature = await signIntegrationWebhook({
      id: ID,
      timestamp: TIMESTAMP,
      body: BODY,
      secret: SECRET,
    });
    const verify = (timestamp: string | undefined, now = NOW) =>
      verifyIntegrationWebhook({ id: ID, timestamp, signature, body: BODY, secrets: [SECRET], now });
    await expect(verify(undefined)).resolves.toEqual({ ok: false, reason: 'missing_headers' });
    await expect(verify('12abc')).resolves.toEqual({ ok: false, reason: 'missing_headers' });
    await expect(
      verifyIntegrationWebhook({
        id: ID,
        timestamp: String(TIMESTAMP),
        signature: undefined,
        body: BODY,
        secrets: [SECRET],
        now: NOW,
      }),
    ).resolves.toEqual({ ok: false, reason: 'missing_headers' });
    await expect(verify(String(TIMESTAMP), new Date(NOW.getTime() + 301_000))).resolves.toEqual({
      ok: false,
      reason: 'stale_timestamp',
    });
    await expect(verify(String(TIMESTAMP), new Date(NOW.getTime() - 300_000))).resolves.toEqual({ ok: true });
  });
});
