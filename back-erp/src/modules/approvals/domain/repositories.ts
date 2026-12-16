import { type ApprovalPolicy } from './approval-policy';
import { type ApprovalRequest, type ApprovalSystem } from './approval-request';

/** Mensaje para el outbox (evento de integración ya validado contra su contrato). */
export interface OutboxMessage {
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: unknown;
  readonly occurredAt: Date;
}

export interface ApprovalPolicyRepository {
  findById(id: string): Promise<ApprovalPolicy | null>;
  /** Todas las del tipo (activas o no). */
  findByDocumentType(documentType: string): Promise<ApprovalPolicy[]>;
  /** Inserta o actualiza con concurrencia optimista y escribe el outbox en la misma transacción. */
  save(policy: ApprovalPolicy, outbox: readonly OutboxMessage[]): Promise<void>;
}

export interface ApprovalRequestRepository {
  findById(id: string): Promise<ApprovalRequest | null>;
  /** La solicitud pendiente de un documento (hay a lo más una, también por un índice único). */
  findPendingFor(
    system: ApprovalSystem,
    documentType: string,
    documentId: string,
  ): Promise<ApprovalRequest | null>;
  /**
   * Inserta o actualiza (cabecera con concurrencia optimista + decisiones nuevas) y escribe el
   * outbox en la misma transacción. Una solicitud pendiente duplicada del mismo documento
   * falla con `ConcurrencyConflictError`.
   */
  save(request: ApprovalRequest, outbox: readonly OutboxMessage[]): Promise<void>;
}

/** Roles vigentes del personal (de `iam`): null si el usuario no existe o no está activo. */
export interface ApproverDirectory {
  rolesOf(userId: string): Promise<string[] | null>;
}

export const APPROVAL_POLICY_REPOSITORY = Symbol('ApprovalPolicyRepository');
export const APPROVAL_REQUEST_REPOSITORY = Symbol('ApprovalRequestRepository');
export const APPROVER_DIRECTORY = Symbol('ApproverDirectory');
