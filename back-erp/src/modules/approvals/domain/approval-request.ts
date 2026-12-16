import { AggregateRoot, DomainError, err, ok, type Result } from '@commerce/kernel';
import { type ApprovalLevel } from './approval-policy';

/**
 * Solicitud de aprobación de un documento (OC, lote de pago, promoción del e-commerce…). Guarda
 * los niveles de la política con la que se abrió: si la política cambia después, la solicitud no.
 * Cada nivel se aprueba con la decisión de una persona que tenga uno de sus roles; un rechazo en
 * cualquier nivel la cierra. **Nadie decide lo que pidió** (también lo impide un trigger) y nadie
 * decide dos niveles de la misma solicitud.
 */

export type ApprovalSystem = 'erp' | 'ecommerce';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export type DecisionValue = 'approved' | 'rejected';

export interface StaffRef {
  readonly userId: string;
  readonly name: string;
}

export interface SummaryLine {
  readonly label: string;
  readonly value: string;
}

export interface ApprovalDecisionRecord {
  readonly level: number;
  readonly decidedBy: StaffRef;
  readonly decision: DecisionValue;
  readonly comment: string | null;
  readonly decidedAt: Date;
}

/** Política elegida al abrir la solicitud (null = ninguna aplica: se aprueba sola). */
export interface AppliedPolicy {
  readonly id: string;
  readonly name: string;
  readonly levels: readonly ApprovalLevel[];
  readonly requires2fa: boolean;
}

export interface ApprovalRequestProps {
  readonly id: string;
  readonly system: ApprovalSystem;
  readonly documentType: string;
  readonly documentId: string;
  readonly documentVersion: number | null;
  readonly title: string;
  readonly summary: readonly SummaryLine[];
  readonly amountCents: number | null;
  readonly currency: 'PEN' | 'USD' | null;
  readonly discountPercent: number | null;
  readonly requestedBy: StaffRef;
  readonly requestedAt: Date;
  readonly policyId: string | null;
  readonly policyName: string | null;
  readonly levels: readonly ApprovalLevel[];
  readonly requires2fa: boolean;
  readonly status: ApprovalStatus;
  readonly currentLevel: number;
  readonly decisions: readonly ApprovalDecisionRecord[];
  readonly decidedAt: Date | null;
  readonly cancelReason: string | null;
  readonly version: number;
}

/** Quien intenta decidir: sus roles vigentes (de la BD) y si entró con 2FA. */
export interface Decider extends StaffRef {
  readonly roles: readonly string[];
  readonly usedSecondFactor: boolean;
}

/** Se registra cuando la solicitud termina (aprobada, rechazada o cancelada). */
export interface ApprovalClosedEvent {
  readonly eventType: 'approvals.request_closed';
  readonly aggregateId: string;
  readonly occurredAt: Date;
  readonly outcome: Exclude<ApprovalStatus, 'pending'>;
  readonly automatic: boolean;
  readonly decidedBy: StaffRef | null;
  readonly comment: string | null;
}

export const APPROVAL_REQUEST_LIMITS = { title: 200, summaryLines: 40, comment: 1_000 } as const;

const forbidden = (code: string, message: string) => err(DomainError.forbidden(code, message));

export class ApprovalRequest extends AggregateRoot {
  private constructor(private props: ApprovalRequestProps) {
    super(props.id);
  }

  /** Abre la solicitud con la política que rige; sin política, queda aprobada al instante. */
  static open(input: {
    readonly id: string;
    readonly system: ApprovalSystem;
    readonly documentType: string;
    readonly documentId: string;
    readonly documentVersion: number | null;
    readonly title: string;
    readonly summary: readonly SummaryLine[];
    readonly amountCents: number | null;
    readonly currency: 'PEN' | 'USD' | null;
    readonly discountPercent: number | null;
    readonly requestedBy: StaffRef;
    readonly policy: AppliedPolicy | null;
    readonly now: Date;
  }): Result<ApprovalRequest, DomainError> {
    const title = input.title.trim();
    if (title.length === 0 || title.length > APPROVAL_REQUEST_LIMITS.title) {
      return err(DomainError.validation('approvals.invalid_title', 'El título es obligatorio (máx. 200)'));
    }
    if (input.summary.length > APPROVAL_REQUEST_LIMITS.summaryLines) {
      return err(DomainError.validation('approvals.invalid_summary', 'Hasta 40 líneas de resumen'));
    }
    if (input.amountCents !== null && (!Number.isSafeInteger(input.amountCents) || input.amountCents < 0)) {
      return err(DomainError.validation('approvals.invalid_amount', 'Monto inválido'));
    }
    if (
      input.discountPercent !== null &&
      (!Number.isFinite(input.discountPercent) || input.discountPercent < 0 || input.discountPercent > 100)
    ) {
      return err(DomainError.validation('approvals.invalid_discount', 'El descuento va de 0 a 100 %'));
    }
    const policy = input.policy;
    const request = new ApprovalRequest({
      id: input.id,
      system: input.system,
      documentType: input.documentType,
      documentId: input.documentId,
      documentVersion: input.documentVersion,
      title,
      summary: input.summary,
      amountCents: input.amountCents,
      currency: input.currency,
      discountPercent: input.discountPercent === null ? null : Math.round(input.discountPercent * 100) / 100,
      requestedBy: input.requestedBy,
      requestedAt: input.now,
      policyId: policy?.id ?? null,
      policyName: policy?.name ?? null,
      levels: policy?.levels ?? [],
      requires2fa: policy?.requires2fa ?? false,
      status: policy === null ? 'approved' : 'pending',
      currentLevel: 1,
      decisions: [],
      decidedAt: policy === null ? input.now : null,
      cancelReason: null,
      version: 0,
    });
    if (policy === null) request.closed('approved', input.now, null, null);
    return ok(request);
  }

  static restore(props: ApprovalRequestProps): ApprovalRequest {
    return new ApprovalRequest(props);
  }

  get status(): ApprovalStatus {
    return this.props.status;
  }
  get version(): number {
    return this.props.version;
  }
  get system(): ApprovalSystem {
    return this.props.system;
  }
  get requestedBy(): StaffRef {
    return this.props.requestedBy;
  }
  /** Se aprobó sola porque ninguna política la exigía. */
  get automatic(): boolean {
    return this.props.status === 'approved' && this.props.policyId === null;
  }

  snapshot(): ApprovalRequestProps {
    return this.props;
  }

  /** Nivel que espera decisión (null si ya no está pendiente). */
  pendingLevel(): ApprovalLevel | null {
    if (this.props.status !== 'pending') return null;
    return this.props.levels[this.props.currentLevel - 1] ?? null;
  }

  /** ¿Puede esta persona decidir ahora? (mismas reglas que `decide`, sin el 2FA). */
  canBeDecidedBy(decider: Pick<Decider, 'userId' | 'roles'>): boolean {
    return this.whyCannotDecide(decider) === null;
  }

  decide(input: {
    readonly decider: Decider;
    readonly decision: DecisionValue;
    readonly comment: string | null;
    readonly now: Date;
  }): Result<void, DomainError> {
    const reason = this.whyCannotDecide(input.decider);
    if (reason !== null) return err(reason);
    if (this.props.requires2fa && !input.decider.usedSecondFactor) {
      return forbidden(
        'approvals.second_factor_required',
        'Esta aprobación exige haber iniciado sesión con 2FA',
      );
    }
    const comment = input.comment?.trim() || null;
    if (comment !== null && comment.length > APPROVAL_REQUEST_LIMITS.comment) {
      return err(
        DomainError.validation('approvals.invalid_comment', 'El comentario admite 1 000 caracteres'),
      );
    }
    if (input.decision === 'rejected' && comment === null) {
      return err(
        DomainError.validation(
          'approvals.comment_required',
          'Al rechazar, explica el motivo en el comentario',
        ),
      );
    }
    const decidedBy = { userId: input.decider.userId, name: input.decider.name };
    const record: ApprovalDecisionRecord = {
      level: this.props.currentLevel,
      decidedBy,
      decision: input.decision,
      comment,
      decidedAt: input.now,
    };
    const decisions = [...this.props.decisions, record];
    const lastLevel = this.props.currentLevel >= this.props.levels.length;
    if (input.decision === 'rejected' || lastLevel) {
      this.props = { ...this.props, decisions, status: input.decision, decidedAt: input.now };
      this.closed(input.decision, input.now, decidedBy, comment);
    } else {
      this.props = { ...this.props, decisions, currentLevel: this.props.currentLevel + 1 };
    }
    return ok(undefined);
  }

  /** Retira una solicitud pendiente (quien la pidió, o el sistema de origen). */
  cancel(input: {
    readonly by: StaffRef;
    readonly reason: string | null;
    readonly now: Date;
  }): Result<void, DomainError> {
    if (this.props.status !== 'pending') {
      return err(DomainError.conflict('approvals.not_pending', 'La solicitud ya no está pendiente'));
    }
    const reason = input.reason?.trim() || null;
    if (reason !== null && reason.length > APPROVAL_REQUEST_LIMITS.comment) {
      return err(DomainError.validation('approvals.invalid_comment', 'El motivo admite 1 000 caracteres'));
    }
    this.props = { ...this.props, status: 'cancelled', decidedAt: input.now, cancelReason: reason };
    this.closed('cancelled', input.now, input.by, reason);
    return ok(undefined);
  }

  private whyCannotDecide(decider: Pick<Decider, 'userId' | 'roles'>): DomainError | null {
    const level = this.pendingLevel();
    if (level === null) {
      return DomainError.conflict('approvals.not_pending', 'La solicitud ya no está pendiente');
    }
    if (decider.userId === this.props.requestedBy.userId) {
      return DomainError.forbidden('approvals.own_request', 'Nadie aprueba lo que pidió');
    }
    if (this.props.decisions.some((decision) => decision.decidedBy.userId === decider.userId)) {
      return DomainError.forbidden(
        'approvals.already_decided',
        'Ya decidiste un nivel de esta solicitud: el siguiente lo decide otra persona',
      );
    }
    if (!level.roles.some((role) => decider.roles.includes(role))) {
      return DomainError.forbidden(
        'approvals.not_an_approver',
        `Este nivel lo decide: ${level.roles.join(', ')}`,
      );
    }
    return null;
  }

  private closed(
    outcome: Exclude<ApprovalStatus, 'pending'>,
    now: Date,
    decidedBy: StaffRef | null,
    comment: string | null,
  ): void {
    const event: ApprovalClosedEvent = {
      eventType: 'approvals.request_closed',
      aggregateId: this.props.id,
      occurredAt: now,
      outcome,
      automatic: decidedBy === null,
      decidedBy,
      comment,
    };
    this.record(event);
  }
}
