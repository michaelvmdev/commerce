import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { createIntegrationEvent, customerAnonymizedV1 } from '@commerce/contracts';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { addBusinessDays, type IsoDate, limaDate } from '@commerce/peru';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { HOLIDAY_CALENDAR, type HolidayCalendar } from '../../../shared/application/geography';
import { type OutboxMessage } from '../../../shared/application/outbox';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { EmailAddress } from '../domain/contact';
import {
  anonymizedEmail,
  ARCO_RESPONSE_BUSINESS_DAYS,
  DataSubjectRequest,
  type DataSubjectRequestChannel,
  type DataSubjectRequestProps,
  type DataSubjectRequestStatus,
  type DataSubjectRequestType,
  ensureCanAnonymize,
  isOverdue,
} from '../domain/data-subject-request';
import { CUSTOMER_REPOSITORY, type CustomerRepository } from '../domain/repositories';
import { PASSWORD_HASHER, type PasswordHasher } from './ports';
import {
  DATA_SUBJECT_REQUEST_QUERIES,
  DATA_SUBJECT_REQUEST_REPOSITORY,
  type DataSubject,
  type DataSubjectRequestQueries,
  type DataSubjectRequestRepository,
  type DataSubjectRequestRow,
  PERSONAL_DATA_VAULT,
  type PersonalDataExport,
  type PersonalDataVault,
} from './privacy-ports';

/**
 * Derechos ARCO (Ley 29733, doc 08 §2.2). El titular con cuenta descarga sus datos (acceso) y
 * elimina su cuenta (cancelación) solo; la rectificación es editar el perfil y la oposición,
 * revocar consentimientos. Lo que llega por otro canal lo registra y atiende el personal.
 */

const SELF_ACCESS_RESPONSE = 'El titular descargó sus datos desde su cuenta.';
const SELF_CANCELLATION_RESPONSE =
  'Cuenta eliminada a pedido del titular: sus datos personales fueron anonimizados. Se conservan ' +
  'los comprobantes, el Libro de Reclamaciones y los consentimientos otorgados, por obligación legal.';

const requestNotFound = () => DomainError.notFound('customers.request_not_found', 'La solicitud no existe');

/** `CustomerAnonymized@1` al outbox: el ERP anonimiza lo suyo de esos pedidos. */
export function customerAnonymizedMessage(
  request: DataSubjectRequestProps,
  paidOrderIds: readonly string[],
  eventId: string,
  at: Date,
): OutboxMessage {
  const event = createIntegrationEvent(
    customerAnonymizedV1,
    { eventId, occurredAt: at },
    {
      requestId: request.id,
      customerId: request.customerId,
      orderIds: [...paidOrderIds],
      anonymizedAt: at.toISOString(),
    },
  );
  return {
    eventId,
    eventType: event.eventType,
    eventVersion: event.eventVersion,
    aggregateType: 'data_subject_request',
    aggregateId: request.id,
    payload: event.payload,
    occurredAt: at,
  };
}

/** Pasos comunes: plazo con feriados y anonimización con su evento. */
abstract class PrivacyHandler {
  constructor(
    protected readonly requests: DataSubjectRequestRepository,
    protected readonly vault: PersonalDataVault,
    protected readonly holidays: HolidayCalendar,
    protected readonly clock: Clock,
    protected readonly ids: IdGenerator,
  ) {}

  protected async receive(input: {
    customerId: string | null;
    email: string;
    type: DataSubjectRequestType;
    channel: DataSubjectRequestChannel;
    details: string | null;
    now: Date;
  }): Promise<Result<DataSubjectRequest, DomainError>> {
    const today = limaDate(input.now);
    const holidays = await this.holidays.between(
      today,
      addBusinessDays(today, ARCO_RESPONSE_BUSINESS_DAYS[input.type] * 2, new Set()),
    );
    return DataSubjectRequest.receive({
      id: this.ids.next(),
      receivedAt: input.now,
      holidays,
      ...input,
    });
  }

  /** Comprueba que nada esté en curso y anonimiza en una transacción con la solicitud completada. */
  protected async anonymize(
    request: DataSubjectRequest,
    expectedVersion: number | null,
    response: string,
    staffId: string | null,
    now: Date,
  ): Promise<Result<{ paidOrderIds: readonly string[] }, DomainError>> {
    const subject: DataSubject = { customerId: request.customerId, email: request.email };
    const allowed = ensureCanAnonymize(await this.vault.obligations(subject));
    if (!allowed.ok) return allowed;
    const completed = request.complete(response, staffId, now);
    if (!completed.ok) return completed;
    const eventId = this.ids.next();
    const result = await this.vault.anonymize({
      subject,
      request,
      expectedVersion,
      replacementEmail: anonymizedEmail(request.customerId ?? request.snapshot().id),
      now,
      event: (paidOrderIds) => customerAnonymizedMessage(request.snapshot(), paidOrderIds, eventId, now),
    });
    return ok(result);
  }
}

// ─── El titular, desde su cuenta ──────────────────────────────────────────────

export class ExportMyDataCommand {
  constructor(readonly customerId: string) {}
}

@CommandHandler(ExportMyDataCommand)
export class ExportMyDataHandler
  extends PrivacyHandler
  implements ICommandHandler<ExportMyDataCommand, Result<PersonalDataExport, DomainError>>
{
  constructor(
    @Inject(DATA_SUBJECT_REQUEST_REPOSITORY) requests: DataSubjectRequestRepository,
    @Inject(PERSONAL_DATA_VAULT) vault: PersonalDataVault,
    @Inject(HOLIDAY_CALENDAR) holidays: HolidayCalendar,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
  ) {
    super(requests, vault, holidays, clock, ids);
  }

  async execute(cmd: ExportMyDataCommand): Promise<Result<PersonalDataExport, DomainError>> {
    const customer = await this.customers.findById(cmd.customerId);
    if (customer === null || !customer.isActive) {
      return err(DomainError.notFound('customers.not_found', 'La cuenta no existe'));
    }
    const now = this.clock.now();
    const request = await this.receive({
      customerId: customer.id,
      email: customer.email,
      type: 'access',
      channel: 'self_service',
      details: null,
      now,
    });
    if (!request.ok) return request;
    const data = await this.vault.export({ customerId: customer.id, email: customer.email }, now);
    const completed = request.value.complete(SELF_ACCESS_RESPONSE, null, now);
    if (!completed.ok) return completed;
    await this.requests.create(request.value);
    return ok(data);
  }
}

export class CancelMyAccountCommand {
  constructor(
    readonly customerId: string,
    readonly password: string,
    readonly reason: string | null,
  ) {}
}

@CommandHandler(CancelMyAccountCommand)
export class CancelMyAccountHandler
  extends PrivacyHandler
  implements ICommandHandler<CancelMyAccountCommand, Result<{ requestId: string }, DomainError>>
{
  constructor(
    @Inject(DATA_SUBJECT_REQUEST_REPOSITORY) requests: DataSubjectRequestRepository,
    @Inject(PERSONAL_DATA_VAULT) vault: PersonalDataVault,
    @Inject(HOLIDAY_CALENDAR) holidays: HolidayCalendar,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
  ) {
    super(requests, vault, holidays, clock, ids);
  }

  async execute(cmd: CancelMyAccountCommand): Promise<Result<{ requestId: string }, DomainError>> {
    const customer = await this.customers.findById(cmd.customerId);
    if (customer === null || !customer.isActive) {
      return err(DomainError.notFound('customers.not_found', 'La cuenta no existe'));
    }
    // Volver a pedir la contraseña: un token robado no basta para borrar la cuenta.
    if (!(await this.hasher.verify(customer.passwordHash, cmd.password))) {
      return err(DomainError.validation('customers.wrong_password', 'La contraseña no es correcta'));
    }
    const now = this.clock.now();
    const request = await this.receive({
      customerId: customer.id,
      email: customer.email,
      type: 'cancellation',
      channel: 'self_service',
      details: cmd.reason,
      now,
    });
    if (!request.ok) return request;
    const done = await this.anonymize(request.value, null, SELF_CANCELLATION_RESPONSE, null, now);
    if (!done.ok) return done;
    return ok({ requestId: request.value.snapshot().id });
  }
}

// ─── El personal: solicitudes por otros canales ───────────────────────────────

export interface DataSubjectRequestChange {
  readonly id: string;
  readonly version: number;
  readonly status: DataSubjectRequestStatus;
}

function change(request: DataSubjectRequest): DataSubjectRequestChange {
  const s = request.snapshot();
  return { id: s.id, version: s.version, status: s.status };
}

export class RegisterDataSubjectRequestCommand {
  constructor(
    readonly type: DataSubjectRequestType,
    readonly email: string,
    readonly details: string | null,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(RegisterDataSubjectRequestCommand)
export class RegisterDataSubjectRequestHandler
  extends PrivacyHandler
  implements
    ICommandHandler<
      RegisterDataSubjectRequestCommand,
      Result<DataSubjectRequestChange & { dueOn: IsoDate; customerId: string | null }, DomainError>
    >
{
  constructor(
    @Inject(DATA_SUBJECT_REQUEST_REPOSITORY) requests: DataSubjectRequestRepository,
    @Inject(PERSONAL_DATA_VAULT) vault: PersonalDataVault,
    @Inject(HOLIDAY_CALENDAR) holidays: HolidayCalendar,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
  ) {
    super(requests, vault, holidays, clock, ids);
  }

  async execute(
    cmd: RegisterDataSubjectRequestCommand,
  ): Promise<Result<DataSubjectRequestChange & { dueOn: IsoDate; customerId: string | null }, DomainError>> {
    const email = EmailAddress.create(cmd.email);
    if (!email.ok) return email;
    // Se vincula a la cuenta con ese correo, si existe (la identidad la verifica el personal).
    const customer = await this.customers.findByEmail(email.value);
    const request = await this.receive({
      customerId: customer?.id ?? null,
      email: email.value.value,
      type: cmd.type,
      channel: 'staff',
      details: cmd.details,
      now: this.clock.now(),
    });
    if (!request.ok) return request;
    await this.requests.create(request.value);
    const s = request.value.snapshot();
    return ok({ ...change(request.value), dueOn: s.dueOn, customerId: s.customerId });
  }
}

abstract class ChangeRequestHandler extends PrivacyHandler {
  protected async load(id: string, version: number): Promise<Result<DataSubjectRequest, DomainError>> {
    const request = await this.requests.findById(id);
    if (request === null) return err(requestNotFound());
    if (request.version !== version) {
      return err(
        DomainError.conflict('customers.request_version_mismatch', 'Otra persona cambió la solicitud', {
          currentVersion: request.version,
        }),
      );
    }
    return ok(request);
  }

  protected async store(
    request: DataSubjectRequest,
    expectedVersion: number,
  ): Promise<DataSubjectRequestChange> {
    await this.requests.save(request, expectedVersion);
    request.persistedAs(expectedVersion + 1);
    return change(request);
  }
}

export class StartDataSubjectRequestCommand {
  constructor(
    readonly id: string,
    readonly version: number,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(StartDataSubjectRequestCommand)
export class StartDataSubjectRequestHandler
  extends ChangeRequestHandler
  implements ICommandHandler<StartDataSubjectRequestCommand, Result<DataSubjectRequestChange, DomainError>>
{
  constructor(
    @Inject(DATA_SUBJECT_REQUEST_REPOSITORY) requests: DataSubjectRequestRepository,
    @Inject(PERSONAL_DATA_VAULT) vault: PersonalDataVault,
    @Inject(HOLIDAY_CALENDAR) holidays: HolidayCalendar,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
  ) {
    super(requests, vault, holidays, clock, ids);
  }

  async execute(cmd: StartDataSubjectRequestCommand): Promise<Result<DataSubjectRequestChange, DomainError>> {
    const found = await this.load(cmd.id, cmd.version);
    if (!found.ok) return found;
    const started = found.value.start(cmd.staff.userId);
    if (!started.ok) return started;
    return ok(await this.store(found.value, cmd.version));
  }
}

export class CompleteDataSubjectRequestCommand {
  constructor(
    readonly id: string,
    readonly version: number,
    readonly response: string,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/**
 * Atiende la solicitud con su respuesta. Si es de **cancelación**, además anonimiza al titular
 * (su cuenta y los pedidos con su correo) en la misma transacción.
 */
@CommandHandler(CompleteDataSubjectRequestCommand)
export class CompleteDataSubjectRequestHandler
  extends ChangeRequestHandler
  implements ICommandHandler<CompleteDataSubjectRequestCommand, Result<DataSubjectRequestChange, DomainError>>
{
  constructor(
    @Inject(DATA_SUBJECT_REQUEST_REPOSITORY) requests: DataSubjectRequestRepository,
    @Inject(PERSONAL_DATA_VAULT) vault: PersonalDataVault,
    @Inject(HOLIDAY_CALENDAR) holidays: HolidayCalendar,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
  ) {
    super(requests, vault, holidays, clock, ids);
  }

  async execute(
    cmd: CompleteDataSubjectRequestCommand,
  ): Promise<Result<DataSubjectRequestChange, DomainError>> {
    const found = await this.load(cmd.id, cmd.version);
    if (!found.ok) return found;
    const request = found.value;
    const now = this.clock.now();
    if (request.type !== 'cancellation') {
      const completed = request.complete(cmd.response, cmd.staff.userId, now);
      if (!completed.ok) return completed;
      return ok(await this.store(request, cmd.version));
    }
    const done = await this.anonymize(request, cmd.version, cmd.response, cmd.staff.userId, now);
    if (!done.ok) return done;
    request.persistedAs(cmd.version + 1);
    return ok(change(request));
  }
}

export class RejectDataSubjectRequestCommand {
  constructor(
    readonly id: string,
    readonly version: number,
    readonly response: string,
    readonly staff: AuthenticatedStaff,
  ) {}
}

@CommandHandler(RejectDataSubjectRequestCommand)
export class RejectDataSubjectRequestHandler
  extends ChangeRequestHandler
  implements ICommandHandler<RejectDataSubjectRequestCommand, Result<DataSubjectRequestChange, DomainError>>
{
  constructor(
    @Inject(DATA_SUBJECT_REQUEST_REPOSITORY) requests: DataSubjectRequestRepository,
    @Inject(PERSONAL_DATA_VAULT) vault: PersonalDataVault,
    @Inject(HOLIDAY_CALENDAR) holidays: HolidayCalendar,
    @Inject(CLOCK) clock: Clock,
    @Inject(ID_GENERATOR) ids: IdGenerator,
  ) {
    super(requests, vault, holidays, clock, ids);
  }

  async execute(
    cmd: RejectDataSubjectRequestCommand,
  ): Promise<Result<DataSubjectRequestChange, DomainError>> {
    const found = await this.load(cmd.id, cmd.version);
    if (!found.ok) return found;
    const rejected = found.value.reject(cmd.response, cmd.staff.userId, this.clock.now());
    if (!rejected.ok) return rejected;
    return ok(await this.store(found.value, cmd.version));
  }
}

// ─── Consultas del backoffice ─────────────────────────────────────────────────

export interface DataSubjectRequestView extends DataSubjectRequestProps {
  readonly overdue: boolean;
}

export class ListDataSubjectRequestsQuery {
  constructor(
    readonly status: DataSubjectRequestStatus | null,
    readonly type: DataSubjectRequestType | null,
    readonly overdue: boolean,
    readonly q: string | null,
    readonly page: number,
    readonly pageSize: number,
  ) {}
}

@QueryHandler(ListDataSubjectRequestsQuery)
export class ListDataSubjectRequestsHandler implements IQueryHandler<
  ListDataSubjectRequestsQuery,
  { items: (DataSubjectRequestRow & { overdue: boolean })[]; total: number }
> {
  constructor(
    @Inject(DATA_SUBJECT_REQUEST_QUERIES) private readonly queries: DataSubjectRequestQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    query: ListDataSubjectRequestsQuery,
  ): Promise<{ items: (DataSubjectRequestRow & { overdue: boolean })[]; total: number }> {
    const today = limaDate(this.clock.now());
    const result = await this.queries.list({
      status: query.status,
      type: query.type,
      overdueBefore: query.overdue ? today : null,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
    });
    return {
      total: result.total,
      items: result.items.map((row) => ({ ...row, overdue: isOverdue(row, today) })),
    };
  }
}

export class GetDataSubjectRequestQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(GetDataSubjectRequestQuery)
export class GetDataSubjectRequestHandler implements IQueryHandler<
  GetDataSubjectRequestQuery,
  Result<DataSubjectRequestView, DomainError>
> {
  constructor(
    @Inject(DATA_SUBJECT_REQUEST_REPOSITORY) private readonly requests: DataSubjectRequestRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetDataSubjectRequestQuery): Promise<Result<DataSubjectRequestView, DomainError>> {
    const request = await this.requests.findById(query.id);
    if (request === null) return err(requestNotFound());
    const s = request.snapshot();
    return ok({ ...s, overdue: isOverdue(s, limaDate(this.clock.now())) });
  }
}

/** Los datos del titular de una solicitud, para enviárselos (derecho de acceso por otro canal). */
export class ExportDataSubjectRequestQuery {
  constructor(readonly id: string) {}
}

@QueryHandler(ExportDataSubjectRequestQuery)
export class ExportDataSubjectRequestHandler implements IQueryHandler<
  ExportDataSubjectRequestQuery,
  Result<PersonalDataExport, DomainError>
> {
  constructor(
    @Inject(DATA_SUBJECT_REQUEST_REPOSITORY) private readonly requests: DataSubjectRequestRepository,
    @Inject(PERSONAL_DATA_VAULT) private readonly vault: PersonalDataVault,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: ExportDataSubjectRequestQuery): Promise<Result<PersonalDataExport, DomainError>> {
    const request = await this.requests.findById(query.id);
    if (request === null) return err(requestNotFound());
    return ok(
      await this.vault.export({ customerId: request.customerId, email: request.email }, this.clock.now()),
    );
  }
}
