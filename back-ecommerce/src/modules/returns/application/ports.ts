import { type DomainError, type Result } from '@commerce/kernel';

import { type OutboxMessage } from '../../../shared/application/outbox';
import { type ReturnReason, type ReturnRequest, type ReturnStatus } from '../domain/return-request';

export interface ReturnRepository {
  findById(id: string): Promise<ReturnRequest | null>;
  /** Devoluciones del pedido, de la más antigua a la más nueva. */
  forOrder(orderId: string): Promise<ReturnRequest[]>;
  /**
   * En **una transacción** con el pedido bloqueado (`FOR UPDATE`): lee sus devoluciones, toma el
   * siguiente número y guarda la solicitud con sus eventos (si `build` falla no se guarda nada).
   * Dos solicitudes a la vez del mismo pedido se ordenan y la segunda ve a la primera.
   */
  create(
    orderId: string,
    build: (number: number, previous: readonly ReturnRequest[]) => Result<ReturnRequest, DomainError>,
    events: (request: ReturnRequest) => readonly OutboxMessage[],
  ): Promise<Result<ReturnRequest, DomainError>>;
  /** Concurrencia optimista: `ConcurrencyConflictError` si la versión cambió. */
  save(request: ReturnRequest, expectedVersion: number, events: readonly OutboxMessage[]): Promise<void>;
}

export interface ReturnReasons {
  /** Motivos activos, en el orden del catálogo. */
  list(): Promise<ReturnReason[]>;
  find(code: string): Promise<ReturnReason | null>;
}

export interface ReturnListFilter {
  readonly status: ReturnStatus | null;
  /** Número de devolución o de pedido (con o sin #), o parte del correo. */
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface ReturnSummary {
  readonly id: string;
  readonly number: number;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly status: ReturnStatus;
  readonly reasonName: string;
  readonly customerName: string;
  readonly email: string;
  readonly estimatedRefundCents: number;
  readonly approvedRefundCents: number | null;
  readonly createdAt: Date;
}

export interface ReturnQueries {
  /** Las que esperan revisión primero; luego de la más reciente a la más antigua. */
  list(filter: ReturnListFilter): Promise<{ items: ReturnSummary[]; total: number }>;
}

export type ReturnRefundStatus = 'pending' | 'succeeded' | 'failed';

/** Reembolso de una devolución por `payments` (Culqi). */
export interface ReturnRefunds {
  /** El último reembolso pedido para esta devolución, si hay. */
  latest(orderId: string, returnId: string): Promise<{ id: string; status: ReturnRefundStatus } | null>;
  /** Pide el reembolso (errores de `payments`: pendiente, rechazado, monto inválido…). */
  refund(input: {
    readonly orderId: string;
    readonly returnId: string;
    readonly amountCents: number;
    readonly reason: string;
    readonly staffId: string;
  }): Promise<Result<void, DomainError>>;
}

export const RETURN_REPOSITORY = Symbol('ReturnRepository');
export const RETURN_REASONS = Symbol('ReturnReasons');
export const RETURN_QUERIES = Symbol('ReturnQueries');
export const RETURN_REFUNDS = Symbol('ReturnRefunds');
