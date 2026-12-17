import { Inject, Injectable } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type IntegrationEvent } from '@commerce/contracts';
import {
  type Clock,
  ConcurrencyConflictError,
  DomainError,
  err,
  type IdGenerator,
  ok,
  type Result,
} from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  type EcommerceEventHandler,
  type EcommerceEventOutcome,
} from '../../../shared/application/ecommerce-events';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  type CaseStatus,
  ComplaintCase,
  type ComplaintCaseProps,
  type ComplaintKind,
  type Deadline,
  deadlineOf,
  DUE_SOON_DAYS,
  type ManualActionKind,
  shiftDate,
  type StaffRef,
} from '../domain/complaint-case';
import {
  type AssigneeFilter,
  COMPLAINT_ASSIGNEES,
  COMPLAINT_CASE_QUERIES,
  COMPLAINT_CASE_REPOSITORY,
  type ComplaintAssignees,
  type ComplaintCaseQueries,
  type ComplaintCaseRepository,
  type ComplaintCaseRow,
} from './ports';

const notFound = () =>
  err(DomainError.notFound('complaints.not_found', 'No encontramos esa hoja de reclamación'));
const versionMismatch = (current: number) =>
  err(
    DomainError.conflict(
      'complaints.version_mismatch',
      'Alguien más la cambió: recarga para ver la versión actual',
      {
        currentVersion: current,
      },
    ),
  );

export type ComplaintCaseView = ComplaintCaseProps & { readonly deadline: Deadline };

const view = (complaintCase: ComplaintCase, now: Date): ComplaintCaseView => ({
  ...complaintCase.snapshot(),
  deadline: complaintCase.deadline(now),
});

const staffRef = (staff: AuthenticatedStaff): StaffRef => ({ userId: staff.userId, name: staff.name });

// ─── E-commerce ─────────────────────────────────────────────────────────────

/**
 * `ComplaintFiled` abre la gestión interna (repetida = `duplicate`) y `ComplaintUpdated` proyecta
 * el estado de la hoja en la tienda (versión vista = `duplicate`, anterior = `stale`; si la hoja
 * aún no llegó → conflicto y la tienda reintenta).
 */
@Injectable()
export class ComplaintEvents implements EcommerceEventHandler {
  readonly eventTypes = ['ComplaintFiled', 'ComplaintUpdated'] as const;

  constructor(
    @Inject(COMPLAINT_CASE_REPOSITORY) private readonly cases: ComplaintCaseRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handle(event: IntegrationEvent): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if (event.eventType === 'ComplaintFiled') {
      const p = event.payload;
      if ((await this.cases.findByExternal(p.complaintId)) !== null) return ok('duplicate');
      const opened = ComplaintCase.open({
        id: this.ids.next(),
        sheet: {
          complaintId: p.complaintId,
          code: p.code,
          kind: p.kind,
          consumer: {
            name: p.consumer.name,
            email: p.consumer.email,
            documentType: p.consumer.documentType,
            documentNumber: p.consumer.documentNumber,
            phone: p.consumer.phone,
            isMinor: p.consumer.isMinor,
          },
          good: { ...p.good },
          detail: p.detail,
          consumerRequest: p.consumerRequest,
          responseChannel: p.responseChannel,
          filedAt: new Date(p.filedAt),
          dueOn: p.dueOn,
        },
        now: this.clock.now(),
      });
      return ok((await this.cases.create(opened)) ? 'applied' : 'duplicate');
    }
    if (event.eventType === 'ComplaintUpdated') {
      const p = event.payload;
      const complaintCase = await this.cases.findByExternal(p.complaintId);
      if (complaintCase === null) {
        return err(
          DomainError.conflict('complaints.case_not_received', 'Aún no llega la hoja de este reclamo', {
            complaintId: p.complaintId,
          }),
        );
      }
      const expectedVersion = complaintCase.version;
      const outcome = complaintCase.syncFromStore(
        {
          status: p.status,
          response: p.response,
          respondedAt: p.respondedAt === null ? null : new Date(p.respondedAt),
          closedAt: p.closedAt === null ? null : new Date(p.closedAt),
          version: p.version,
        },
        { actionId: this.ids.next(), now: this.clock.now() },
      );
      if (outcome !== 'applied') return ok(outcome);
      try {
        await this.cases.save(complaintCase, expectedVersion);
      } catch (error) {
        if (!(error instanceof ConcurrencyConflictError)) throw error;
        // Otra entrega o un cambio del personal al mismo tiempo: la tienda reintenta.
        return err(DomainError.conflict('complaints.version_mismatch', 'La hoja cambió mientras tanto'));
      }
      return ok('applied');
    }
    return err(DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`));
  }
}

// ─── Gestión ────────────────────────────────────────────────────────────────

export class AssignComplaintCaseCommand {
  constructor(
    readonly caseId: string,
    readonly version: number,
    /** null quita el responsable. */
    readonly assigneeUserId: string | null,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Responsable de la hoja: un usuario activo con `erp:complaints.manage`. */
@CommandHandler(AssignComplaintCaseCommand)
export class AssignComplaintCaseHandler implements ICommandHandler<
  AssignComplaintCaseCommand,
  Result<ComplaintCaseView, DomainError>
> {
  constructor(
    @Inject(COMPLAINT_CASE_REPOSITORY) private readonly cases: ComplaintCaseRepository,
    @Inject(COMPLAINT_ASSIGNEES) private readonly assignees: ComplaintAssignees,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: AssignComplaintCaseCommand): Promise<Result<ComplaintCaseView, DomainError>> {
    const complaintCase = await this.cases.findById(command.caseId);
    if (complaintCase === null) return notFound();
    if (complaintCase.version !== command.version) return versionMismatch(complaintCase.version);
    let assignee: StaffRef | null = null;
    if (command.assigneeUserId !== null) {
      assignee = await this.assignees.find(command.assigneeUserId);
      if (assignee === null) {
        return err(
          DomainError.validation(
            'complaints.invalid_assignee',
            'El responsable debe ser un usuario activo que gestione reclamos',
            { userId: command.assigneeUserId },
          ),
        );
      }
    }
    const now = this.clock.now();
    const changed = complaintCase.assign(assignee, {
      actionId: this.ids.next(),
      by: staffRef(command.staff),
      now,
    });
    if (!changed.ok) return changed;
    if (changed.value) await this.cases.save(complaintCase, command.version);
    return ok(view(complaintCase, now));
  }
}

export class RecordComplaintActionCommand {
  constructor(
    readonly caseId: string,
    readonly kind: ManualActionKind,
    readonly note: string,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/** Historial de la gestión (solo inserción): no necesita la versión que vio el usuario. */
@CommandHandler(RecordComplaintActionCommand)
export class RecordComplaintActionHandler implements ICommandHandler<
  RecordComplaintActionCommand,
  Result<ComplaintCaseView, DomainError>
> {
  constructor(
    @Inject(COMPLAINT_CASE_REPOSITORY) private readonly cases: ComplaintCaseRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: RecordComplaintActionCommand): Promise<Result<ComplaintCaseView, DomainError>> {
    const complaintCase = await this.cases.findById(command.caseId);
    if (complaintCase === null) return notFound();
    const now = this.clock.now();
    const recorded = complaintCase.addAction({
      id: this.ids.next(),
      kind: command.kind,
      note: command.note,
      by: staffRef(command.staff),
      now,
    });
    if (!recorded.ok) return recorded;
    await this.cases.save(complaintCase, complaintCase.version);
    return ok(view(complaintCase, now));
  }
}

// ─── Consultas ──────────────────────────────────────────────────────────────

export interface ComplaintCaseListFilter {
  readonly status: CaseStatus | null;
  readonly kind: ComplaintKind | null;
  readonly assignee: AssigneeFilter;
  readonly deadline: 'overdue' | 'due_soon' | null;
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export type ComplaintCaseListRow = ComplaintCaseRow & { readonly deadline: Deadline };

export class ListComplaintCasesQuery {
  constructor(readonly filter: ComplaintCaseListFilter) {}
}

/** Bandeja con semáforo: sin responder primero, por vencimiento. */
@QueryHandler(ListComplaintCasesQuery)
export class ListComplaintCasesHandler implements IQueryHandler<
  ListComplaintCasesQuery,
  { items: ComplaintCaseListRow[]; total: number }
> {
  constructor(
    @Inject(COMPLAINT_CASE_QUERIES) private readonly queries: ComplaintCaseQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    filter,
  }: ListComplaintCasesQuery): Promise<{ items: ComplaintCaseListRow[]; total: number }> {
    const now = this.clock.now();
    const today = limaDate(now);
    const dueBetween =
      filter.deadline === 'overdue'
        ? { from: null, to: shiftDate(today, -1) }
        : filter.deadline === 'due_soon'
          ? { from: today, to: shiftDate(today, DUE_SOON_DAYS) }
          : null;
    const { deadline: _deadline, ...rest } = filter;
    const result = await this.queries.list({ ...rest, dueBetween });
    return {
      total: result.total,
      items: result.items.map((row) => ({
        ...row,
        deadline: deadlineOf(row.dueOn, row.respondedAt, now),
      })),
    };
  }
}

export class GetComplaintCaseQuery {
  constructor(readonly caseId: string) {}
}

@QueryHandler(GetComplaintCaseQuery)
export class GetComplaintCaseHandler implements IQueryHandler<
  GetComplaintCaseQuery,
  Result<ComplaintCaseView, DomainError>
> {
  constructor(
    @Inject(COMPLAINT_CASE_REPOSITORY) private readonly cases: ComplaintCaseRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetComplaintCaseQuery): Promise<Result<ComplaintCaseView, DomainError>> {
    const complaintCase = await this.cases.findById(query.caseId);
    return complaintCase === null ? notFound() : ok(view(complaintCase, this.clock.now()));
  }
}
