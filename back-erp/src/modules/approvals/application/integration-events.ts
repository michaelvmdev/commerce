import {
  approvalDecidedV1,
  approvalPoliciesChangedV1,
  createIntegrationEvent,
  ECOMMERCE_DOCUMENT_TYPE_PREFIX,
} from '@commerce/contracts';
import { type IdGenerator } from '@commerce/kernel';
import { type ApprovalPolicy } from '../domain/approval-policy';
import { type ApprovalClosedEvent, type ApprovalRequest } from '../domain/approval-request';
import { type OutboxMessage } from '../domain/repositories';

/** Eventos de cierre que registró la solicitud (y vacía su lista). */
export function closedEvents(request: ApprovalRequest): ApprovalClosedEvent[] {
  return request
    .pullDomainEvents()
    .filter((event): event is ApprovalClosedEvent => event.eventType === 'approvals.request_closed');
}

/**
 * `ApprovalDecided@1` para las solicitudes del e-commerce: el resultado vuelve por el outbox
 * (ADR 0003). Las del ERP se avisan dentro del proceso (`ApprovalRequestClosed`).
 */
export function decisionOutbox(
  request: ApprovalRequest,
  closed: readonly ApprovalClosedEvent[],
  ids: IdGenerator,
): OutboxMessage[] {
  const props = request.snapshot();
  if (props.system !== 'ecommerce') return [];
  return closed.map((event) => {
    const integration = createIntegrationEvent(
      approvalDecidedV1,
      { eventId: ids.next(), occurredAt: event.occurredAt },
      {
        requestId: props.id,
        documentType: props.documentType,
        documentId: props.documentId,
        documentVersion: props.documentVersion,
        outcome: event.outcome,
        automatic: event.automatic,
        decidedBy: event.decidedBy,
        comment: event.comment,
        decidedAt: event.occurredAt.toISOString(),
      },
    );
    return {
      eventId: integration.eventId,
      eventType: integration.eventType,
      eventVersion: integration.eventVersion,
      aggregateType: 'ApprovalRequest',
      aggregateId: props.id,
      payload: integration.payload,
      occurredAt: event.occurredAt,
    };
  });
}

/**
 * Foto de las políticas **activas** de un tipo de documento del e-commerce, para que la tienda
 * sepa qué promociones piden aprobación. Los tipos del ERP no salen del ERP.
 */
export function policiesOutbox(
  documentType: string,
  policies: readonly ApprovalPolicy[],
  ids: IdGenerator,
  now: Date,
): OutboxMessage[] {
  if (!documentType.startsWith(ECOMMERCE_DOCUMENT_TYPE_PREFIX)) return [];
  const integration = createIntegrationEvent(
    approvalPoliciesChangedV1,
    { eventId: ids.next(), occurredAt: now },
    {
      documentType,
      policies: policies
        .filter((policy) => policy.isActive)
        .map((policy) => ({
          policyId: policy.id,
          name: policy.name,
          conditions: { ...policy.conditions },
          priority: policy.priority,
          validFrom: policy.validFrom,
          validTo: policy.validTo,
        })),
      version: now.getTime(),
    },
  );
  return [
    {
      eventId: integration.eventId,
      eventType: integration.eventType,
      eventVersion: integration.eventVersion,
      aggregateType: 'ApprovalPolicies',
      aggregateId: documentType,
      payload: integration.payload,
      occurredAt: now,
    },
  ];
}
