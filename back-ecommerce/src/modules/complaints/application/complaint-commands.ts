import { Inject, Logger } from '@nestjs/common';
import {
  CommandHandler,
  EventsHandler,
  type ICommandHandler,
  type IEventHandler,
  type IQueryHandler,
  QueryHandler,
} from '@nestjs/cqrs';
import { complaintFiledV1, complaintUpdatedV1, createIntegrationEvent } from '@commerce/contracts';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { addBusinessDays, type IsoDate, limaDate } from '@commerce/peru';

import { HOLIDAY_CALENDAR, type HolidayCalendar } from '../../../shared/application/geography';
import { NOTIFIER, NotificationSentLater, type Notifier } from '../../../shared/application/notifications';
import { type OutboxMessage } from '../../../shared/application/outbox';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  Complaint,
  type ComplaintKind,
  type ComplaintProps,
  type ComplaintSheet,
  type ComplaintStatus,
  complaintYear,
  type Deadline,
  deadlineOf,
  DUE_SOON_DAYS,
  RESPONSE_BUSINESS_DAYS,
  validateSheet,
} from '../domain/complaint';
import { COMPLAINT_SOURCE, type ComplaintEmailKind, complaintNotification } from './complaint-notifications';
import {
  COMPLAINT_QUERIES,
  COMPLAINT_REPOSITORY,
  type ComplaintQueries,
  type ComplaintRepository,
  type ComplaintSummary,
} from './ports';

export interface RequestContext {
  readonly ip: string | null;
  readonly userAgent: string | null;
}

const notFound = () => DomainError.notFound('complaints.not_found', 'La hoja de reclamación no existe');

const versionMismatch = (current: number) =>
  DomainError.conflict(
    'complaints.version_mismatch',
    'Alguien más la cambió: recarga para ver la versión actual',
    {
      currentVersion: current,
    },
  );

/** Payload de `ComplaintFiled@1`, validado con su contrato (un evento inválido es un bug). */
export function complaintFiledMessage(complaint: ComplaintProps, eventId: string): OutboxMessage {
  const { sheet } = complaint;
  const event = createIntegrationEvent(
    complaintFiledV1,
    { eventId, occurredAt: complaint.filedAt },
    {
      complaintId: complaint.id,
      code: complaint.code,
      kind: sheet.kind,
      consumer: { ...sheet.consumer },
      good: { ...sheet.good, orderId: complaint.orderId },
      detail: sheet.detail,
      consumerRequest: sheet.consumerRequest,
      responseChannel: sheet.responseChannel,
      filedAt: complaint.filedAt.toISOString(),
      dueOn: complaint.dueOn,
    },
  );
  return {
    eventId,
    eventType: event.eventType,
    eventVersion: event.eventVersion,
    aggregateType: 'complaint',
    aggregateId: complaint.id,
    payload: event.payload,
    occurredAt: complaint.filedAt,
  };
}

/**
 * `ComplaintUpdated@1`: la hoja cambió de estado (revisión, respuesta o cierre). El ERP lo usa
 * en su gestión interna; la versión es la de la hoja ya guardada.
 */
export function complaintUpdatedMessage(complaint: ComplaintProps, eventId: string, at: Date): OutboxMessage {
  const event = createIntegrationEvent(
    complaintUpdatedV1,
    { eventId, occurredAt: at },
    {
      complaintId: complaint.id,
      code: complaint.code,
      status: complaint.status,
      response: complaint.response,
      respondedAt: complaint.respondedAt?.toISOString() ?? null,
      closedAt: complaint.closedAt?.toISOString() ?? null,
      version: complaint.version,
    },
  );
  return {
    eventId,
    eventType: event.eventType,
    eventVersion: event.eventVersion,
    aggregateType: 'complaint',
    aggregateId: complaint.id,
    payload: event.payload,
    occurredAt: at,
  };
}

/**
 * Envía la constancia o la respuesta por el módulo `notifications` y anota la fecha de envío.
 * Si el correo falla, la hoja queda registrada sin fecha: `notifications` lo reintenta y, si
 * sale después, `ComplaintNotificationSentLaterHandler` la anota; o el personal lo reenvía.
 */
abstract class ComplaintMailer {
  protected abstract readonly logger: Logger;

  constructor(
    protected readonly complaints: ComplaintRepository,
    protected readonly queries: ComplaintQueries,
    protected readonly notifier: Notifier,
    protected readonly clock: Clock,
  ) {}

  protected async deliver(
    complaint: Complaint,
    what: ComplaintEmailKind,
    idempotencyKey = `complaint_${what}:${complaint.id}`,
  ): Promise<Date | null> {
    let sent: boolean;
    try {
      const provider = await this.queries.providerIdentity();
      const outcome = await this.notifier.notify(
        complaintNotification(what, complaint.snapshot, provider, idempotencyKey),
      );
      sent = outcome.status === 'sent';
    } catch (error) {
      this.logger.error(
        { err: error, complaint: complaint.code },
        `No se pudo preparar el correo (${what}) de la hoja ${complaint.code}`,
      );
      return null;
    }
    if (!sent) return null;
    const sentAt = this.clock.now();
    if (what === 'acknowledgment') complaint.markAcknowledged(sentAt);
    else complaint.markResponseSent(sentAt);
    try {
      await this.complaints.save(complaint, complaint.version);
    } catch (error) {
      // El correo ya salió: solo falta anotarlo (otra operación cambió la hoja a la vez).
      this.logger.warn(
        { err: error, complaint: complaint.code },
        `Correo (${what}) de la hoja ${complaint.code} enviado sin registrar la fecha`,
      );
    }
    return sentAt;
  }
}

/**
 * La constancia o la respuesta salió en un reintento automático o un reenvío desde el registro
 * de envíos: se anota la fecha en la hoja si aún no la tenía.
 */
@EventsHandler(NotificationSentLater)
export class ComplaintNotificationSentLaterHandler implements IEventHandler<NotificationSentLater> {
  private readonly logger = new Logger(ComplaintNotificationSentLaterHandler.name);

  constructor(@Inject(COMPLAINT_REPOSITORY) private readonly complaints: ComplaintRepository) {}

  async handle(event: NotificationSentLater): Promise<void> {
    const what = (Object.keys(COMPLAINT_SOURCE) as ComplaintEmailKind[]).find(
      (kind) => COMPLAINT_SOURCE[kind] === event.source?.type,
    );
    if (what === undefined || event.source === null || event.source.id === null) return;
    try {
      const complaint = await this.complaints.findById(event.source.id);
      if (complaint === null) return;
      const { acknowledgmentSentAt, responseSentAt } = complaint.snapshot;
      if (what === 'acknowledgment') {
        if (acknowledgmentSentAt !== null) return;
        complaint.markAcknowledged(event.sentAt);
      } else {
        if (responseSentAt !== null) return;
        complaint.markResponseSent(event.sentAt);
      }
      await this.complaints.save(complaint, complaint.version);
    } catch (error) {
      this.logger.warn(
        { err: error, complaintId: event.source.id },
        'No se anotó el envío tardío del correo',
      );
    }
  }
}

// ─── Tienda: registrar y consultar ───────────────────────────────────────────

export interface FiledComplaint {
  readonly id: string;
  readonly code: string;
  readonly kind: ComplaintKind;
  readonly filedAt: Date;
  readonly dueOn: IsoDate;
  /** false si el correo falló: el personal puede reenviar la constancia. */
  readonly acknowledgmentSent: boolean;
}

export class FileComplaintCommand {
  constructor(
    readonly sheet: ComplaintSheet,
    readonly context: RequestContext,
  ) {}
}

/**
 * Registra la hoja sin exigir cuenta ni pedido (doc 06 §6.3): correlativo sin huecos, plazo de
 * 15 días hábiles, evento `ComplaintFiled` al outbox y **constancia inmediata** por correo.
 */
@CommandHandler(FileComplaintCommand)
export class FileComplaintHandler
  extends ComplaintMailer
  implements ICommandHandler<FileComplaintCommand, Result<FiledComplaint, DomainError>>
{
  protected readonly logger = new Logger(FileComplaintHandler.name);

  constructor(
    @Inject(COMPLAINT_REPOSITORY) complaints: ComplaintRepository,
    @Inject(COMPLAINT_QUERIES) queries: ComplaintQueries,
    @Inject(NOTIFIER) notifier: Notifier,
    @Inject(CLOCK) clock: Clock,
    @Inject(HOLIDAY_CALENDAR) private readonly holidays: HolidayCalendar,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {
    super(complaints, queries, notifier, clock);
  }

  async execute({ sheet, context }: FileComplaintCommand): Promise<Result<FiledComplaint, DomainError>> {
    const valid = validateSheet(sheet);
    if (!valid.ok) return valid;
    const now = this.clock.now();
    const today = limaDate(now);
    const holidays = await this.holidays.between(
      today,
      addBusinessDays(today, RESPONSE_BUSINESS_DAYS * 2, new Set()),
    );
    const orderNumber = valid.value.good.orderNumber;
    const orderId = orderNumber === null ? null : await this.queries.orderIdByNumber(orderNumber);
    const id = this.ids.next();
    const eventId = this.ids.next();
    const complaint = await this.complaints.file(
      complaintYear(now),
      (sequence) =>
        Complaint.file({
          id,
          sequence,
          sheet: valid.value,
          orderId,
          filedAt: now,
          holidays,
          ip: context.ip,
          userAgent: context.userAgent,
        }),
      (filed) => complaintFiledMessage(filed.snapshot, eventId),
    );
    const sentAt = await this.deliver(complaint, 'acknowledgment');
    const { code, filedAt, dueOn } = complaint.snapshot;
    return ok({ id, code, kind: valid.value.kind, filedAt, dueOn, acknowledgmentSent: sentAt !== null });
  }
}

export interface PublicComplaintView {
  readonly code: string;
  readonly kind: ComplaintKind;
  readonly status: ComplaintStatus;
  readonly filedAt: Date;
  readonly dueOn: IsoDate;
  readonly response: string | null;
  readonly respondedAt: Date | null;
}

export class LookupComplaintQuery {
  constructor(
    readonly code: string,
    readonly email: string,
  ) {}
}

/** El consumidor sigue su hoja con el correlativo y su correo (sin cuenta). */
@QueryHandler(LookupComplaintQuery)
export class LookupComplaintHandler implements IQueryHandler<
  LookupComplaintQuery,
  Result<PublicComplaintView, DomainError>
> {
  constructor(@Inject(COMPLAINT_REPOSITORY) private readonly complaints: ComplaintRepository) {}

  async execute({ code, email }: LookupComplaintQuery): Promise<Result<PublicComplaintView, DomainError>> {
    const complaint = await this.complaints.findByCode(code.trim());
    // Mismo error si no existe o el correo no coincide: no se revela qué correlativos existen.
    if (complaint === null || !complaint.belongsTo(email)) return err(notFound());
    const { kind } = complaint.snapshot.sheet;
    const { status, filedAt, dueOn, response, respondedAt } = complaint.snapshot;
    return ok({ code: complaint.code, kind, status, filedAt, dueOn, response, respondedAt });
  }
}

// ─── Backoffice: bandeja, revisión, respuesta y cierre ─────────────────────────

export type DeadlineFilter = 'overdue' | 'due_soon';

export class ListComplaintsQuery {
  constructor(
    readonly status: ComplaintStatus | null,
    readonly kind: ComplaintKind | null,
    readonly q: string | null,
    readonly deadline: DeadlineFilter | null,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(ListComplaintsQuery)
export class ListComplaintsHandler implements IQueryHandler<
  ListComplaintsQuery,
  { items: ComplaintSummary[]; total: number }
> {
  constructor(
    @Inject(COMPLAINT_QUERIES) private readonly queries: ComplaintQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: ListComplaintsQuery): Promise<{ items: ComplaintSummary[]; total: number }> {
    const now = this.clock.now();
    const today = limaDate(now);
    const shift = (days: number) =>
      new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const dueBetween =
      query.deadline === 'overdue'
        ? { from: null, to: shift(-1) }
        : query.deadline === 'due_soon'
          ? { from: today, to: shift(DUE_SOON_DAYS) }
          : null;
    const { items, total } = await this.queries.list({
      status: query.status,
      kind: query.kind,
      q: query.q?.trim() || null,
      dueBetween,
      page: query.page,
      pageSize: query.pageSize,
    });
    return {
      total,
      items: items.map((row) => {
        const deadline: Deadline = deadlineOf(row.dueOn, row.respondedAt, now);
        return { ...row, deadline: deadline.state, daysLeft: deadline.daysLeft };
      }),
    };
  }
}

export interface ComplaintDetail extends ComplaintProps {
  readonly deadline: Deadline;
}

export class GetComplaintQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetComplaintQuery)
export class GetComplaintHandler implements IQueryHandler<
  GetComplaintQuery,
  Result<ComplaintDetail, DomainError>
> {
  constructor(
    @Inject(COMPLAINT_REPOSITORY) private readonly complaints: ComplaintRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ id }: GetComplaintQuery): Promise<Result<ComplaintDetail, DomainError>> {
    const complaint = await this.complaints.findById(id);
    if (complaint === null) return err(notFound());
    return ok({ ...complaint.snapshot, deadline: complaint.deadline(this.clock.now()) });
  }
}

export interface ComplaintChange {
  readonly version: number;
}

async function load(
  complaints: ComplaintRepository,
  id: string,
  expectedVersion: number,
): Promise<Result<Complaint, DomainError>> {
  const complaint = await complaints.findById(id);
  if (complaint === null) return err(notFound());
  if (complaint.version !== expectedVersion) return err(versionMismatch(complaint.version));
  return ok(complaint);
}

export class StartComplaintReviewCommand {
  constructor(
    readonly id: string,
    readonly expectedVersion: number,
  ) {}
}

@CommandHandler(StartComplaintReviewCommand)
export class StartComplaintReviewHandler implements ICommandHandler<
  StartComplaintReviewCommand,
  Result<ComplaintChange, DomainError>
> {
  constructor(
    @Inject(COMPLAINT_REPOSITORY) private readonly complaints: ComplaintRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({
    id,
    expectedVersion,
  }: StartComplaintReviewCommand): Promise<Result<ComplaintChange, DomainError>> {
    const loaded = await load(this.complaints, id, expectedVersion);
    if (!loaded.ok) return loaded;
    const started = loaded.value.startReview();
    if (!started.ok) return started;
    const eventId = this.ids.next();
    const now = this.clock.now();
    await this.complaints.save(loaded.value, expectedVersion, (saved) =>
      complaintUpdatedMessage(saved.snapshot, eventId, now),
    );
    return ok({ version: loaded.value.version });
  }
}

export interface ComplaintAnswered extends ComplaintChange {
  /** Por correo solo si el consumidor lo eligió; false también si el envío falló. */
  readonly responseSent: boolean;
}

export class RespondToComplaintCommand {
  constructor(
    readonly id: string,
    readonly expectedVersion: number,
    readonly response: string,
    readonly staffId: string,
  ) {}
}

/** La respuesta queda registrada (definitiva) y se envía por el medio que eligió el consumidor. */
@CommandHandler(RespondToComplaintCommand)
export class RespondToComplaintHandler
  extends ComplaintMailer
  implements ICommandHandler<RespondToComplaintCommand, Result<ComplaintAnswered, DomainError>>
{
  protected readonly logger = new Logger(RespondToComplaintHandler.name);

  constructor(
    @Inject(COMPLAINT_REPOSITORY) complaints: ComplaintRepository,
    @Inject(COMPLAINT_QUERIES) queries: ComplaintQueries,
    @Inject(NOTIFIER) notifier: Notifier,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {
    super(complaints, queries, notifier, clock);
  }

  async execute({
    id,
    expectedVersion,
    response,
    staffId,
  }: RespondToComplaintCommand): Promise<Result<ComplaintAnswered, DomainError>> {
    const loaded = await load(this.complaints, id, expectedVersion);
    if (!loaded.ok) return loaded;
    const complaint = loaded.value;
    const now = this.clock.now();
    const answered = complaint.respond(response, staffId, now);
    if (!answered.ok) return answered;
    const eventId = this.ids.next();
    await this.complaints.save(complaint, expectedVersion, (saved) =>
      complaintUpdatedMessage(saved.snapshot, eventId, now),
    );
    const sentAt = complaint.respondsByEmail ? await this.deliver(complaint, 'response') : null;
    return ok({ version: complaint.version, responseSent: sentAt !== null });
  }
}

export class CloseComplaintCommand {
  constructor(
    readonly id: string,
    readonly expectedVersion: number,
  ) {}
}

@CommandHandler(CloseComplaintCommand)
export class CloseComplaintHandler implements ICommandHandler<
  CloseComplaintCommand,
  Result<ComplaintChange, DomainError>
> {
  constructor(
    @Inject(COMPLAINT_REPOSITORY) private readonly complaints: ComplaintRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({
    id,
    expectedVersion,
  }: CloseComplaintCommand): Promise<Result<ComplaintChange, DomainError>> {
    const loaded = await load(this.complaints, id, expectedVersion);
    if (!loaded.ok) return loaded;
    const now = this.clock.now();
    const closed = loaded.value.close(now);
    if (!closed.ok) return closed;
    const eventId = this.ids.next();
    await this.complaints.save(loaded.value, expectedVersion, (saved) =>
      complaintUpdatedMessage(saved.snapshot, eventId, now),
    );
    return ok({ version: loaded.value.version });
  }
}

export type { ComplaintEmailKind };

export class ResendComplaintEmailCommand {
  constructor(
    readonly id: string,
    readonly what: ComplaintEmailKind,
  ) {}
}

export interface ComplaintEmailSent extends ComplaintChange {
  readonly sentAt: Date;
}

/** Reenvío manual de la constancia o de la respuesta (si el correo falló o el consumidor lo pide). */
@CommandHandler(ResendComplaintEmailCommand)
export class ResendComplaintEmailHandler
  extends ComplaintMailer
  implements ICommandHandler<ResendComplaintEmailCommand, Result<ComplaintEmailSent, DomainError>>
{
  protected readonly logger = new Logger(ResendComplaintEmailHandler.name);

  constructor(
    @Inject(COMPLAINT_REPOSITORY) complaints: ComplaintRepository,
    @Inject(COMPLAINT_QUERIES) queries: ComplaintQueries,
    @Inject(NOTIFIER) notifier: Notifier,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {
    super(complaints, queries, notifier, clock);
  }

  async execute({ id, what }: ResendComplaintEmailCommand): Promise<Result<ComplaintEmailSent, DomainError>> {
    const complaint = await this.complaints.findById(id);
    if (complaint === null) return err(notFound());
    if (what === 'response') {
      if (complaint.snapshot.response === null) {
        return err(DomainError.businessRule('complaints.not_answered', 'La hoja aún no tiene respuesta'));
      }
      if (!complaint.respondsByEmail) {
        return err(
          DomainError.businessRule(
            'complaints.response_by_address',
            'El consumidor pidió la respuesta en su domicilio, no por correo',
          ),
        );
      }
    }
    // Envío nuevo (clave nueva): el consumidor puede pedirlo de nuevo aunque ya haya salido.
    const sentAt = await this.deliver(
      complaint,
      what,
      `complaint_${what}:${complaint.id}:resend:${this.ids.next()}`,
    );
    if (sentAt === null) {
      return err(
        DomainError.businessRule(
          'complaints.email_failed',
          'No se pudo enviar el correo: inténtalo más tarde',
        ),
      );
    }
    return ok({ version: complaint.version, sentAt });
  }
}
