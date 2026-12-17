import { type IsoDate } from '@commerce/peru';

import {
  type CaseStatus,
  type ComplaintCase,
  type ComplaintKind,
  type StaffRef,
} from '../domain/complaint-case';

export interface ComplaintCaseRepository {
  findById(id: string): Promise<ComplaintCase | null>;
  findByExternal(externalComplaintId: string): Promise<ComplaintCase | null>;
  /** false si otra entrega del mismo evento la creó antes (índice único). */
  create(complaintCase: ComplaintCase): Promise<boolean>;
  /**
   * Guarda el estado y **inserta** las acciones nuevas. Concurrencia optimista: lanza
   * `ConcurrencyConflictError` si la versión cambió.
   */
  save(complaintCase: ComplaintCase, expectedVersion: number): Promise<void>;
}

/** Quién puede ser responsable: usuario activo con `erp:complaints.manage`. */
export interface ComplaintAssignees {
  find(userId: string): Promise<StaffRef | null>;
}

export type AssigneeFilter =
  | { readonly kind: 'any' }
  | { readonly kind: 'unassigned' }
  | { readonly kind: 'user'; readonly userId: string };

export interface ComplaintCaseFilter {
  readonly status: CaseStatus | null;
  readonly kind: ComplaintKind | null;
  readonly assignee: AssigneeFilter;
  /** Solo las sin responder que vencen en ese rango (bandejas «vencidas» y «por vencer»). */
  readonly dueBetween: { readonly from: IsoDate | null; readonly to: IsoDate } | null;
  /** Correlativo, nombre, correo o documento del consumidor, o número de pedido. */
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface ComplaintCaseRow {
  readonly id: string;
  readonly code: string;
  readonly kind: ComplaintKind;
  readonly status: CaseStatus;
  readonly consumerName: string;
  readonly orderNumber: string | null;
  readonly filedAt: Date;
  readonly dueOn: IsoDate;
  readonly respondedAt: Date | null;
  readonly assignee: StaffRef | null;
  readonly actions: number;
  readonly lastActionAt: Date | null;
}

export interface ComplaintCaseQueries {
  list(filter: ComplaintCaseFilter): Promise<{ items: ComplaintCaseRow[]; total: number }>;
}

export const COMPLAINT_CASE_REPOSITORY = Symbol('ComplaintCaseRepository');
export const COMPLAINT_ASSIGNEES = Symbol('ComplaintAssignees');
export const COMPLAINT_CASE_QUERIES = Symbol('ComplaintCaseQueries');
