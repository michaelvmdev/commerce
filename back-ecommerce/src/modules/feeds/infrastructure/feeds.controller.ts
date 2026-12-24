import { Controller, Get, Res, StreamableFile } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { type Response } from 'express';

import { Public } from '../../../shared/infrastructure/auth/staff-auth';
import { type FeedFormat, GetProductFeedQuery, type RenderedFeed } from '../application/feed-queries';

/** Google y Meta leen el feed cada pocas horas: una hora en la CDN y se sirve el anterior mientras se renueva. */
const FEED_CACHE = 'public, s-maxage=3600, stale-while-revalidate=86400';

@ApiTags('store-feeds')
@Public()
@Controller('store/feeds')
export class StoreFeedsController {
  constructor(private readonly queries: QueryBus) {}

  @Get('google.xml')
  @ApiOperation({
    summary: 'Feed de productos para Google Merchant Center (RSS 2.0 con atributos g:)',
    description:
      'Un ítem por variante a la venta con precio e imagen. También sirve para el catálogo de Meta.',
  })
  @ApiProduces('application/xml')
  @ApiOkResponse({ description: 'RSS 2.0' })
  google(@Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return this.feed('google', res);
  }

  @Get('meta.csv')
  @ApiOperation({ summary: 'Feed de productos para el catálogo de Meta (CSV)' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV con las columnas del catálogo de Meta' })
  meta(@Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return this.feed('meta', res);
  }

  private async feed(format: FeedFormat, res: Response): Promise<StreamableFile> {
    const feed = await this.queries.execute<GetProductFeedQuery, RenderedFeed>(
      new GetProductFeedQuery(format),
    );
    const body = Buffer.from(feed.body, 'utf8');
    res.setHeader('Cache-Control', FEED_CACHE);
    res.setHeader('X-Feed-Items', String(feed.items));
    res.setHeader('X-Feed-Skipped', String(feed.skipped));
    return new StreamableFile(body, { type: feed.contentType, length: body.byteLength });
  }
}
