import { Inject } from '@nestjs/common';
import { type IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { type Clock } from '@commerce/kernel';

import { CLOCK } from '../../../shared/application/tokens';
import {
  buildFeed,
  type FeedContext,
  type FeedProduct,
  renderGoogleRss,
  renderMetaCsv,
} from '../domain/feed';

/** Las fichas publicadas con lo necesario para el feed. */
export interface FeedCatalog {
  publishedProducts(now: Date): Promise<FeedProduct[]>;
  storeName(): Promise<string | null>;
}

export const FEED_CATALOG = Symbol('FeedCatalog');
export const FEED_CONTEXT = Symbol('FeedContext');

export const FEED_FORMATS = ['google', 'meta'] as const;
export type FeedFormat = (typeof FEED_FORMATS)[number];

export interface RenderedFeed {
  readonly format: FeedFormat;
  readonly contentType: string;
  readonly body: string;
  readonly items: number;
  readonly skipped: number;
}

export class GetProductFeedQuery {
  constructor(readonly format: FeedFormat) {}
}

@QueryHandler(GetProductFeedQuery)
export class GetProductFeedHandler implements IQueryHandler<GetProductFeedQuery, RenderedFeed> {
  constructor(
    @Inject(FEED_CATALOG) private readonly catalog: FeedCatalog,
    @Inject(FEED_CONTEXT) private readonly context: FeedContext,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(query: GetProductFeedQuery): Promise<RenderedFeed> {
    const [products, storeName] = await Promise.all([
      this.catalog.publishedProducts(this.clock.now()),
      this.catalog.storeName(),
    ]);
    const { items, skipped } = buildFeed(products, this.context);
    if (query.format === 'meta') {
      return {
        format: 'meta',
        contentType: 'text/csv; charset=utf-8',
        body: renderMetaCsv(items),
        items: items.length,
        skipped: skipped.length,
      };
    }
    const title = storeName ?? 'Tienda';
    return {
      format: 'google',
      contentType: 'application/xml; charset=utf-8',
      body: renderGoogleRss(items, {
        title,
        link: this.context.storefrontUrl,
        description: `Catálogo de ${title}`,
      }),
      items: items.length,
      skipped: skipped.length,
    };
  }
}
