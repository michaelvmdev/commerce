import { type IsoDate } from '@commerce/peru';

import { type OutboxMessage } from '../../../shared/application/outbox';
import {
  type Complaint,
  type ComplaintKind,
  type ComplaintStatus,
  type DeadlineState,
} from '../domain/complaint';

export interface ComplaintRepository {
  /**
   * Toma el siguiente correlativo del año (fila de `complaint_counters` bloqueada) y guarda la
   * hoja y su evento en **la misma transacción**: si algo falla, el número no se consume
   * (correlativo sin huecos, doc 12).
   */
  file(
    year: number,
    build: (sequence: number) => Complaint,
    event: (complaint: Complaint) => OutboxMessage,
  ): Promise<Complaint>;
  findById(id: string): Promise<Complaint | null>;
  findByCode(code: string): Promise<Complaint | null>;
  /**
   * Concurrencia optimista: lanza `ConcurrencyConflictError` si la versión cambió. Con `event`,
   * escribe ese mensaje al outbox en la misma transacción (con la hoja ya en su nueva versión).
   */
  save(
    complaint: Complaint,
    expectedVersion: number,
    event?: (saved: Complaint) => OutboxMessage,
  ): Promise<void>;
}

export interface ComplaintListFilter {
  readonly status: ComplaintStatus | null;
  readonly kind: ComplaintKind | null;
  /** Correlativo, parte del correo o del nombre. */
  readonly q: string | null;
  /** Solo las sin responder que vencen en ese rango (bandejas «vencidas» y «por vencer»). */
  readonly dueBetween: { readonly from: IsoDate | null; readonly to: IsoDate } | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface ComplaintSummaryRow {
  readonly id: string;
  readonly code: string;
  readonly kind: ComplaintKind;
  readonly status: ComplaintStatus;
  readonly consumerName: string;
  readonly consumerEmail: string;
  readonly orderNumber: string | null;
  readonly filedAt: Date;
  readonly dueOn: IsoDate;
  readonly respondedAt: Date | null;
}

export interface ComplaintSummary extends ComplaintSummaryRow {
  readonly deadline: DeadlineState;
  readonly daysLeft: number | null;
}

/** Datos del proveedor que van en la hoja (`store_settings.legal_identity`). */
export interface ProviderIdentity {
  readonly legalName: string;
  readonly ruc: string;
  readonly fiscalAddress: string;
}

export interface ComplaintQueries {
  /** Las sin responder primero, por vencimiento; luego las respondidas, de la más reciente. */
  list(filter: ComplaintListFilter): Promise<{ items: ComplaintSummaryRow[]; total: number }>;
  /** El pedido con ese número legible, si existe (la hoja solo lo referencia). */
  orderIdByNumber(orderNumber: string): Promise<string | null>;
  providerIdentity(): Promise<ProviderIdentity | null>;
}

export const COMPLAINT_REPOSITORY = Symbol('ComplaintRepository');
export const COMPLAINT_QUERIES = Symbol('ComplaintQueries');
