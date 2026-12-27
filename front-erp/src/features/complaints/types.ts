import type { DeadlineState } from './labels';

/** Hoja de la tienda (`/backoffice/complaints`). */
export interface StoreComplaintSummary {
  readonly id: string;
  readonly code: string;
  readonly kind: string;
  readonly status: string;
  readonly consumerName: string;
  readonly consumerEmail: string;
  readonly orderNumber: string | null;
  readonly filedAt: string;
  readonly dueOn: string;
  readonly respondedAt: string | null;
  readonly deadline: DeadlineState;
  readonly daysLeft: number | null;
}

export interface StoreComplaintDetail {
  readonly id: string;
  readonly code: string;
  readonly kind: string;
  readonly status: string;
  readonly consumer: {
    readonly name: string;
    readonly documentType: string;
    readonly documentNumber: string;
    readonly address: string;
    readonly phone: string | null;
    readonly email: string;
    readonly isMinor?: boolean;
    readonly guardianName: string | null;
  };
  readonly good: {
    readonly type: string;
    readonly description: string;
    readonly amountClaimedCents: number | null;
    readonly orderNumber: string | null;
  };
  readonly orderId: string | null;
  readonly detail: string;
  readonly consumerRequest: string;
  readonly responseChannel: string;
  readonly filedAt: string;
  readonly dueOn: string;
  readonly deadline: { readonly state: DeadlineState; readonly daysLeft: number | null };
  readonly acknowledgmentSentAt: string | null;
  readonly response: string | null;
  readonly respondedAt: string | null;
  readonly responseSentAt: string | null;
  readonly closedAt: string | null;
  readonly version: number;
}

interface StaffRef {
  readonly userId: string;
  readonly name: string;
}

/** Caso interno del ERP (`/complaints`). */
export interface CaseRow {
  readonly id: string;
  readonly code: string;
  readonly kind: string;
  readonly status: string;
  readonly consumerName: string;
  readonly orderNumber: string | null;
  readonly filedAt: string;
  readonly dueOn: string;
  readonly respondedAt: string | null;
  readonly assignee: StaffRef | null;
  readonly actions: number;
  readonly lastActionAt: string | null;
  readonly deadline: { readonly state: DeadlineState; readonly daysLeft: number | null };
}

export interface CaseView {
  readonly id: string;
  readonly sheet: {
    readonly complaintId: string;
    readonly code: string;
    readonly kind: string;
    readonly consumer: {
      readonly name: string;
      readonly email: string;
      readonly documentType: string;
      readonly documentNumber: string;
      readonly phone: string | null;
      readonly isMinor: boolean;
    };
    readonly good: {
      readonly type: string;
      readonly description: string;
      readonly amountClaimedCents: number | null;
      readonly orderNumber: string | null;
    };
    readonly detail: string;
    readonly consumerRequest: string;
    readonly responseChannel: string;
    readonly filedAt: string;
    readonly dueOn: string;
  };
  readonly status: string;
  readonly response: string | null;
  readonly respondedAt: string | null;
  readonly closedAt: string | null;
  readonly assignee: StaffRef | null;
  readonly assignedAt: string | null;
  readonly actions: readonly {
    readonly id: string;
    readonly kind: string;
    readonly note: string;
    readonly by: StaffRef | null;
    readonly at: string;
  }[];
  readonly version: number;
  readonly deadline: { readonly state: DeadlineState; readonly daysLeft: number | null };
}
