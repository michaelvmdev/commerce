import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type ApprovalConditions } from '@commerce/contracts';
import { type ApprovalLevel } from '../domain/approval-policy';
import {
  type ApprovalDecisionRecord,
  type ApprovalStatus,
  type ApprovalSystem,
  type StaffRef,
  type SummaryLine,
} from '../domain/approval-request';
import {
  APPROVAL_REQUEST_REPOSITORY,
  APPROVER_DIRECTORY,
  type ApprovalRequestRepository,
  type ApproverDirectory,
} from '../domain/repositories';

export const DECIDE_PERMISSION = 'erp:approvals.decide';

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface ApprovalRequestSummaryView {
  readonly id: string;
  readonly system: ApprovalSystem;
  readonly documentType: string;
  readonly documentId: string;
  readonly title: string;
  readonly amountCents: number | null;
  readonly currency: string | null;
  readonly discountPercent: number | null;
  readonly status: ApprovalStatus;
  readonly currentLevel: number;
  readonly levelCount: number;
  readonly requestedBy: StaffRef;
  readonly requestedAt: Date;
  readonly decidedAt: Date | null;
}

export interface ApprovalRequestDetailView extends ApprovalRequestSummaryView {
  readonly documentVersion: number | null;
  readonly summary: readonly SummaryLine[];
  readonly policy: { readonly id: string | null; readonly name: string } | null;
  readonly levels: readonly ApprovalLevel[];
  readonly requires2fa: boolean;
  readonly decisions: readonly ApprovalDecisionRecord[];
  readonly cancelReason: string | null;
  readonly automatic: boolean;
  /** ¿Puede quien consulta decidir el nivel pendiente? */
  readonly canDecide: boolean;
  readonly version: number;
}

export interface ApprovalPolicyView {
  readonly id: string;
  readonly documentType: string;
  readonly name: string;
  readonly conditions: ApprovalConditions;
  readonly levels: readonly ApprovalLevel[];
  readonly requires2fa: boolean;
  readonly priority: number;
  readonly isActive: boolean;
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly version: number;
}

export interface ApprovalRequestFilter {
  readonly status?: ApprovalStatus;
  readonly documentType?: string;
  readonly system?: ApprovalSystem;
  /** Solo las pedidas por esta persona. */
  readonly requestedBy?: string;
  /** Solo las que esta persona puede decidir ahora (bandeja). */
  readonly decidableBy?: { readonly userId: string; readonly roles: readonly string[] };
  readonly page: number;
  readonly pageSize: number;
}

/** Puerto de lectura (listados con SQL a medida). */
export interface ApprovalReadModel {
  listRequests(filter: ApprovalRequestFilter): Promise<Page<ApprovalRequestSummaryView>>;
  listPolicies(documentType?: string): Promise<ApprovalPolicyView[]>;
}

export const APPROVAL_READ_MODEL = Symbol('ApprovalReadModel');

// ─── Listados ────────────────────────────────────────────────────────────────

export type RequestScope = 'all' | 'to_decide' | 'mine';

export class ListApprovalRequestsQuery {
  constructor(
    readonly scope: RequestScope,
    readonly staff: AuthenticatedStaff,
    readonly filter: Omit<ApprovalRequestFilter, 'requestedBy' | 'decidableBy'>,
  ) {}
}

@QueryHandler(ListApprovalRequestsQuery)
export class ListApprovalRequestsHandler implements IQueryHandler<
  ListApprovalRequestsQuery,
  Page<ApprovalRequestSummaryView>
> {
  constructor(
    @Inject(APPROVAL_READ_MODEL) private readonly readModel: ApprovalReadModel,
    @Inject(APPROVER_DIRECTORY) private readonly directory: ApproverDirectory,
  ) {}

  async execute({
    scope,
    staff,
    filter,
  }: ListApprovalRequestsQuery): Promise<Page<ApprovalRequestSummaryView>> {
    if (scope === 'mine') return this.readModel.listRequests({ ...filter, requestedBy: staff.userId });
    if (scope === 'to_decide') {
      const roles = (await this.directory.rolesOf(staff.userId)) ?? [];
      return this.readModel.listRequests({
        ...filter,
        status: 'pending',
        decidableBy: { userId: staff.userId, roles },
      });
    }
    return this.readModel.listRequests(filter);
  }
}

export class ListApprovalPoliciesQuery {
  constructor(readonly documentType?: string) {}
}

@QueryHandler(ListApprovalPoliciesQuery)
export class ListApprovalPoliciesHandler implements IQueryHandler<
  ListApprovalPoliciesQuery,
  ApprovalPolicyView[]
> {
  constructor(@Inject(APPROVAL_READ_MODEL) private readonly readModel: ApprovalReadModel) {}

  execute({ documentType }: ListApprovalPoliciesQuery): Promise<ApprovalPolicyView[]> {
    return this.readModel.listPolicies(documentType);
  }
}

// ─── Detalle ─────────────────────────────────────────────────────────────────

export class GetApprovalRequestQuery {
  constructor(
    readonly requestId: string,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Lo ve quien puede decidir aprobaciones o quien la pidió; a los demás, 404. */
@QueryHandler(GetApprovalRequestQuery)
export class GetApprovalRequestHandler implements IQueryHandler<
  GetApprovalRequestQuery,
  Result<ApprovalRequestDetailView, DomainError>
> {
  constructor(
    @Inject(APPROVAL_REQUEST_REPOSITORY) private readonly requests: ApprovalRequestRepository,
    @Inject(APPROVER_DIRECTORY) private readonly directory: ApproverDirectory,
  ) {}

  async execute({
    requestId,
    staff,
  }: GetApprovalRequestQuery): Promise<Result<ApprovalRequestDetailView, DomainError>> {
    const request = await this.requests.findById(requestId);
    const allowed =
      request !== null &&
      (staff.permissions.includes(DECIDE_PERMISSION) || request.requestedBy.userId === staff.userId);
    if (!allowed) {
      return err(
        DomainError.notFound('approvals.not_found', 'La solicitud de aprobación no existe', { requestId }),
      );
    }
    const roles = (await this.directory.rolesOf(staff.userId)) ?? [];
    const props = request.snapshot();
    return ok({
      id: props.id,
      system: props.system,
      documentType: props.documentType,
      documentId: props.documentId,
      documentVersion: props.documentVersion,
      title: props.title,
      summary: props.summary,
      amountCents: props.amountCents,
      currency: props.currency,
      discountPercent: props.discountPercent,
      status: props.status,
      currentLevel: props.currentLevel,
      levelCount: props.levels.length,
      requestedBy: props.requestedBy,
      requestedAt: props.requestedAt,
      decidedAt: props.decidedAt,
      policy: props.policyName === null ? null : { id: props.policyId, name: props.policyName },
      levels: props.levels,
      requires2fa: props.requires2fa,
      decisions: props.decisions,
      cancelReason: props.cancelReason,
      automatic: request.automatic,
      canDecide:
        staff.permissions.includes(DECIDE_PERMISSION) &&
        request.canBeDecidedBy({ userId: staff.userId, roles }),
      version: props.version,
    });
  }
}
