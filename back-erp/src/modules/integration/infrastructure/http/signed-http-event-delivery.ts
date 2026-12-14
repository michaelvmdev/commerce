import { type IntegrationEvent, integrationWebhookHeaders } from '@commerce/contracts';
import { type Clock } from '@commerce/kernel';
import { type DeliveryOutcome, type EventDelivery } from '../../application/outbox-relay';

const TIMEOUT_MS = 8_000;

/**
 * Entrega cada evento con un POST firmado (HMAC, cabeceras `webhook-*`) al endpoint de
 * eventos de back-ecommerce. 2xx = procesado (o duplicado); cualquier otra respuesta o
 * error de red = reintentar (ADR 0003).
 */
export class SignedHttpEventDelivery implements EventDelivery {
  constructor(
    private readonly url: URL,
    private readonly secret: string,
    private readonly clock: Clock,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async deliver(event: IntegrationEvent): Promise<DeliveryOutcome> {
    const body = JSON.stringify(event);
    const headers = await integrationWebhookHeaders({
      id: event.eventId,
      timestamp: Math.floor(this.clock.now().getTime() / 1000),
      body,
      secret: this.secret,
    });
    try {
      const response = await this.fetchFn(this.url, {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': 'application/json',
          'user-agent': 'commerce-erp-outbox-relay',
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) return { ok: true };
      const text = await response.text().catch(() => '');
      return { ok: false, error: `HTTP ${response.status}: ${text.slice(0, 500)}` };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
    }
  }
}
