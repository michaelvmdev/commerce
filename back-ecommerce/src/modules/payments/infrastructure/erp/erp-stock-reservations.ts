import {
  integrationWebhookHeaders,
  type ReserveStockRequest,
  reserveStockResponseSchema,
} from '@commerce/contracts';
import { type Clock } from '@commerce/kernel';
import {
  type StockReservationRequest,
  type StockReservationResult,
  type StockReservations,
} from '../../application/ports';

const TIMEOUT_MS = 5_000;

/**
 * Reserva síncrona en back-erp (`POST /api/v1/stock-reservations`), firmada con el HMAC de la
 * integración (ADR 0003). Idempotente por pedido: reintentar el pago vuelve a pedir lo mismo.
 */
export class ErpStockReservations implements StockReservations {
  constructor(
    private readonly url: URL,
    private readonly secret: string,
    private readonly clock: Clock,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async reserve(request: StockReservationRequest): Promise<StockReservationResult> {
    const payload: ReserveStockRequest = {
      orderId: request.orderId,
      channel: 'ecommerce',
      lines: request.lines.map((line) => ({ ...line })),
    };
    const body = JSON.stringify(payload);
    const headers = await integrationWebhookHeaders({
      id: `reserve_${request.orderId}_${this.clock.now().getTime()}`,
      timestamp: Math.floor(this.clock.now().getTime() / 1000),
      body,
      secret: this.secret,
    });
    let response: Response;
    try {
      response = await this.fetchFn(this.url, {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': 'application/json',
          'user-agent': 'commerce-ecommerce-checkout',
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      return {
        kind: 'unavailable',
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      };
    }
    const text = await response.text().catch(() => '');
    if (!response.ok)
      return { kind: 'unavailable', message: `HTTP ${response.status}: ${text.slice(0, 300)}` };
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { kind: 'unavailable', message: 'Respuesta del ERP no es JSON' };
    }
    const parsed = reserveStockResponseSchema.safeParse(json);
    if (!parsed.success) return { kind: 'unavailable', message: 'Respuesta del ERP fuera de contrato' };
    return parsed.data.status === 'reserved'
      ? { kind: 'reserved', expiresAt: new Date(parsed.data.expiresAt) }
      : { kind: 'insufficient_stock', lines: parsed.data.lines };
  }
}

/** Sin ERP configurado (desarrollo y pruebas): no reserva y deja cobrar. */
export class SkippedStockReservations implements StockReservations {
  async reserve(): Promise<StockReservationResult> {
    return { kind: 'reserved', expiresAt: null };
  }
}
