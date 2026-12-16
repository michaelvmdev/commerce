import { Inject, Injectable } from '@nestjs/common';
import { CommandHandler, EventBus, type ICommandHandler } from '@nestjs/cqrs';
import { type ApprovalFacts, selectApprovalPolicy } from '@commerce/contracts';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { ApprovalPolicy, type ApprovalPolicyInput } from '../domain/approval-policy';
import {
  type ApprovalClosedEvent,
  ApprovalRequest,
  type ApprovalStatus,
  type ApprovalSystem,
  type DecisionValue,
  type StaffRef,
  type SummaryLine,
} from '../domain/approval-request';
import {
  APPROVAL_POLICY_REPOSITORY,
  APPROVAL_REQUEST_REPOSITORY,
  APPROVER_DIRECTORY,
  type ApprovalPolicyRepository,
  type ApprovalRequestRepository,
  type ApproverDirectory,
} from '../domain/repositories';
import { closedEvents, decisionOutbox, policiesOutbox } from './integration-events';

/**
 * Aviso dentro del ERP cuando una solicitud termina. Los módulos que piden aprobaciones (compras,
 * tesorería…) lo escuchan con `@EventsHandler(ApprovalRequestClosed)` y siguen su flujo.
 */
export class ApprovalRequestClosed {
  constructor(
    readonly requestId: string,
    readonly system: ApprovalSystem,
    readonly documentType: string,
    readonly documentId: string,
    readonly documentVersion: number | null,
    readonly outcome: Exclude<ApprovalStatus, 'pending'>,
    readonly automatic: boolean,
    readonly decidedBy: StaffRef | null,
    readonly comment: string | null,
  ) {}
}

export interface ApprovalRef {
  readonly id: string;
  readonly status: ApprovalStatus;
  readonly version: number;
}

const notFound = (requestId: string) =>
  DomainError.notFound('approvals.not_found', 'La solicitud de aprobación no existe', { requestId });

const versionMismatch = (expected: number, current: number) =>
  DomainError.conflict('approvals.version_mismatch', 'La solicitud cambió desde que la abriste; recárgala', {
    expectedVersion: expected,
    currentVersion: current,
  });

/** Datos para abrir una solicitud (desde un módulo del ERP o por un evento del e-commerce). */
export interface OpenRequestInput {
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
}

/**
 * Lógica compartida por los casos de uso: elegir la política vigente, guardar con el outbox y
 * avisar dentro del proceso cuando una solicitud termina.
 */
@Injectable()
export class ApprovalWorkflow {
  constructor(
    @Inject(APPROVAL_POLICY_REPOSITORY) private readonly policies: ApprovalPolicyRepository,
    @Inject(APPROVAL_REQUEST_REPOSITORY) private readonly requests: ApprovalRequestRepository,
    @Inject(CLOCK) readonly clock: Clock,
    @Inject(ID_GENERATOR) readonly ids: IdGenerator,
    private readonly eventBus: EventBus,
  ) {}

  /** Abre la solicitud con la política que rige hoy (fecha de Lima); sin política, se aprueba sola. */
  async open(input: OpenRequestInput): Promise<Result<ApprovalRequest, DomainError>> {
    const now = this.clock.now();
    const facts: ApprovalFacts = { amountCents: input.amountCents, discountPercent: input.discountPercent };
    const candidates = (await this.policies.findByDocumentType(input.documentType)).filter(
      (policy) => policy.isActive,
    );
    const policy = selectApprovalPolicy(candidates, facts, limaDate(now));
    const opened = ApprovalRequest.open({
      ...input,
      policy:
        policy === null
          ? null
          : { id: policy.id, name: policy.name, levels: policy.levels, requires2fa: policy.requires2fa },
      now,
    });
    if (!opened.ok) return opened;
    await this.save(opened.value);
    return opened;
  }

  /** Guarda (con `ApprovalDecided` en el outbox si es del e-commerce) y avisa los cierres. */
  async save(request: ApprovalRequest): Promise<void> {
    const closed = closedEvents(request);
    await this.requests.save(request, decisionOutbox(request, closed, this.ids));
    for (const event of closed) this.eventBus.publish(this.toClosed(request, event));
  }

  private toClosed(request: ApprovalRequest, event: ApprovalClosedEvent): ApprovalRequestClosed {
    const props = request.snapshot();
    return new ApprovalRequestClosed(
      props.id,
      props.system,
      props.documentType,
      props.documentId,
      props.documentVersion,
      event.outcome,
      event.automatic,
      event.decidedBy,
      event.comment,
    );
  }
}

// ─── Pedir una aprobación (módulos del ERP) ─────────────────────────────────

export class RequestApprovalCommand {
  constructor(readonly input: Omit<OpenRequestInput, 'id' | 'system'>) {}
}

@CommandHandler(RequestApprovalCommand)
export class RequestApprovalHandler implements ICommandHandler<
  RequestApprovalCommand,
  Result<ApprovalRef, DomainError>
> {
  constructor(
    private readonly workflow: ApprovalWorkflow,
    @Inject(APPROVAL_REQUEST_REPOSITORY) private readonly requests: ApprovalRequestRepository,
  ) {}

  async execute({ input }: RequestApprovalCommand): Promise<Result<ApprovalRef, DomainError>> {
    const pending = await this.requests.findPendingFor('erp', input.documentType, input.documentId);
    if (pending !== null) {
      return err(
        DomainError.conflict('approvals.already_pending', 'Ese documento ya tiene una aprobación pendiente', {
          requestId: pending.id,
        }),
      );
    }
    const opened = await this.workflow.open({ ...input, id: this.workflow.ids.next(), system: 'erp' });
    if (!opened.ok) return opened;
    return ok({ id: opened.value.id, status: opened.value.status, version: 0 });
  }
}

// ─── Decidir ─────────────────────────────────────────────────────────────────

export class DecideApprovalCommand {
  constructor(
    readonly requestId: string,
    readonly expectedVersion: number,
    readonly decision: DecisionValue,
    readonly comment: string | null,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(DecideApprovalCommand)
export class DecideApprovalHandler implements ICommandHandler<
  DecideApprovalCommand,
  Result<ApprovalRef, DomainError>
> {
  constructor(
    private readonly workflow: ApprovalWorkflow,
    @Inject(APPROVAL_REQUEST_REPOSITORY) private readonly requests: ApprovalRequestRepository,
    @Inject(APPROVER_DIRECTORY) private readonly directory: ApproverDirectory,
  ) {}

  async execute(command: DecideApprovalCommand): Promise<Result<ApprovalRef, DomainError>> {
    const request = await this.requests.findById(command.requestId);
    if (request === null) return err(notFound(command.requestId));
    if (request.version !== command.expectedVersion) {
      return err(versionMismatch(command.expectedVersion, request.version));
    }
    // Los roles se leen de la BD, no del token: un rol quitado hace un minuto ya no aprueba.
    const roles = (await this.directory.rolesOf(command.staff.userId)) ?? [];
    const decided = request.decide({
      decider: {
        userId: command.staff.userId,
        name: command.staff.name,
        roles,
        usedSecondFactor: command.staff.amr.includes('otp'),
      },
      decision: command.decision,
      comment: command.comment,
      now: this.workflow.clock.now(),
    });
    if (!decided.ok) return decided;
    await this.workflow.save(request);
    return ok({ id: request.id, status: request.status, version: request.version + 1 });
  }
}

// ─── Cancelar (quien la pidió, solo las del ERP) ────────────────────────────

export class CancelApprovalCommand {
  constructor(
    readonly requestId: string,
    readonly expectedVersion: number,
    readonly reason: string | null,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(CancelApprovalCommand)
export class CancelApprovalHandler implements ICommandHandler<
  CancelApprovalCommand,
  Result<ApprovalRef, DomainError>
> {
  constructor(
    private readonly workflow: ApprovalWorkflow,
    @Inject(APPROVAL_REQUEST_REPOSITORY) private readonly requests: ApprovalRequestRepository,
  ) {}

  async execute(command: CancelApprovalCommand): Promise<Result<ApprovalRef, DomainError>> {
    const request = await this.requests.findById(command.requestId);
    if (request === null) return err(notFound(command.requestId));
    if (request.requestedBy.userId !== command.staff.userId) {
      return err(DomainError.forbidden('approvals.not_requester', 'Solo quien la pidió puede retirarla'));
    }
    if (request.system !== 'erp') {
      return err(
        DomainError.conflict(
          'approvals.cancel_from_origin',
          'Esta solicitud se retira desde el e-commerce (volviendo la promoción a borrador)',
        ),
      );
    }
    if (request.version !== command.expectedVersion) {
      return err(versionMismatch(command.expectedVersion, request.version));
    }
    const cancelled = request.cancel({
      by: { userId: command.staff.userId, name: command.staff.name },
      reason: command.reason,
      now: this.workflow.clock.now(),
    });
    if (!cancelled.ok) return cancelled;
    await this.workflow.save(request);
    return ok({ id: request.id, status: request.status, version: request.version + 1 });
  }
}

// ─── Políticas ───────────────────────────────────────────────────────────────

export interface PolicyRef {
  readonly id: string;
  readonly version: number;
}

/** Guarda la política y, si es de un documento del e-commerce, publica la foto de su tipo. */
abstract class PolicyCommandSupport {
  constructor(
    protected readonly policies: ApprovalPolicyRepository,
    protected readonly clock: Clock,
    protected readonly ids: IdGenerator,
  ) {}

  protected async persist(policy: ApprovalPolicy): Promise<void> {
    const siblings = (await this.policies.findByDocumentType(policy.documentType)).filter(
      (other) => other.id !== policy.id,
    );
    const all = [...siblings, policy].sort((a, b) => a.name.localeCompare(b.name));
    await this.policies.save(policy, policiesOutbox(policy.documentType, all, this.ids, this.clock.now()));
  }
}

export class CreateApprovalPolicyCommand {
  constructor(
    readonly documentType: string,
    readonly definition: ApprovalPolicyInput,
  ) {}
}

@CommandHandler(CreateApprovalPolicyCommand)
export class CreateApprovalPolicyHandler
  extends PolicyCommandSupport
  implements ICommandHandler<CreateApprovalPolicyCommand, Result<PolicyRef, DomainError>>
{
  constructor(
    @Inject(APPROVAL_POLICY_REPOSITORY) policies: ApprovalPolicyRepository,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
  ) {
    super(policies, clock, ids);
  }

  async execute(command: CreateApprovalPolicyCommand): Promise<Result<PolicyRef, DomainError>> {
    const created = ApprovalPolicy.create({
      id: this.ids.next(),
      documentType: command.documentType,
      definition: command.definition,
    });
    if (!created.ok) return created;
    await this.persist(created.value);
    return ok({ id: created.value.id, version: 0 });
  }
}

export class UpdateApprovalPolicyCommand {
  constructor(
    readonly policyId: string,
    readonly expectedVersion: number,
    readonly definition: ApprovalPolicyInput,
  ) {}
}

@CommandHandler(UpdateApprovalPolicyCommand)
export class UpdateApprovalPolicyHandler
  extends PolicyCommandSupport
  implements ICommandHandler<UpdateApprovalPolicyCommand, Result<PolicyRef, DomainError>>
{
  constructor(
    @Inject(APPROVAL_POLICY_REPOSITORY) policies: ApprovalPolicyRepository,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
  ) {
    super(policies, clock, ids);
  }

  async execute(command: UpdateApprovalPolicyCommand): Promise<Result<PolicyRef, DomainError>> {
    const policy = await this.policies.findById(command.policyId);
    if (policy === null) {
      return err(
        DomainError.notFound('approvals.policy_not_found', 'La política no existe', {
          policyId: command.policyId,
        }),
      );
    }
    if (policy.version !== command.expectedVersion) {
      return err(
        DomainError.conflict(
          'approvals.version_mismatch',
          'La política cambió desde que la abriste; recárgala',
          {
            expectedVersion: command.expectedVersion,
            currentVersion: policy.version,
          },
        ),
      );
    }
    const changed = policy.update(command.definition);
    if (!changed.ok) return changed;
    if (!changed.value) return ok({ id: policy.id, version: policy.version });
    await this.persist(policy);
    return ok({ id: policy.id, version: policy.version + 1 });
  }
}
