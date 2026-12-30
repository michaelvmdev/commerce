import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock, DomainError, err, ok, type Result } from '@commerce/kernel';

import { CLOCK } from '../../../shared/application/tokens';
import {
  compareAnnounced,
  isAnnounced,
  isPubliclyVisible,
  type PublicPromotion,
  toPublicPromotion,
} from '../domain/public-promotion';
import { STORE_PROMOTION_QUERIES, type StorePromotionQueries } from './ports';

/**
 * Promociones en la tienda (doc 03 §10, DL 1044): el listado de las que se anuncian y la ficha de
 * cada una con su duración, unidades mínimas, condiciones y T&C.
 */

export class ListStorePromotionsQuery {}

@QueryHandler(ListStorePromotionsQuery)
export class ListStorePromotionsHandler implements IQueryHandler<
  ListStorePromotionsQuery,
  PublicPromotion[]
> {
  constructor(
    @Inject(STORE_PROMOTION_QUERIES) private readonly queries: StorePromotionQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(): Promise<PublicPromotion[]> {
    const now = this.clock.now();
    const records = await this.queries.activeAutomaticWithTerms(now);
    return records
      .filter(({ promotion }) => isAnnounced(promotion, now))
      .sort((a, b) => compareAnnounced(a.promotion, b.promotion))
      .map(({ promotion, terms }) => toPublicPromotion(promotion, terms, now));
  }
}

export class GetStorePromotionQuery {
  constructor(readonly promotionId: string) {}
}

@QueryHandler(GetStorePromotionQuery)
export class GetStorePromotionHandler implements IQueryHandler<
  GetStorePromotionQuery,
  Result<PublicPromotion, DomainError>
> {
  constructor(
    @Inject(STORE_PROMOTION_QUERIES) private readonly queries: StorePromotionQueries,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetStorePromotionQuery): Promise<Result<PublicPromotion, DomainError>> {
    const record = await this.queries.publicRecord(query.promotionId);
    if (record === null || !isPubliclyVisible(record.promotion)) {
      return err(DomainError.notFound('promotions.not_found', 'La promoción no existe'));
    }
    return ok(toPublicPromotion(record.promotion, record.terms, this.clock.now()));
  }
}
