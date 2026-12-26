import { type InboundEmail } from '../domain/inbound-email';
import { type SlaPolicy, type SlaState } from '../domain/sla';
import {
  type MessageAuthor,
  type MessageChannel,
  type MessageKind,
  type SupportTicket,
  type TicketCategory,
  type TicketChannel,
  type TicketEvent,
  type TicketPriority,
  type TicketStatus,
} from '../domain/ticket';

export type InboundStatus = 'attached' | 'created' | 'ignored' | 'rejected';

/** Fila de `support_inbound_emails`: cada correo recibido con su resultado. */
export interface InboundEmailRecord {
  readonly id: string;
  readonly provider: 'resend';
  readonly providerEmailId: string;
  readonly fromAddress: string;
  readonly toAddresses: readonly string[];
  readonly subject: string | null;
  readonly status: InboundStatus;
  readonly reason: string | null;
  readonly ticketId: string | null;
  readonly receivedAt: Date;
}

/** El correo ya se había registrado (webhook repetido): no se agrega dos veces. */
export class DuplicateInboundEmailError extends Error {
  constructor(readonly providerEmailId: string) {
    super(`Correo entrante ya registrado: ${providerEmailId}`);
  }
}

export interface TicketRepository {
  /** Siguiente número de la secuencia (puede dejar huecos). */
  nextNumber(): Promise<number>;
  findById(id: string): Promise<SupportTicket | null>;
  findByNumber(number: number): Promise<SupportTicket | null>;
  /**
   * Inserta el ticket con sus mensajes (y el correo entrante que lo originó) en una transacción.
   * `DuplicateInboundEmailError` si el correo ya estaba registrado.
   */
  create(ticket: SupportTicket, inbound?: InboundEmailRecord): Promise<void>;
  /** Concurrencia optimista (`ConcurrencyConflictError`) e inserción de los mensajes nuevos. */
  save(ticket: SupportTicket, expectedVersion: number, inbound?: InboundEmailRecord): Promise<void>;
  recordEmail(messageId: string, status: EmailStatus, notificationLogId: string | null): Promise<void>;
  /** Tickets resueltos antes de `cutoff` (para el cierre automático). */
  solvedBefore(cutoff: Date, limit: number): Promise<string[]>;
}

export type EmailStatus = 'sent' | 'duplicate' | 'suppressed' | 'failed';

export interface InboundEmailLog {
  exists(provider: 'resend', providerEmailId: string): Promise<boolean>;
  /** Correo ignorado o rechazado (sin ticket). Repetido: no hace nada. */
  record(row: InboundEmailRecord): Promise<void>;
}

/** El cuerpo de un correo recibido (el webhook solo trae metadatos). */
export interface InboundEmailReader {
  readonly enabled: boolean;
  /** null si el proveedor no lo encuentra; lanza si no responde (el webhook se reintenta). */
  read(providerEmailId: string): Promise<InboundEmail | null>;
}

export interface CustomerContact {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly active: boolean;
}

export interface OrderRef {
  readonly id: string;
  readonly number: number;
  readonly customerId: string | null;
  readonly email: string;
}

export interface SupportDirectory {
  customer(customerId: string): Promise<CustomerContact | null>;
  /** Cuenta activa con ese correo **verificado**. */
  verifiedCustomerByEmail(email: string): Promise<CustomerContact | null>;
  order(orderId: string): Promise<OrderRef | null>;
}

export interface SupportPolicies {
  /** Horario y plazos vigentes en la fecha de Lima de `at` (copia del ERP o los de fábrica). */
  policyAt(at: Date): Promise<SlaPolicy>;
}

/** Enlaces firmados del ticket (HMAC con una clave derivada de `CUSTOMER_TOKEN_SECRET`). */
export interface SupportLinks {
  readonly enabled: boolean;
  /** Token del enlace del invitado; null sin secreto. */
  accessToken(ticketNumber: number): string | null;
  /** Número del ticket si el token es válido. */
  verifyAccess(token: string): number | null;
  /** Parte del `+` del `Reply-To` (minúsculas). */
  replyToken(ticketNumber: number): string | null;
  verifyReply(token: string): number | null;
}

export interface SupportSettings {
  readonly storefrontUrl: string;
  /** Buzón que recibe las respuestas (`soporte@inbound.tienda.pe`); null = sin correo entrante. */
  readonly inboundAddress: string | null;
  /** Direcciones propias (remitente de los correos): lo que llega de ellas se ignora. */
  readonly ownAddresses: readonly string[];
}

// ─── Consultas ────────────────────────────────────────────────────────────────

export interface TicketFilter {
  readonly status: TicketStatus | 'active' | null;
  readonly priority: TicketPriority | null;
  readonly category: TicketCategory | null;
  readonly channel: TicketChannel | null;
  /** `me` = del que consulta; `unassigned` = sin responsable. */
  readonly assignee:
    { readonly kind: 'staff'; readonly staffId: string } | { readonly kind: 'unassigned' } | null;
  readonly deadline: 'overdue' | 'due_soon' | null;
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface TicketSummary {
  readonly id: string;
  readonly number: number;
  readonly code: string;
  readonly channel: TicketChannel;
  readonly status: TicketStatus;
  readonly category: TicketCategory;
  readonly priority: TicketPriority;
  readonly subject: string;
  readonly requesterName: string;
  readonly requesterEmail: string;
  readonly customerId: string | null;
  readonly orderNumber: number | null;
  readonly assigneeName: string | null;
  readonly assigneeStaffId: string | null;
  readonly firstResponse: { readonly dueAt: Date; readonly state: SlaState };
  readonly resolution: { readonly dueAt: Date; readonly state: SlaState };
  readonly lastCustomerMessageAt: Date | null;
  readonly lastStaffMessageAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MessageView {
  readonly id: string;
  readonly kind: MessageKind;
  readonly authorKind: MessageAuthor;
  readonly authorName: string;
  readonly staffId: string | null;
  readonly channel: MessageChannel;
  readonly body: string;
  readonly event: TicketEvent | null;
  readonly emailStatus: EmailStatus | null;
  readonly redacted: boolean;
  readonly createdAt: Date;
}

export interface TicketOrder {
  readonly id: string;
  readonly number: number;
  readonly status: string;
  readonly paymentStatus: string;
  readonly fulfillmentStatus: string;
  readonly totalCents: number;
  readonly placedAt: Date;
}

export interface RelatedTicket {
  readonly id: string;
  readonly code: string;
  readonly subject: string;
  readonly status: TicketStatus;
  readonly createdAt: Date;
}

export interface SupportQueries {
  tickets(filter: TicketFilter, now: Date): Promise<{ items: TicketSummary[]; total: number }>;
  messages(ticketId: string, includeInternal: boolean): Promise<MessageView[]>;
  order(orderId: string): Promise<TicketOrder | null>;
  /** Otros tickets del mismo cliente o correo (los 20 más recientes). */
  related(ticket: { id: string; customerId: string | null; email: string }): Promise<RelatedTicket[]>;
  customerTickets(
    customerId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: CustomerTicketSummary[]; total: number }>;
  metricRows(from: Date, to: Date): Promise<MetricRows>;
}

export interface CustomerTicketSummary {
  readonly id: string;
  readonly code: string;
  readonly subject: string;
  readonly category: TicketCategory;
  readonly status: TicketStatus;
  readonly orderNumber: number | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MetricTicketRow {
  readonly createdAt: Date;
  readonly channel: TicketChannel;
  readonly category: TicketCategory;
  readonly slaPolicy: SlaPolicy;
  readonly firstResponseDueAt: Date;
  readonly firstRespondedAt: Date | null;
  readonly resolutionDueAt: Date;
  readonly solvedAt: Date | null;
}

export interface MetricRows {
  /** Creados en el periodo. */
  readonly created: readonly MetricTicketRow[];
  /** Con primera respuesta en el periodo. */
  readonly firstResponded: readonly MetricTicketRow[];
  /** Resueltos (sin reabrir) en el periodo. */
  readonly solved: readonly MetricTicketRow[];
}

export const TICKET_REPOSITORY = Symbol('TicketRepository');
export const INBOUND_EMAIL_LOG = Symbol('InboundEmailLog');
export const INBOUND_EMAIL_READER = Symbol('InboundEmailReader');
export const SUPPORT_DIRECTORY = Symbol('SupportDirectory');
export const SUPPORT_POLICIES = Symbol('SupportPolicies');
export const SUPPORT_LINKS = Symbol('SupportLinks');
export const SUPPORT_SETTINGS = Symbol('SupportSettings');
export const SUPPORT_QUERIES = Symbol('SupportQueries');
