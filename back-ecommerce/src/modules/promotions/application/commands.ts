import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler, type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { type OutboxMessage } from '../../../shared/application/outbox';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import { normalizeCouponCode } from '../domain/eligibility';
import {
  type EffectiveStatus,
  effectiveStatus,
  Promotion,
  type PromotionDefinition,
  type PromotionProps,
  type PromotionStatus,
} from '../domain/promotion';
import {
  COUPON_CODE_REPOSITORY,
  type CouponCodeRepository,
  type CouponCodeView,
  PROMOTION_APPROVAL_POLICIES,
  PROMOTION_QUERIES,
  PROMOTION_REPOSITORY,
  type PromotionApprovalPolicies,
  type PromotionListFilter,
  type PromotionQueries,
  type PromotionRepository,
  type PromotionSummary,
} from './ports';
import {
  approvalGate,
  approvalRequestedMessage,
  approvalWithdrawnMessage,
  type StaffRef,
} from './promotion-approvals';

export interface PromotionRef {
  readonly id: string;
  readonly version: number;
  /** `pending_approval` si activarla pidió aprobación al ERP. */
  readonly status: PromotionStatus;
}

const notFound = () => DomainError.notFound('promotions.not_found', 'La promoción no existe');
const codeTaken = (code: string) =>
  DomainError.conflict('promotions.code_taken', `Ya hay una promoción con el código ${code}`, { code });
/** Las del sistema (canje de puntos) las administra su módulo. */
const managed = () =>
  DomainError.conflict(
    'promotions.managed',
    'Esta promoción la administra el sistema (canje de puntos): no se edita desde el backoffice',
  );
const termsNotFound = () =>
  DomainError.validation(
    'promotions.terms_not_found',
    'Los términos y condiciones deben ser una versión publicada de un texto legal',
    { field: 'termsVersionId' },
  );

/**
 * Los T&C de la promoción deben existir y estar publicados (módulo `content`, doc 03 §10) y los
 * segmentos de la elegibilidad, existir (doc 08 §3).
 */
async function checkTerms(
  queries: PromotionQueries,
  definition: PromotionDefinition,
): Promise<DomainError | null> {
  const missing = await queries.missingSegments(definition.eligibility.segmentIds ?? []);
  if (missing.length > 0) {
    return DomainError.validation('promotions.segment_not_found', 'Alguno de los segmentos no existe', {
      field: 'eligibility.segmentIds',
      segmentIds: missing,
    });
  }
  if (definition.termsVersionId === null) return null;
  return (await queries.publishedTermsExist(definition.termsVersionId)) ? null : termsNotFound();
}

export class CreatePromotionCommand {
  constructor(
    readonly definition: PromotionDefinition,
    readonly staffId: string,
  ) {}
}

/** Promoción nueva en borrador. */
@CommandHandler(CreatePromotionCommand)
export class CreatePromotionHandler implements ICommandHandler<
  CreatePromotionCommand,
  Result<PromotionRef, DomainError>
> {
  constructor(
    @Inject(PROMOTION_REPOSITORY) private readonly promotions: PromotionRepository,
    @Inject(PROMOTION_QUERIES) private readonly queries: PromotionQueries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: CreatePromotionCommand): Promise<Result<PromotionRef, DomainError>> {
    const created = Promotion.create({
      id: this.ids.next(),
      definition: cmd.definition,
      staffId: cmd.staffId,
    });
    if (!created.ok) return created;
    const terms = await checkTerms(this.queries, cmd.definition);
    if (terms !== null) return err(terms);
    const promotion = created.value;
    if ((await this.promotions.save(promotion, null)) === 'code_taken') return err(codeTaken(promotion.code));
    return ok({ id: promotion.id, version: 0, status: promotion.status });
  }
}

export type PromotionOperation =
  | { readonly kind: 'update'; readonly definition: PromotionDefinition }
  | { readonly kind: 'activate' }
  | { readonly kind: 'pause' }
  | { readonly kind: 'archive' }
  | { readonly kind: 'withdraw_approval'; readonly reason: string | null };

export class ChangePromotionCommand {
  constructor(
    readonly promotionId: string,
    readonly expectedVersion: number,
    readonly operation: PromotionOperation,
    readonly staff: StaffRef,
  ) {}
}

/**
 * Edita (borrador o pausada), activa, pausa, archiva o retira la solicitud de aprobación, con la
 * versión que el usuario vio. Activar una promoción que alcanza una política de aprobación del ERP
 * la deja `pending_approval` y envía `ApprovalRequested` por el outbox (doc 17 §3.7).
 */
@CommandHandler(ChangePromotionCommand)
export class ChangePromotionHandler implements ICommandHandler<
  ChangePromotionCommand,
  Result<PromotionRef, DomainError>
> {
  constructor(
    @Inject(PROMOTION_REPOSITORY) private readonly promotions: PromotionRepository,
    @Inject(PROMOTION_QUERIES) private readonly queries: PromotionQueries,
    @Inject(PROMOTION_APPROVAL_POLICIES) private readonly policies: PromotionApprovalPolicies,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: ChangePromotionCommand): Promise<Result<PromotionRef, DomainError>> {
    const promotion = await this.promotions.findById(cmd.promotionId);
    if (promotion === null) return err(notFound());
    if ((promotion.snapshot().managedBy ?? null) !== null) return err(managed());
    if (promotion.version !== cmd.expectedVersion) {
      return err(
        DomainError.conflict(
          'promotions.version_mismatch',
          'La promoción cambió mientras la editabas; recarga',
          {
            currentVersion: promotion.version,
          },
        ),
      );
    }
    const { operation } = cmd;
    if (operation.kind === 'update') {
      const terms = await checkTerms(this.queries, operation.definition);
      if (terms !== null) return err(terms);
    }
    const now = this.clock.now();
    const nextVersion = cmd.expectedVersion + 1;
    const outbox: OutboxMessage[] = [];
    const withdrawn = (requestId: string, reason: string | null) =>
      outbox.push(approvalWithdrawnMessage(promotion.id, requestId, cmd.staff, reason, this.ids.next(), now));
    switch (operation.kind) {
      case 'update': {
        const updated = promotion.update(operation.definition);
        if (!updated.ok) return updated;
        break;
      }
      case 'activate': {
        const gate = await approvalGate(this.policies, promotion.snapshot(), this.ids, now);
        const activated = promotion.activate(now, gate);
        if (!activated.ok) return activated;
        if (activated.value === 'pending_approval' && gate.required) {
          outbox.push(
            approvalRequestedMessage(
              { ...promotion.snapshot(), version: nextVersion },
              gate.requestId,
              cmd.staff,
              this.ids.next(),
              now,
            ),
          );
        }
        break;
      }
      case 'pause': {
        const paused = promotion.pause();
        if (!paused.ok) return paused;
        break;
      }
      case 'archive': {
        const archived = promotion.archive();
        if (!archived.ok) return archived;
        if (archived.value !== null) withdrawn(archived.value, 'Promoción archivada');
        break;
      }
      case 'withdraw_approval': {
        const requestId = promotion.withdrawApproval(operation.reason);
        if (!requestId.ok) return requestId;
        withdrawn(requestId.value, operation.reason);
        break;
      }
    }
    if ((await this.promotions.save(promotion, cmd.expectedVersion, outbox)) === 'code_taken') {
      return err(codeTaken(promotion.code));
    }
    return ok({ id: promotion.id, version: nextVersion, status: promotion.status });
  }
}

export class CreateCouponCodeCommand {
  constructor(
    readonly promotionId: string,
    readonly code: string,
    /** Código personal (cumpleaños, compensación por un reclamo): solo lo usa ese cliente. */
    readonly customerId: string | null,
    readonly usageLimitPerCode: number | null,
    readonly expiresAt: Date | null,
  ) {}
}

/** Agrega un código a una promoción por cupón (genérico, o personal si lleva cliente). */
@CommandHandler(CreateCouponCodeCommand)
export class CreateCouponCodeHandler implements ICommandHandler<
  CreateCouponCodeCommand,
  Result<{ id: string; code: string }, DomainError>
> {
  constructor(
    @Inject(PROMOTION_REPOSITORY) private readonly promotions: PromotionRepository,
    @Inject(COUPON_CODE_REPOSITORY) private readonly codes: CouponCodeRepository,
    @Inject(PROMOTION_QUERIES) private readonly queries: PromotionQueries,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: CreateCouponCodeCommand): Promise<Result<{ id: string; code: string }, DomainError>> {
    const code = normalizeCouponCode(cmd.code);
    if (code === null) {
      return err(
        DomainError.validation(
          'promotions.invalid_coupon_code',
          'El código usa de 3 a 40 letras sin tildes, números o guion bajo',
          { field: 'code' },
        ),
      );
    }
    if (
      cmd.usageLimitPerCode !== null &&
      (!Number.isInteger(cmd.usageLimitPerCode) || cmd.usageLimitPerCode < 1)
    ) {
      return err(
        DomainError.validation('promotions.invalid_limit', 'El límite de usos debe ser un entero positivo', {
          field: 'usageLimitPerCode',
        }),
      );
    }
    const promotion = await this.promotions.findById(cmd.promotionId);
    if (promotion === null) return err(notFound());
    const props = promotion.snapshot();
    if ((props.managedBy ?? null) !== null) return err(managed());
    if (props.trigger !== 'coupon') {
      return err(
        DomainError.businessRule(
          'promotions.not_coupon_trigger',
          'Esta promoción es automática: no usa códigos',
        ),
      );
    }
    if (props.status === 'archived') {
      return err(DomainError.conflict('promotions.archived', 'La promoción está archivada'));
    }
    if (cmd.customerId !== null && !(await this.queries.customerExists(cmd.customerId))) {
      return err(
        DomainError.validation('promotions.customer_not_found', 'El cliente no existe', {
          field: 'customerId',
        }),
      );
    }
    const id = this.ids.next();
    const created = await this.codes.create({
      couponId: this.ids.next(),
      codeId: id,
      promotionId: promotion.id,
      kind: cmd.customerId === null ? 'generic' : 'customer_bound',
      code,
      customerId: cmd.customerId,
      usageLimitPerCode: cmd.usageLimitPerCode,
      expiresAt: cmd.expiresAt,
    });
    if (created === 'code_taken') {
      return err(
        DomainError.conflict('promotions.coupon_code_taken', `El código ${code} ya existe`, { code }),
      );
    }
    return ok({ id, code });
  }
}

export class SetCouponCodeActiveCommand {
  constructor(
    readonly promotionId: string,
    readonly codeId: string,
    readonly isActive: boolean,
  ) {}
}

/** Desactiva (o reactiva) un código sin tocar la promoción: p. ej. uno filtrado a sitios de cupones. */
@CommandHandler(SetCouponCodeActiveCommand)
export class SetCouponCodeActiveHandler implements ICommandHandler<
  SetCouponCodeActiveCommand,
  Result<void, DomainError>
> {
  constructor(@Inject(COUPON_CODE_REPOSITORY) private readonly codes: CouponCodeRepository) {}

  async execute(cmd: SetCouponCodeActiveCommand): Promise<Result<void, DomainError>> {
    const found = await this.codes.setActive(cmd.promotionId, cmd.codeId, cmd.isActive);
    return found
      ? ok(undefined)
      : err(
          DomainError.notFound('promotions.coupon_code_not_found', 'El código no existe en esta promoción'),
        );
  }
}

// ── Consultas del backoffice ─────────────────────────────────────────────────

export class ListPromotionsQuery {
  constructor(readonly filter: PromotionListFilter) {}
}

@QueryHandler(ListPromotionsQuery)
export class ListPromotionsHandler implements IQueryHandler<
  ListPromotionsQuery,
  { items: PromotionSummary[]; total: number }
> {
  constructor(
    @Inject(PROMOTION_QUERIES) private readonly queries: PromotionQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(query: ListPromotionsQuery): Promise<{ items: PromotionSummary[]; total: number }> {
    return this.queries.list(query.filter, this.clock.now());
  }
}

export interface PromotionDetail extends PromotionProps {
  readonly effectiveStatus: EffectiveStatus;
  readonly couponCodes: readonly CouponCodeView[];
}

export class GetPromotionQuery {
  constructor(readonly promotionId: string) {}
}

@QueryHandler(GetPromotionQuery)
export class GetPromotionHandler implements IQueryHandler<
  GetPromotionQuery,
  Result<PromotionDetail, DomainError>
> {
  constructor(
    @Inject(PROMOTION_REPOSITORY) private readonly promotions: PromotionRepository,
    @Inject(PROMOTION_QUERIES) private readonly queries: PromotionQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetPromotionQuery): Promise<Result<PromotionDetail, DomainError>> {
    const promotion = await this.promotions.findById(query.promotionId);
    if (promotion === null) return err(notFound());
    const props = promotion.snapshot();
    const couponCodes = props.trigger === 'coupon' ? await this.queries.couponCodesOf(props.id) : [];
    return ok({ ...props, effectiveStatus: effectiveStatus(props, this.clock.now()), couponCodes });
  }
}
