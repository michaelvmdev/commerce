import { Inject, Injectable } from '@nestjs/common';
import {
  type ApprovalRequestedV1,
  type ApprovalWithdrawnV1,
  type IntegrationEvent,
} from '@commerce/contracts';
import { ConcurrencyConflictError, DomainError, err, ok, type Result, unwrap } from '@commerce/kernel';
import {
  type EcommerceEventHandler,
  type EcommerceEventOutcome,
} from '../../../shared/application/ecommerce-events';
import {
  APPROVAL_REQUEST_REPOSITORY,
  APPROVER_DIRECTORY,
  type ApprovalRequestRepository,
  type ApproverDirectory,
} from '../domain/repositories';
import { ApprovalWorkflow } from './approval-commands';

/**
 * Consumidor de las solicitudes del e-commerce (promociones con descuento alto). Idempotente por
 * naturaleza: la solicitud usa el `requestId` del e-commerce como clave, y retirar algo que ya
 * no está pendiente no hace nada. La respuesta vuelve con `ApprovalDecided` por el outbox.
 */
@Injectable()
export class EcommerceApprovalEvents implements EcommerceEventHandler {
  readonly eventTypes = ['ApprovalRequested', 'ApprovalWithdrawn'] as const;

  constructor(
    private readonly workflow: ApprovalWorkflow,
    @Inject(APPROVAL_REQUEST_REPOSITORY) private readonly requests: ApprovalRequestRepository,
    @Inject(APPROVER_DIRECTORY) private readonly directory: ApproverDirectory,
  ) {}

  async handle(event: IntegrationEvent): Promise<Result<EcommerceEventOutcome, DomainError>> {
    if (event.eventType === 'ApprovalRequested') return this.requested(event);
    if (event.eventType === 'ApprovalWithdrawn') return this.withdrawn(event);
    return err(DomainError.businessRule('integration.unsupported_event', `No se consume ${event.eventType}`));
  }

  private async requested(event: ApprovalRequestedV1): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const payload = event.payload;
    if ((await this.requests.findById(payload.requestId)) !== null) return ok('duplicate');
    if ((await this.directory.rolesOf(payload.requestedBy.userId)) === null) {
      return err(
        DomainError.validation(
          'approvals.unknown_requester',
          'Quien pide la aprobación no es personal activo',
          {
            userId: payload.requestedBy.userId,
          },
        ),
      );
    }
    // Si quedó una solicitud anterior del mismo documento (se perdió su retiro), la reemplaza.
    const previous = await this.requests.findPendingFor(
      'ecommerce',
      payload.documentType,
      payload.documentId,
    );
    if (previous !== null) {
      // Está pendiente (así se buscó): cancelarla no puede fallar.
      unwrap(
        previous.cancel({
          by: payload.requestedBy,
          reason: 'Reemplazada por una nueva solicitud',
          now: this.workflow.clock.now(),
        }),
      );
      await this.workflow.save(previous);
    }
    try {
      const opened = await this.workflow.open({
        id: payload.requestId,
        system: 'ecommerce',
        documentType: payload.documentType,
        documentId: payload.documentId,
        documentVersion: payload.documentVersion,
        title: payload.title,
        summary: payload.summary,
        amountCents: payload.facts.amountCents,
        currency: payload.facts.currency,
        discountPercent: payload.facts.discountPercent,
        requestedBy: payload.requestedBy,
      });
      return opened.ok ? ok('applied') : opened;
    } catch (error) {
      // Dos entregas del mismo evento a la vez: la segunda choca con la clave primaria.
      if (error instanceof ConcurrencyConflictError && (await this.requests.findById(payload.requestId))) {
        return ok('duplicate');
      }
      throw error;
    }
  }

  private async withdrawn(event: ApprovalWithdrawnV1): Promise<Result<EcommerceEventOutcome, DomainError>> {
    const payload = event.payload;
    const request = await this.requests.findById(payload.requestId);
    if (request === null) {
      // Llegó antes que la solicitud (reintentos desordenados): que el relay vuelva a intentar.
      return err(
        DomainError.conflict('approvals.request_not_received', 'La solicitud todavía no llegó; reintentar', {
          requestId: payload.requestId,
        }),
      );
    }
    if (request.status !== 'pending') return ok('stale');
    unwrap(
      request.cancel({
        by: payload.withdrawnBy,
        reason: payload.reason ?? 'Retirada desde el e-commerce',
        now: this.workflow.clock.now(),
      }),
    );
    await this.workflow.save(request);
    return ok('applied');
  }
}
