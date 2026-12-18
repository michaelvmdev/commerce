import { type Order } from '../../orders/domain/order';
import { type IsoDate } from '@commerce/peru';

import { type ChargeDetails, type DisputeStatus, type Payment, type PaymentProps } from '../domain/payment';
import {
  type DayWindow,
  type GatewayCharge,
  type GatewayRefund,
  type LocalCharge,
  type LocalRefund,
  type PaymentReconciliation,
  type PaymentReconciliationProps,
  type ReconciliationStatus,
} from '../domain/reconciliation';

// ─── Pasarela (Culqi) ─────────────────────────────────────────────────────────

/** Parámetros de la autenticación 3DS que devuelve la librería de Culqi en el navegador. */
export interface ThreeDsParameters {
  readonly eci: string;
  readonly xid: string;
  readonly cavv: string;
  readonly protocolVersion: string;
  readonly directoryServerTransactionId: string;
}

export interface ChargeRequest {
  readonly amountCents: number;
  readonly currency: 'PEN';
  readonly email: string;
  /** Token de Culqi (`tkn_…` tarjeta, `ype_…` Yape): nunca datos de tarjeta. */
  readonly sourceId: string;
  readonly installments: number | null;
  readonly description: string;
  /** Se guarda en el cargo: permite reconocerlo en el webhook y en la conciliación. */
  readonly metadata: {
    readonly order_id: string;
    readonly order_number: string;
    readonly payment_id: string;
    readonly attempt_id: string;
  };
  readonly antifraud: {
    readonly firstName: string;
    readonly lastName: string;
    readonly address: string;
    readonly addressCity: string;
    readonly countryCode: 'PE';
    readonly phoneNumber: string;
    readonly deviceFingerprintId: string | null;
  };
  readonly authentication3DS: ThreeDsParameters | null;
}

export type ChargeResult =
  | { readonly kind: 'succeeded'; readonly charge: ChargeDetails }
  /** El antifraude pide 3DS: no hubo cargo todavía. */
  | { readonly kind: 'requires_authentication'; readonly userMessage: string | null }
  /** Rechazado por el banco o el antifraude, o petición inválida (token usado o vencido). */
  | {
      readonly kind: 'declined';
      readonly chargeId: string | null;
      readonly code: string;
      readonly merchantMessage: string;
      readonly userMessage: string | null;
    }
  /** Sin respuesta útil (caída, tiempo agotado, límite): el cargo **pudo** haberse hecho. */
  | { readonly kind: 'unavailable'; readonly message: string };

/** Motivos de devolución que acepta Culqi. */
export type RefundReasonCode = 'duplicado' | 'fraudulento' | 'solicitud_comprador';

export type RefundResult =
  | { readonly kind: 'succeeded'; readonly refundId: string }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string };

/** Cargo consultado a la pasarela (fuente de verdad para webhooks y conciliación). */
export type ChargeLookup =
  | {
      readonly kind: 'succeeded';
      readonly charge: ChargeDetails;
      readonly metadata: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: 'failed';
      readonly chargeId: string;
      readonly code: string;
      readonly message: string;
      readonly metadata: Readonly<Record<string, string>>;
    }
  | { readonly kind: 'not_found' };

export interface PaymentGateway {
  /** false si faltan las llaves: los cobros responden 503. */
  readonly enabled: boolean;
  /** Llave pública para Culqi Checkout en el navegador (null si no hay llaves). */
  readonly publicKey: string | null;
  charge(request: ChargeRequest): Promise<ChargeResult>;
  getCharge(chargeId: string): Promise<ChargeLookup>;
  refund(input: { chargeId: string; amountCents: number; reason: RefundReasonCode }): Promise<RefundResult>;
  /**
   * Cargos creados en la ventana (aprobados o no), para la conciliación diaria. Lanza si la pasarela
   * no responde o si hay más de lo que se puede listar en una corrida.
   */
  listCharges(window: DayWindow): Promise<GatewayCharge[]>;
  /** Devoluciones creadas en la ventana. Lanza igual que `listCharges`. */
  listRefunds(window: DayWindow): Promise<GatewayRefund[]>;
}

// ─── Persistencia ─────────────────────────────────────────────────────────────

export interface PaymentRepository {
  findById(paymentId: string): Promise<Payment | null>;
  /** Pagos del pedido, el vigente primero (el último creado que no es un cargo suelto devuelto). */
  findByOrder(orderId: string): Promise<Payment[]>;
  findByChargeId(chargeId: string): Promise<Payment | null>;
  /** El pago que tiene ese contracargo. */
  findByDisputeId(disputeId: string): Promise<Payment | null>;
  /**
   * Guarda el pago (`expectedVersion` null = nuevo) y, en la **misma transacción**, el pedido si
   * cambió (pagado, devuelto, cancelado). Versión distinta → `ConcurrencyConflictError`.
   */
  save(
    payment: Payment,
    expectedVersion: number | null,
    order?: { readonly order: Order; readonly expectedVersion: number },
  ): Promise<void>;
}

export interface DisputeListFilter {
  readonly status: DisputeStatus | null;
  /** Número de pedido (con o sin #), id del cargo o del contracargo en la pasarela. */
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface DisputeSummary {
  readonly id: string;
  readonly paymentId: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly chargeId: string | null;
  readonly providerDisputeId: string | null;
  readonly amountCents: number;
  readonly reason: string | null;
  readonly status: DisputeStatus;
  readonly evidenceDueAt: Date | null;
  readonly openedAt: Date;
  readonly resolvedAt: Date | null;
}

export interface DisputeQueries {
  /** En curso primero (por fecha límite de la defensa); luego los resueltos, los más recientes primero. */
  list(filter: DisputeListFilter): Promise<{ items: DisputeSummary[]; total: number }>;
}

export type WebhookRecord = { readonly kind: 'new'; readonly id: string } | { readonly kind: 'duplicate' };

/** Bitácora de webhooks recibidos (deduplicados por el id del evento del proveedor). */
export interface WebhookInbox {
  receive(input: {
    externalEventId: string;
    eventType: string;
    payload: unknown;
    authenticated: boolean;
    now: Date;
  }): Promise<WebhookRecord>;
  markProcessed(id: string, now: Date, note: string | null): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
}

/** Reserva de stock en el ERP antes de cobrar (doc 17 §3.4; única llamada síncrona entre sistemas). */
export interface StockReservationRequest {
  readonly orderId: string;
  readonly lines: readonly {
    readonly orderLineId: string;
    readonly variantId: string;
    readonly quantity: number;
  }[];
}

export type StockReservationResult =
  | { readonly kind: 'reserved'; readonly expiresAt: Date | null }
  | {
      readonly kind: 'insufficient_stock';
      readonly lines: readonly {
        readonly variantId: string;
        readonly requested: number;
        readonly available: number;
      }[];
    }
  /** El ERP no respondió o respondió con error: no se cobra. */
  | { readonly kind: 'unavailable'; readonly message: string };

export interface StockReservations {
  reserve(request: StockReservationRequest): Promise<StockReservationResult>;
}

// ─── Conciliación diaria (doc 04 §6) ──────────────────────────────────────────

export interface ReconciliationSource {
  /**
   * Pagos de Culqi cobrados en la ventana o con alguno de esos cargos, y devoluciones creadas o
   * confirmadas en la ventana o con alguno de esos ids de Culqi.
   */
  localFacts(input: {
    readonly window: DayWindow;
    readonly chargeIds: readonly string[];
    readonly providerRefundIds: readonly string[];
  }): Promise<{ localCharges: LocalCharge[]; localRefunds: LocalRefund[] }>;
}

export interface ReconciliationListFilter {
  readonly from: IsoDate | null;
  readonly to: IsoDate | null;
  readonly status: ReconciliationStatus | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface PaymentReconciliationRepository {
  find(date: IsoDate): Promise<PaymentReconciliation | null>;
  /** `expectedVersion` null = nuevo. Otra versión (o el mismo día creado a la vez) → `ConcurrencyConflictError`. */
  save(reconciliation: PaymentReconciliation, expectedVersion: number | null): Promise<void>;
  /** Las más recientes primero. */
  list(filter: ReconciliationListFilter): Promise<{ items: PaymentReconciliationProps[]; total: number }>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
export const RECONCILIATION_SOURCE = Symbol('RECONCILIATION_SOURCE');
export const PAYMENT_RECONCILIATIONS = Symbol('PAYMENT_RECONCILIATIONS');
export const STOCK_RESERVATIONS = Symbol('STOCK_RESERVATIONS');
export const PAYMENT_REPOSITORY = Symbol('PAYMENT_REPOSITORY');
export const WEBHOOK_INBOX = Symbol('WEBHOOK_INBOX');
export const DISPUTE_QUERIES = Symbol('DISPUTE_QUERIES');

/** Vista de un pago para las respuestas (sin datos sensibles: nunca hubo datos de tarjeta). */
export type PaymentView = PaymentProps;
