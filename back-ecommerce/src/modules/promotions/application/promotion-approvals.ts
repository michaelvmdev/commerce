import { Inject, Injectable } from '@nestjs/common';
import {
  approvalRequestedV1,
  approvalWithdrawnV1,
  createIntegrationEvent,
  type IntegrationEvent,
  selectApprovalPolicy,
} from '@commerce/contracts';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { limaDate } from '@commerce/peru';

import { type ErpEventHandler, type ErpEventOutcome } from '../../../shared/application/erp-events';
import { formatLimaDateTime, formatSoles } from '../../../shared/application/formatting';
import { type OutboxMessage } from '../../../shared/application/outbox';
import { CLOCK } from '../../../shared/application/tokens';
import { type ApprovalGate, type PromotionAction, type PromotionProps } from '../domain/promotion';
import { PROMOTION_DOCUMENT_TYPE, promotionApprovalFacts } from '../domain/promotion-approval';
import {
  PROMOTION_APPROVAL_POLICIES,
  PROMOTION_REPOSITORY,
  type PromotionApprovalPolicies,
  type PromotionRepository,
} from './ports';

/** Quien pide o retira la aprobación (personal del backoffice, identidad del `iam` del ERP). */
export interface StaffRef {
  readonly userId: string;
  readonly name: string;
}

/** ¿Hay que pedir aprobación para activar? Con las políticas sincronizadas y la fecha de Lima. */
export async function approvalGate(
  policies: PromotionApprovalPolicies,
  promotion: PromotionProps,
  ids: IdGenerator,
  now: Date,
): Promise<ApprovalGate> {
  const policy = selectApprovalPolicy(
    await policies.current(),
    promotionApprovalFacts(promotion),
    limaDate(now),
  );
  return policy === null ? { required: false } : { required: true, requestId: ids.next() };
}

function describeAction(action: PromotionAction): string {
  switch (action.type) {
    case 'percentage_off':
      return `${action.percent} % de descuento por unidad`;
    case 'amount_off_each':
      return `${formatSoles(action.amountCents)} menos por unidad`;
    case 'fixed_price':
      return `Precio fijo de ${formatSoles(action.priceCents)}`;
    case 'buy_x_get_y':
      return `Compra ${action.buy} y lleva ${action.get} con ${action.getPercent} % de descuento`;
    case 'percentage_off_order':
      return `${action.percent} % de descuento en el pedido`;
    case 'amount_off_order':
      return `${formatSoles(action.amountCents)} menos en el pedido`;
    case 'tiered_order':
      return action.tiers
        .map(
          (tier) =>
            `desde ${formatSoles(tier.minSubtotalCents)}: ${
              tier.percent !== null ? `${tier.percent} %` : formatSoles(tier.amountCents ?? 0)
            }`,
        )
        .join('; ');
    case 'free_shipping':
      return 'Envío gratis';
    case 'amount_off_shipping':
      return `${formatSoles(action.amountCents)} menos en el envío`;
  }
}

const orUnlimited = (value: string | null) => value ?? 'Sin límite';

/** `ApprovalRequested@1`: lo que el ERP muestra a quien aprueba y los hechos para la política. */
export function approvalRequestedMessage(
  promotion: PromotionProps,
  requestId: string,
  staff: StaffRef,
  eventId: string,
  now: Date,
): OutboxMessage {
  const facts = promotionApprovalFacts(promotion);
  const summary = [
    { label: 'Nombre público', value: promotion.publicName },
    {
      label: 'Tipo',
      value: `${promotion.promotionClass} · ${promotion.trigger === 'coupon' ? 'cupón' : 'automática'}`,
    },
    { label: 'Beneficio', value: describeAction(promotion.action).slice(0, 500) },
    {
      label: 'Descuento estimado',
      value:
        facts.discountPercent === null ? 'Depende del precio de cada producto' : `${facts.discountPercent} %`,
    },
    {
      label: 'Vigencia',
      value: `${formatLimaDateTime(promotion.startsAt)} – ${
        promotion.endsAt === null ? 'sin fin' : formatLimaDateTime(promotion.endsAt)
      }`,
    },
    {
      label: 'Presupuesto',
      value: orUnlimited(promotion.budgetCents === null ? null : formatSoles(promotion.budgetCents)),
    },
    {
      label: 'Tope de descuento por pedido',
      value: orUnlimited(
        promotion.maxDiscountCents === null ? null : formatSoles(promotion.maxDiscountCents),
      ),
    },
    { label: 'Usos totales', value: orUnlimited(promotion.usageLimitTotal?.toString() ?? null) },
    { label: 'Usos por cliente', value: orUnlimited(promotion.usageLimitPerCustomer?.toString() ?? null) },
    { label: 'Exclusiva', value: promotion.exclusive ? 'Sí' : 'No' },
  ];
  const event = createIntegrationEvent(
    approvalRequestedV1,
    { eventId, occurredAt: now },
    {
      requestId,
      documentType: PROMOTION_DOCUMENT_TYPE,
      documentId: promotion.id,
      documentVersion: promotion.version,
      requestedBy: { userId: staff.userId, name: staff.name },
      title: `Promoción ${promotion.code} — ${promotion.name}`.slice(0, 200),
      summary,
      facts: { ...facts, currency: 'PEN' },
      requestedAt: now.toISOString(),
    },
  );
  return outbox(event, promotion.id);
}

/** `ApprovalWithdrawn@1`: el ERP cancela la solicitud pendiente. */
export function approvalWithdrawnMessage(
  promotionId: string,
  requestId: string,
  staff: StaffRef,
  reason: string | null,
  eventId: string,
  now: Date,
): OutboxMessage {
  const event = createIntegrationEvent(
    approvalWithdrawnV1,
    { eventId, occurredAt: now },
    {
      requestId,
      documentType: PROMOTION_DOCUMENT_TYPE,
      documentId: promotionId,
      withdrawnBy: { userId: staff.userId, name: staff.name },
      reason,
      withdrawnAt: now.toISOString(),
    },
  );
  return outbox(event, promotionId);
}

function outbox(event: IntegrationEvent, promotionId: string): OutboxMessage {
  return {
    eventId: event.eventId,
    eventType: event.eventType,
    eventVersion: event.eventVersion,
    aggregateType: 'promotion',
    aggregateId: promotionId,
    payload: event.payload,
    occurredAt: new Date(event.occurredAt),
  };
}

const unsupportedDocument = (documentType: string) =>
  DomainError.businessRule(
    'integration.unsupported_document_type',
    `El e-commerce no tiene documentos ${documentType} que aprobar.`,
    { documentType },
  );

/**
 * Consume del ERP la decisión sobre cada solicitud (`ApprovalDecided`) y la copia de las
 * políticas (`ApprovalPoliciesChanged`). Idempotente por estado: una decisión que no corresponde
 * a la solicitud pendiente de la promoción (repetida, o de una solicitud ya retirada) es `stale`.
 */
@Injectable()
export class PromotionApprovalEvents implements ErpEventHandler {
  readonly eventTypes = ['ApprovalDecided', 'ApprovalPoliciesChanged'] as const;

  constructor(
    @Inject(PROMOTION_REPOSITORY) private readonly promotions: PromotionRepository,
    @Inject(PROMOTION_APPROVAL_POLICIES) private readonly policies: PromotionApprovalPolicies,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handle(event: IntegrationEvent): Promise<Result<ErpEventOutcome, DomainError>> {
    switch (event.eventType) {
      case 'ApprovalDecided': {
        const decision = event.payload;
        if (decision.documentType !== PROMOTION_DOCUMENT_TYPE)
          return err(unsupportedDocument(decision.documentType));
        const promotion = await this.promotions.findByApprovalRequest(decision.requestId);
        if (promotion === null) return ok('stale');
        const version = promotion.version;
        const effect = promotion.applyApprovalDecision({
          requestId: decision.requestId,
          outcome: decision.outcome,
          decidedBy: decision.decidedBy?.name ?? null,
          comment: decision.comment,
          decidedAt: new Date(decision.decidedAt),
          now: this.clock.now(),
        });
        if (effect === 'stale') return ok('stale');
        // Un conflicto de versión sube como 409 y el ERP reintenta con la promoción ya actualizada.
        await this.promotions.save(promotion, version);
        return ok('applied');
      }
      case 'ApprovalPoliciesChanged': {
        const { documentType, policies, version } = event.payload;
        if (documentType !== PROMOTION_DOCUMENT_TYPE) return err(unsupportedDocument(documentType));
        const replaced = await this.policies.replace(
          policies.map(({ name, conditions, priority, validFrom, validTo }) => ({
            name,
            conditions,
            priority,
            validFrom,
            validTo,
          })),
          version,
        );
        return ok(replaced ? 'applied' : 'stale');
      }
      default:
        return err(
          DomainError.businessRule(
            'integration.unsupported_event',
            `Promociones no procesa ${event.eventType}.`,
          ),
        );
    }
  }
}
