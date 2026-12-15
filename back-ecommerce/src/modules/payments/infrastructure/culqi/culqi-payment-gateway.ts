import { Logger } from '@nestjs/common';

import { type ChargeDetails } from '../../domain/payment';
import {
  type ChargeLookup,
  type ChargeRequest,
  type ChargeResult,
  type PaymentGateway,
  type RefundReasonCode,
  type RefundResult,
} from '../../application/ports';

export interface CulqiSettings {
  readonly secretKey: string;
  readonly publicKey: string;
  /** `https://api.culqi.com` (las llaves de prueba usan la misma URL). */
  readonly apiUrl: string;
  readonly timeoutMs: number;
}

type Json = Record<string, unknown>;

type HttpReply =
  { readonly status: number; readonly body: Json } | { readonly status: 'network'; readonly message: string };

/** Culqi indica la venta aprobada con este tipo de resultado (código AUT0000). */
const APPROVED_OUTCOMES = new Set(['venta_exitosa']);
const APPROVED_CODES = new Set(['AUT0000']);

const asObject = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
const asString = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;
const asInteger = (value: unknown): number | null => {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? Math.round(number) : null;
};

function metadataOf(charge: Json): Record<string, string> {
  return Object.fromEntries(
    Object.entries(asObject(charge.metadata))
      .filter(([, value]) => typeof value === 'string' || typeof value === 'number')
      .map(([key, value]) => [key, String(value)]),
  );
}

function isApproved(charge: Json): boolean {
  const outcome = asObject(charge.outcome);
  return (
    APPROVED_OUTCOMES.has(asString(outcome.type) ?? '') || APPROVED_CODES.has(asString(outcome.code) ?? '')
  );
}

/** Traduce el objeto `charge` de Culqi a lo que guarda el pago (nunca el número de tarjeta). */
export function chargeDetailsOf(charge: Json): ChargeDetails {
  const source = asObject(charge.source);
  const iin = asObject(source.iin);
  const cardNumber = asString(source.card_number);
  const installments = asInteger(charge.installments);
  const bin = asString(iin.bin);
  const last4 = asString(source.last_four) ?? (cardNumber === null ? null : cardNumber.slice(-4));
  return {
    chargeId: asString(charge.id) ?? '',
    amountCents: asInteger(charge.amount) ?? 0,
    currency: asString(charge.currency_code) ?? 'PEN',
    cardBrand: asString(iin.card_brand)?.slice(0, 20) ?? null,
    cardLast4: last4 !== null && /^\d{4}$/.test(last4) ? last4 : null,
    cardBin: bin === null ? null : bin.replace(/\D/g, '').slice(0, 8) || null,
    installments: installments !== null && installments > 0 ? installments : null,
    feeCents: asInteger(charge.total_fee),
    amountRefundedCents: asInteger(charge.amount_refunded) ?? 0,
  };
}

/**
 * Adaptador de Culqi (API v2, doc 04 §5): cargos con el token del navegador (tarjeta con 3DS,
 * Yape), consulta de cargos y devoluciones. Toda llamada lleva la llave secreta y un tiempo
 * límite; una caída o un tiempo agotado se informa como `unavailable` (el cargo pudo hacerse).
 * ⚠️ Validar los códigos de resultado con las llaves de prueba al activar la cuenta.
 */
export class CulqiPaymentGateway implements PaymentGateway {
  readonly enabled = true;
  private readonly logger = new Logger(CulqiPaymentGateway.name);

  constructor(
    private readonly settings: CulqiSettings,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  get publicKey(): string {
    return this.settings.publicKey;
  }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const reply = await this.call('POST', '/v2/charges', {
      amount: request.amountCents,
      currency_code: request.currency,
      email: request.email,
      source_id: request.sourceId,
      capture: true,
      description: request.description,
      ...(request.installments === null ? {} : { installments: request.installments }),
      metadata: request.metadata,
      antifraud_details: {
        first_name: request.antifraud.firstName,
        last_name: request.antifraud.lastName,
        address: request.antifraud.address,
        address_city: request.antifraud.addressCity,
        country_code: request.antifraud.countryCode,
        phone_number: request.antifraud.phoneNumber,
        ...(request.antifraud.deviceFingerprintId === null
          ? {}
          : { device_finger_print_id: request.antifraud.deviceFingerprintId }),
      },
      ...(request.authentication3DS === null ? {} : { authentication_3DS: request.authentication3DS }),
    });
    if (reply.status === 'network') return { kind: 'unavailable', message: reply.message };
    const body = reply.body;
    if (reply.status === 200 && asString(body.action_code) === 'REVIEW') {
      return { kind: 'requires_authentication', userMessage: asString(body.user_message) };
    }
    if (reply.status === 201 || reply.status === 200) {
      if (isApproved(body)) return { kind: 'succeeded', charge: chargeDetailsOf(body) };
      const outcome = asObject(body.outcome);
      return {
        kind: 'declined',
        chargeId: asString(body.id),
        code: asString(outcome.code) ?? 'not_approved',
        merchantMessage: asString(outcome.merchant_message) ?? 'Cargo no aprobado',
        userMessage: asString(outcome.user_message),
      };
    }
    if (reply.status === 429 || reply.status >= 500) {
      return { kind: 'unavailable', message: `Culqi respondió ${reply.status}` };
    }
    if (reply.status === 401)
      this.logger.error('Culqi rechazó la llave secreta (401): revisa CULQI_SECRET_KEY');
    // 400/401/402/404/422: no se hizo el cargo (rechazo del banco, token usado o vencido, datos).
    return {
      kind: 'declined',
      chargeId: asString(body.charge_id),
      code:
        asString(body.decline_code) ?? asString(body.code) ?? asString(body.type) ?? `http_${reply.status}`,
      merchantMessage: asString(body.merchant_message) ?? `Culqi respondió ${reply.status}`,
      userMessage:
        reply.status === 402 || reply.status === 422 || reply.status === 404
          ? asString(body.user_message)
          : 'No pudimos procesar el pago en este momento. Intenta de nuevo en unos minutos.',
    };
  }

  async getCharge(chargeId: string): Promise<ChargeLookup> {
    const reply = await this.call('GET', `/v2/charges/${encodeURIComponent(chargeId)}`);
    if (reply.status === 'network') throw new Error(`Culqi no respondió: ${reply.message}`);
    if (reply.status === 404) return { kind: 'not_found' };
    if (reply.status !== 200) throw new Error(`Culqi respondió ${reply.status} al consultar ${chargeId}`);
    const charge = reply.body;
    const metadata = metadataOf(charge);
    if (isApproved(charge)) return { kind: 'succeeded', charge: chargeDetailsOf(charge), metadata };
    const outcome = asObject(charge.outcome);
    return {
      kind: 'failed',
      chargeId,
      code: asString(outcome.decline_code) ?? asString(outcome.code) ?? 'not_approved',
      message: asString(outcome.merchant_message) ?? 'Cargo no aprobado',
      metadata,
    };
  }

  async refund(input: {
    chargeId: string;
    amountCents: number;
    reason: RefundReasonCode;
  }): Promise<RefundResult> {
    const reply = await this.call('POST', '/v2/refunds', {
      amount: input.amountCents,
      charge_id: input.chargeId,
      reason: input.reason,
    });
    if (reply.status === 'network') return { kind: 'unavailable', message: reply.message };
    if (reply.status === 429 || reply.status >= 500) {
      return { kind: 'unavailable', message: `Culqi respondió ${reply.status}` };
    }
    const body = reply.body;
    if (reply.status === 201 || reply.status === 200) {
      const status = (asString(body.status) ?? '').toLowerCase();
      if (status === 'rechazado') return { kind: 'failed', message: 'Culqi rechazó la devolución' };
      return { kind: 'succeeded', refundId: asString(body.id) ?? '' };
    }
    return {
      kind: 'failed',
      message:
        asString(body.merchant_message) ?? asString(body.user_message) ?? `Culqi respondió ${reply.status}`,
    };
  }

  private async call(method: 'GET' | 'POST', path: string, body?: Json): Promise<HttpReply> {
    try {
      const response = await this.fetchFn(new URL(path, this.settings.apiUrl), {
        method,
        headers: {
          Authorization: `Bearer ${this.settings.secretKey}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.settings.timeoutMs),
      });
      const text = await response.text();
      let parsed: unknown = null;
      try {
        parsed = text.length === 0 ? null : JSON.parse(text);
      } catch {
        parsed = null;
      }
      return { status: response.status, body: asObject(parsed) };
    } catch (error) {
      return { status: 'network', message: error instanceof Error ? error.message : String(error) };
    }
  }
}

/** Sin llaves de Culqi: la tienda no puede cobrar (503) y lo dice la configuración pública. */
export class DisabledPaymentGateway implements PaymentGateway {
  readonly enabled = false;
  readonly publicKey = null;

  charge(): Promise<ChargeResult> {
    return Promise.resolve({ kind: 'unavailable', message: 'Pasarela no configurada' });
  }
  getCharge(): Promise<ChargeLookup> {
    return Promise.reject(new Error('Pasarela no configurada'));
  }
  refund(): Promise<RefundResult> {
    return Promise.resolve({ kind: 'unavailable', message: 'Pasarela no configurada' });
  }
}
