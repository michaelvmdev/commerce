import { type OutboxMessage } from '../../../shared/application/outbox';
import {
  type DataSubjectRequest,
  type DataSubjectRequestStatus,
  type DataSubjectRequestType,
  type PendingObligations,
} from '../domain/data-subject-request';

/** Titular de los datos: su cuenta (si tiene) y el correo con el que compró o escribió. */
export interface DataSubject {
  readonly customerId: string | null;
  readonly email: string;
}

export interface DataSubjectRequestRepository {
  findById(id: string): Promise<DataSubjectRequest | null>;
  create(request: DataSubjectRequest): Promise<void>;
  /** Concurrencia optimista: si otro la cambió, lanza `ConcurrencyConflictError`. */
  save(request: DataSubjectRequest, expectedVersion: number): Promise<void>;
}

/** Lo que la exportación entrega al titular (derecho de acceso). */
export interface PersonalDataExport {
  readonly generatedAt: string;
  readonly subject: { readonly customerId: string | null; readonly email: string };
  readonly profile: Record<string, unknown> | null;
  readonly addresses: readonly Record<string, unknown>[];
  readonly companies: readonly Record<string, unknown>[];
  readonly consents: readonly Record<string, unknown>[];
  readonly orders: readonly Record<string, unknown>[];
  readonly returns: readonly Record<string, unknown>[];
  readonly complaints: readonly Record<string, unknown>[];
  /** Reseñas de producto escritas por el titular, con su estado de moderación. */
  readonly reviews: readonly Record<string, unknown>[];
  /** Preguntas de producto que hizo y respuestas que dio como comprador. */
  readonly questions: readonly Record<string, unknown>[];
  readonly answers: readonly Record<string, unknown>[];
  readonly surveyResponses: readonly Record<string, unknown>[];
  /** Métricas de compra, segmento RFM y segmentos en que está (perfilamiento, doc 08 §3). */
  readonly segmentation: Record<string, unknown> | null;
  /** Movimientos del programa de puntos (ganados, canjeados, vencidos…). */
  readonly loyaltyPoints: readonly Record<string, unknown>[];
  /** Preferencias, avisos de producto, flujos y campañas de marketing recibidas. */
  readonly marketing: Readonly<Record<string, unknown>>;
  /** Listas de deseos con lo guardado y si se compartían por enlace. */
  readonly wishlists: readonly Record<string, unknown>[];
  /** Tickets de atención al cliente con los mensajes que ve el titular (sin notas internas). */
  readonly supportTickets: readonly Record<string, unknown>[];
  readonly dataRequests: readonly Record<string, unknown>[];
}

export interface AnonymizationInput {
  readonly subject: DataSubject;
  /** Solicitud ya completada: se crea (`expectedVersion` null) o se guarda en la misma transacción. */
  readonly request: DataSubjectRequest;
  readonly expectedVersion: number | null;
  readonly replacementEmail: string;
  readonly now: Date;
  /** `CustomerAnonymized` con los pedidos pagados (solo si hubo alguno: el ERP no conoce los demás). */
  readonly event: (paidOrderIds: readonly string[]) => OutboxMessage;
}

/**
 * Datos personales del titular repartidos en la tienda (cuenta, direcciones, pedidos, carritos,
 * correos enviados…). La anonimización es **una transacción** que conserva lo que la ley obliga a
 * guardar (comprobantes, Libro de Reclamaciones, consentimientos como prueba).
 */
export interface PersonalDataVault {
  obligations(subject: DataSubject): Promise<PendingObligations>;
  export(subject: DataSubject, now: Date): Promise<PersonalDataExport>;
  anonymize(input: AnonymizationInput): Promise<{ readonly paidOrderIds: readonly string[] }>;
}

export interface DataSubjectRequestFilter {
  readonly status: DataSubjectRequestStatus | null;
  readonly type: DataSubjectRequestType | null;
  /** Abiertas con la fecha límite anterior a este día (fecha de Lima). */
  readonly overdueBefore: string | null;
  /** Parte del correo. */
  readonly q: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface DataSubjectRequestRow {
  readonly id: string;
  readonly customerId: string | null;
  readonly email: string;
  readonly type: DataSubjectRequestType;
  readonly channel: string;
  readonly status: DataSubjectRequestStatus;
  readonly dueOn: string;
  readonly createdAt: Date;
  readonly completedAt: Date | null;
}

export interface DataSubjectRequestQueries {
  list(filter: DataSubjectRequestFilter): Promise<{ items: DataSubjectRequestRow[]; total: number }>;
}

export const DATA_SUBJECT_REQUEST_REPOSITORY = Symbol('DataSubjectRequestRepository');
export const DATA_SUBJECT_REQUEST_QUERIES = Symbol('DataSubjectRequestQueries');
export const PERSONAL_DATA_VAULT = Symbol('PersonalDataVault');
