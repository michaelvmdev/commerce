import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { SUPPORT_PRIORITIES, type SupportPriority } from '@commerce/contracts';
import { type IsoDate } from '@commerce/peru';

import { pausedWorkingMinutes, type SlaPolicy, slaDueDates, slaState, type SlaState } from './sla';

/**
 * Ticket de atención al cliente (doc 21 §2–§3): una conversación con un cliente o invitado sobre un
 * tema, con o sin pedido. Estados `open` ⇄ `pending` → `solved` → `closed`; la conversación es
 * inmutable (los mensajes nuevos se acumulan en `newMessages` y el repositorio los inserta).
 */

export const TICKET_CHANNELS = ['web', 'email', 'whatsapp', 'phone'] as const;
export type TicketChannel = (typeof TICKET_CHANNELS)[number];

export const TICKET_STATUSES = ['open', 'pending', 'solved', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_CATEGORIES = [
  'order_status',
  'shipping',
  'returns',
  'payments',
  'product',
  'invoice',
  'account',
  'other',
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export { SUPPORT_PRIORITIES as TICKET_PRIORITIES };
export type TicketPriority = SupportPriority;

/** Estado al que deja el ticket una respuesta del personal. */
export type ReplyStatus = 'open' | 'pending' | 'solved';

export type MessageKind = 'message' | 'note' | 'event';
export type MessageAuthor = 'customer' | 'staff' | 'system';
export type MessageChannel = TicketChannel | 'backoffice' | 'system';

export const SUPPORT_LIMITS = {
  subjectMin: 3,
  subjectMax: 150,
  bodyMax: 10_000,
  nameMax: 200,
  emailMax: 254,
  /** Un ticket resuelto sin respuesta del cliente se cierra a los 7 días. */
  autoCloseDays: 7,
} as const;

const DAY_MS = 86_400_000;

export interface TicketEvent {
  readonly type: 'status' | 'priority' | 'category' | 'assignee';
  readonly from: string | null;
  readonly to: string | null;
}

export interface NewTicketMessage {
  readonly id: string;
  readonly kind: MessageKind;
  readonly authorKind: MessageAuthor;
  readonly authorName: string;
  readonly staffId: string | null;
  readonly channel: MessageChannel;
  readonly body: string;
  readonly event: TicketEvent | null;
  readonly inboundEmailId: string | null;
  readonly createdAt: Date;
}

export interface Requester {
  readonly customerId: string | null;
  readonly name: string;
  readonly email: string;
}

export interface StaffActor {
  readonly staffId: string;
  readonly name: string;
}

export interface TicketProps {
  readonly id: string;
  readonly number: number;
  readonly channel: TicketChannel;
  readonly status: TicketStatus;
  readonly category: TicketCategory;
  readonly priority: TicketPriority;
  readonly subject: string;
  readonly requester: Requester;
  readonly orderId: string | null;
  readonly assigneeStaffId: string | null;
  readonly assigneeName: string | null;
  readonly createdByStaffId: string | null;
  readonly previousTicketId: string | null;
  readonly slaPolicy: SlaPolicy;
  readonly firstResponseDueAt: Date;
  readonly resolutionDueAt: Date;
  readonly firstRespondedAt: Date | null;
  readonly pendingSince: Date | null;
  readonly pausedMinutes: number;
  readonly solvedAt: Date | null;
  readonly closedAt: Date | null;
  readonly lastCustomerMessageAt: Date | null;
  readonly lastStaffMessageAt: Date | null;
  readonly createdAt: Date;
  readonly version: number;
}

export interface OpenTicketInput {
  readonly id: string;
  readonly number: number;
  readonly messageId: string;
  readonly channel: TicketChannel;
  readonly subject: string;
  readonly category: string;
  readonly priority?: string;
  readonly body: string;
  readonly requester: Requester;
  readonly orderId: string | null;
  /** Quien lo registra desde el backoffice (WhatsApp, teléfono); obligatorio en esos canales. */
  readonly registeredBy: StaffActor | null;
  readonly previousTicketId: string | null;
  readonly inboundEmailId: string | null;
  readonly slaPolicy: SlaPolicy;
  readonly holidays: ReadonlySet<IsoDate>;
  readonly at: Date;
}

export interface TicketSla {
  readonly firstResponse: { readonly dueAt: Date; readonly state: SlaState };
  readonly resolution: { readonly dueAt: Date; readonly state: SlaState };
}

const invalid = (field: string, message: string) =>
  err(DomainError.validation(`support.invalid_${field}`, message, { field }));
const closed = () => err(DomainError.conflict('support.ticket_closed', 'El ticket está cerrado'));

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Texto recortado dentro de los límites, o null. */
export function messageBody(text: string): string | null {
  const body = text.replace(/\r\n?/g, '\n').trim();
  return body.length >= 1 && body.length <= SUPPORT_LIMITS.bodyMax ? body : null;
}

export function ticketCode(number: number): string {
  return `TCK-${String(number).padStart(6, '0')}`;
}

/** `TCK-000123`, `tck-123` o `123` → 123. */
export function parseTicketCode(value: string): number | null {
  const match = /^(?:TCK-?)?0*(\d{1,12})$/i.exec(value.trim());
  if (match === null) return null;
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function isTicketCategory(value: string): value is TicketCategory {
  return (TICKET_CATEGORIES as readonly string[]).includes(value);
}

export function isTicketPriority(value: string): value is TicketPriority {
  return (SUPPORT_PRIORITIES as readonly string[]).includes(value);
}

export function validRequester(requester: Requester): Result<Requester, DomainError> {
  const name = requester.name.replace(/\s+/g, ' ').trim();
  if (name.length === 0 || name.length > SUPPORT_LIMITS.nameMax) {
    return invalid('name', 'Escribe tu nombre (hasta 200 caracteres)');
  }
  const email = requester.email.trim().toLowerCase();
  if (email.length > SUPPORT_LIMITS.emailMax || !EMAIL.test(email)) {
    return invalid('email', 'Escribe un correo válido');
  }
  return ok({ customerId: requester.customerId, name, email });
}

export class SupportTicket {
  private readonly pending: NewTicketMessage[] = [];

  private constructor(private props: TicketProps) {}

  static open(input: OpenTicketInput): Result<SupportTicket, DomainError> {
    const subject = input.subject.replace(/\s+/g, ' ').trim();
    if (subject.length < SUPPORT_LIMITS.subjectMin || subject.length > SUPPORT_LIMITS.subjectMax) {
      return invalid('subject', 'Escribe el asunto (de 3 a 150 caracteres)');
    }
    if (!isTicketCategory(input.category)) return invalid('category', 'Elige un tema de la lista');
    const priority = input.priority ?? 'normal';
    if (!isTicketPriority(priority)) return invalid('priority', 'Prioridad no válida');
    const body = messageBody(input.body);
    if (body === null) return invalid('body', 'Escribe tu mensaje (hasta 10 000 caracteres)');
    const requester = validRequester(input.requester);
    if (!requester.ok) return requester;
    const byStaff = input.channel === 'whatsapp' || input.channel === 'phone';
    if (byStaff && input.registeredBy === null) {
      return invalid('channel', 'Los tickets por WhatsApp o teléfono los registra el personal');
    }
    const due = slaDueDates(input.at, priority, input.slaPolicy, 0, input.holidays);
    const ticket = new SupportTicket({
      id: input.id,
      number: input.number,
      channel: input.channel,
      status: 'open',
      category: input.category,
      priority,
      subject,
      requester: requester.value,
      orderId: input.orderId,
      assigneeStaffId: null,
      assigneeName: null,
      createdByStaffId: input.registeredBy?.staffId ?? null,
      previousTicketId: input.previousTicketId,
      slaPolicy: input.slaPolicy,
      firstResponseDueAt: due.firstResponseDueAt,
      resolutionDueAt: due.resolutionDueAt,
      firstRespondedAt: null,
      pendingSince: null,
      pausedMinutes: 0,
      solvedAt: null,
      closedAt: null,
      lastCustomerMessageAt: input.at,
      lastStaffMessageAt: null,
      createdAt: input.at,
      version: 0,
    });
    ticket.pending.push({
      id: input.messageId,
      kind: 'message',
      authorKind: 'customer',
      authorName: requester.value.name,
      staffId: input.registeredBy?.staffId ?? null,
      channel: input.channel,
      body,
      event: null,
      inboundEmailId: input.inboundEmailId,
      createdAt: input.at,
    });
    return ok(ticket);
  }

  static restore(props: TicketProps): SupportTicket {
    return new SupportTicket({ ...props });
  }

  get snapshot(): TicketProps {
    return this.props;
  }

  get id(): string {
    return this.props.id;
  }

  get number(): number {
    return this.props.number;
  }

  get code(): string {
    return ticketCode(this.props.number);
  }

  get status(): TicketStatus {
    return this.props.status;
  }

  get version(): number {
    return this.props.version;
  }

  /** Mensajes agregados desde que se cargó (el repositorio los inserta y los vacía). */
  get newMessages(): readonly NewTicketMessage[] {
    return this.pending;
  }

  persisted(version: number): void {
    this.props = { ...this.props, version };
    this.pending.length = 0;
  }

  /** Solo el dueño de la cuenta o, si fue invitado, ve el ticket por su enlace. */
  belongsToCustomer(customerId: string): boolean {
    return this.props.requester.customerId === customerId;
  }

  sla(now: Date): TicketSla {
    const p = this.props;
    const waiting = p.status === 'pending';
    return {
      firstResponse: {
        dueAt: p.firstResponseDueAt,
        state: slaState(p.firstResponseDueAt, p.firstRespondedAt, now),
      },
      resolution: {
        dueAt: p.resolutionDueAt,
        state: slaState(p.resolutionDueAt, p.solvedAt, now, waiting),
      },
    };
  }

  /**
   * Mensaje del cliente (web, correo o registrado por el personal desde WhatsApp/teléfono). En
   * `pending` o `solved` vuelve el ticket a `open` y corre la resolución lo que estuvo en espera.
   */
  addCustomerMessage(input: {
    readonly id: string;
    readonly body: string;
    readonly channel: TicketChannel;
    readonly authorName?: string;
    readonly registeredBy?: StaffActor | null;
    readonly inboundEmailId?: string | null;
    readonly eventId: string;
    readonly holidays: ReadonlySet<IsoDate>;
    readonly at: Date;
  }): Result<void, DomainError> {
    if (this.props.status === 'closed') return closed();
    const body = messageBody(input.body);
    if (body === null) return invalid('body', 'Escribe tu mensaje (hasta 10 000 caracteres)');
    const byStaff = input.channel === 'whatsapp' || input.channel === 'phone';
    const registeredBy = input.registeredBy ?? null;
    if (byStaff && registeredBy === null) {
      return invalid('channel', 'Los mensajes por WhatsApp o teléfono los registra el personal');
    }
    this.pending.push({
      id: input.id,
      kind: 'message',
      authorKind: 'customer',
      authorName: (input.authorName ?? this.props.requester.name).trim() || this.props.requester.name,
      staffId: registeredBy?.staffId ?? null,
      channel: input.channel,
      body,
      event: null,
      inboundEmailId: input.inboundEmailId ?? null,
      createdAt: input.at,
    });
    this.props = { ...this.props, lastCustomerMessageAt: input.at };
    if (this.props.status !== 'open') {
      this.moveTo('open', null, input.eventId, input.holidays, input.at);
    }
    return ok(undefined);
  }

  /** Respuesta pública del personal; puede dejar el ticket abierto, esperando al cliente o resuelto. */
  reply(input: {
    readonly id: string;
    readonly body: string;
    readonly by: StaffActor;
    readonly status: ReplyStatus;
    readonly eventId: string;
    readonly holidays: ReadonlySet<IsoDate>;
    readonly at: Date;
  }): Result<void, DomainError> {
    if (this.props.status === 'closed') return closed();
    const body = messageBody(input.body);
    if (body === null) return invalid('body', 'Escribe la respuesta (hasta 10 000 caracteres)');
    this.pending.push({
      id: input.id,
      kind: 'message',
      authorKind: 'staff',
      authorName: input.by.name,
      staffId: input.by.staffId,
      channel: 'backoffice',
      body,
      event: null,
      inboundEmailId: null,
      createdAt: input.at,
    });
    this.props = {
      ...this.props,
      firstRespondedAt: this.props.firstRespondedAt ?? input.at,
      lastStaffMessageAt: input.at,
    };
    if (input.status !== this.props.status) {
      this.moveTo(input.status, input.by, input.eventId, input.holidays, input.at);
    }
    return ok(undefined);
  }

  /** Nota interna: también en un ticket cerrado (no cambia nada más). */
  addNote(input: {
    readonly id: string;
    readonly body: string;
    readonly by: StaffActor;
    readonly at: Date;
  }): Result<void, DomainError> {
    const body = messageBody(input.body);
    if (body === null) return invalid('body', 'Escribe la nota (hasta 10 000 caracteres)');
    this.pending.push({
      id: input.id,
      kind: 'note',
      authorKind: 'staff',
      authorName: input.by.name,
      staffId: input.by.staffId,
      channel: 'backoffice',
      body,
      event: null,
      inboundEmailId: null,
      createdAt: input.at,
    });
    return ok(undefined);
  }

  /** Asigna a quien lo pide o deja el ticket sin responsable. Sin cambios, no hace nada. */
  assign(
    assignee: StaffActor | null,
    by: StaffActor,
    eventId: string,
    at: Date,
  ): Result<boolean, DomainError> {
    if (this.props.status === 'closed') return closed();
    const to = assignee?.staffId ?? null;
    if (to === this.props.assigneeStaffId) return ok(false);
    this.pushEvent(
      eventId,
      by,
      { type: 'assignee', from: this.props.assigneeName, to: assignee?.name ?? null },
      at,
    );
    this.props = { ...this.props, assigneeStaffId: to, assigneeName: assignee?.name ?? null };
    return ok(true);
  }

  /** Cambiar la prioridad recalcula los plazos desde la creación (con la política del ticket). */
  changePriority(
    value: string,
    by: StaffActor,
    eventId: string,
    holidays: ReadonlySet<IsoDate>,
    at: Date,
  ): Result<boolean, DomainError> {
    if (this.props.status === 'closed') return closed();
    if (!isTicketPriority(value)) return invalid('priority', 'Prioridad no válida');
    if (value === this.props.priority) return ok(false);
    this.pushEvent(eventId, by, { type: 'priority', from: this.props.priority, to: value }, at);
    const due = slaDueDates(
      this.props.createdAt,
      value,
      this.props.slaPolicy,
      this.props.pausedMinutes,
      holidays,
    );
    this.props = { ...this.props, priority: value, ...due };
    return ok(true);
  }

  changeCategory(value: string, by: StaffActor, eventId: string, at: Date): Result<boolean, DomainError> {
    if (this.props.status === 'closed') return closed();
    if (!isTicketCategory(value)) return invalid('category', 'Elige un tema de la lista');
    if (value === this.props.category) return ok(false);
    this.pushEvent(eventId, by, { type: 'category', from: this.props.category, to: value }, at);
    this.props = { ...this.props, category: value };
    return ok(true);
  }

  /** Resolver sin escribir al cliente (p. ej. lo resolvió por teléfono). */
  solve(
    by: StaffActor,
    eventId: string,
    holidays: ReadonlySet<IsoDate>,
    at: Date,
  ): Result<void, DomainError> {
    if (this.props.status === 'closed') return closed();
    if (this.props.status === 'solved') {
      return err(DomainError.conflict('support.already_solved', 'El ticket ya está resuelto'));
    }
    this.moveTo('solved', by, eventId, holidays, at);
    return ok(undefined);
  }

  reopen(
    by: StaffActor,
    eventId: string,
    holidays: ReadonlySet<IsoDate>,
    at: Date,
  ): Result<void, DomainError> {
    if (this.props.status === 'closed') return closed();
    if (this.props.status === 'open') {
      return err(DomainError.conflict('support.already_open', 'El ticket ya está abierto'));
    }
    this.moveTo('open', by, eventId, holidays, at);
    return ok(undefined);
  }

  /** Cierre automático: resuelto hace 7 días o más sin respuesta del cliente. */
  autoClose(eventId: string, at: Date): boolean {
    const solvedAt = this.props.solvedAt;
    if (this.props.status !== 'solved' || solvedAt === null) return false;
    if (at.getTime() - solvedAt.getTime() < SUPPORT_LIMITS.autoCloseDays * DAY_MS) return false;
    this.pushEvent(eventId, null, { type: 'status', from: 'solved', to: 'closed' }, at);
    this.props = { ...this.props, status: 'closed', closedAt: at, pendingSince: null };
    return true;
  }

  private moveTo(
    to: Exclude<TicketStatus, 'closed'>,
    by: StaffActor | null,
    eventId: string,
    holidays: ReadonlySet<IsoDate>,
    at: Date,
  ): void {
    const p = this.props;
    this.pushEvent(eventId, by, { type: 'status', from: p.status, to }, at);
    if (to === 'open') {
      const paused =
        p.pendingSince === null
          ? p.pausedMinutes
          : p.pausedMinutes + pausedWorkingMinutes(p.pendingSince, at, p.slaPolicy, holidays);
      const due = slaDueDates(p.createdAt, p.priority, p.slaPolicy, paused, holidays);
      this.props = {
        ...p,
        status: 'open',
        pendingSince: null,
        solvedAt: null,
        pausedMinutes: paused,
        resolutionDueAt: due.resolutionDueAt,
      };
      return;
    }
    this.props = {
      ...p,
      status: to,
      pendingSince: p.pendingSince ?? at,
      solvedAt: to === 'solved' ? at : null,
    };
  }

  private pushEvent(id: string, by: StaffActor | null, event: TicketEvent, at: Date): void {
    this.pending.push({
      id,
      kind: 'event',
      authorKind: by === null ? 'system' : 'staff',
      authorName: by === null ? 'Sistema' : by.name,
      staffId: by?.staffId ?? null,
      channel: by === null ? 'system' : 'backoffice',
      body: describeEvent(event),
      event,
      inboundEmailId: null,
      createdAt: at,
    });
  }
}

const STATUS_NAMES: Record<TicketStatus, string> = {
  open: 'abierto',
  pending: 'esperando al cliente',
  solved: 'resuelto',
  closed: 'cerrado',
};

export function describeEvent(event: TicketEvent): string {
  switch (event.type) {
    case 'status':
      return `Estado: ${STATUS_NAMES[event.from as TicketStatus] ?? event.from} → ${STATUS_NAMES[event.to as TicketStatus] ?? event.to}`;
    case 'priority':
      return `Prioridad: ${event.from} → ${event.to}`;
    case 'category':
      return `Tema: ${event.from} → ${event.to}`;
    case 'assignee':
      return event.to === null ? `Sin responsable (antes: ${event.from ?? '—'})` : `Responsable: ${event.to}`;
  }
}
