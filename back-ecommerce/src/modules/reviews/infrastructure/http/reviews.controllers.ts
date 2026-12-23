import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiExcludeController,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';

import { AppConfig } from '../../../../config/app-config';
import { type AuthenticatedStaff } from '../../../../shared/application/auth';
import {
  CurrentStaff,
  Public,
  RequirePermissions,
  StaffAuth,
} from '../../../../shared/infrastructure/auth/staff-auth';
import { unwrapOrThrow } from '../../../../shared/infrastructure/http/problem-details';
import { RATE_LIMITS, RateLimit } from '../../../../shared/infrastructure/rate-limit/rate-limit';
import { CurrentCustomer, CustomerAuth } from '../../../customers/infrastructure/http/customer-auth';
import { type VerifiedCustomer } from '../../../customers/infrastructure/security/customer-security';
import {
  type BackofficeReviewDetail,
  type BackofficeReviewSummary,
  type CustomerReviewView,
  type ReviewableProduct,
} from '../../application/ports';
import {
  DeleteReviewCommand,
  EditReviewCommand,
  GetBackofficeReviewQuery,
  GetProductReviewsQuery,
  GetRatingSettingsQuery,
  ListBackofficeReviewsQuery,
  ListMyReviewsQuery,
  ListReviewableProductsQuery,
  ModerateReviewCommand,
  type ProductReviewsPage,
  type RatingSettingsOverview,
  RecomputeRatingsCommand,
  RemoveRatingSettingsCommand,
  ReportReviewCommand,
  RespondReviewCommand,
  SetRatingSettingsCommand,
  VoteReviewCommand,
  WriteReviewCommand,
} from '../../application/review-commands';
import { SendReviewRequestsCommand, type SendReviewRequestsResult } from '../../application/review-requests';
import { type ReviewContentInput, type ReviewProps } from '../../domain/review';
import {
  BackofficeReviewDto,
  BackofficeReviewListDto,
  BackofficeReviewsQueryDto,
  CustomerReviewDto,
  EditReviewDto,
  ModerationResultDto,
  ProductReviewsDto,
  ProductSlugParamsDto,
  PublicReviewsQueryDto,
  RatingScopeParamsDto,
  RatingSettingsDto,
  RatingSettingsOverviewDto,
  RecomputedDto,
  RejectReviewDto,
  ReportReviewDto,
  RespondReviewDto,
  ReviewableProductDto,
  type ReviewContentDto,
  ReviewParamsDto,
  VersionDto,
  VersionQueryDto,
  VoteDto,
  VoteResultDto,
  WriteReviewDto,
} from './review-dtos';

const contentOf = (body: ReviewContentDto): ReviewContentInput => ({
  rating: body.rating,
  title: body.title ?? null,
  body: body.body ?? null,
  fit: body.fit ?? null,
  wouldRecommend: body.wouldRecommend ?? null,
  aspects: (body.aspects ?? []).map((a) => ({ aspect: a.aspect, rating: a.rating })),
});

/** Reseñas públicas de la ficha y la interacción de los clientes (votos y reportes). */
@ApiTags('store-reviews')
@Controller('store')
export class StoreReviewsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Public()
  @Get('products/:slug/reviews')
  @Header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300')
  @ApiOperation({
    summary: 'Reseñas publicadas de un producto con su valoración',
    description:
      'Solo compras verificadas y moderadas. Orden «más útiles» por el límite inferior de Wilson de los votos; también recientes y por estrellas.',
  })
  @ApiOkResponse({ type: ProductReviewsDto })
  @ApiNotFoundResponse({ description: 'La ficha no existe o no está publicada' })
  async list(
    @Param() params: ProductSlugParamsDto,
    @Query() query: PublicReviewsQueryDto,
  ): Promise<ProductReviewsDto> {
    const result = await this.queries.execute<
      GetProductReviewsQuery,
      Result<ProductReviewsPage, DomainError>
    >(
      new GetProductReviewsQuery(params.slug, {
        rating: query.rating ?? null,
        sort: query.sort ?? 'helpful',
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return ProductReviewsDto.from(unwrapOrThrow(result));
  }

  @CustomerAuth()
  @Put('reviews/:reviewId/vote')
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.reviewVote)
  @ApiOperation({ summary: '«¿Te fue útil?» (un voto por cliente; votar otra vez lo cambia)' })
  @ApiOkResponse({ type: VoteResultDto })
  @ApiUnprocessableEntityResponse({ description: 'Es tu propia reseña (`reviews.own_review`)' })
  async vote(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: ReviewParamsDto,
    @Body() body: VoteDto,
  ): Promise<VoteResultDto> {
    return this.castVote(customer, params.reviewId, body.helpful);
  }

  @CustomerAuth()
  @Delete('reviews/:reviewId/vote')
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.reviewVote)
  @ApiOperation({ summary: 'Quita el voto' })
  @ApiOkResponse({ type: VoteResultDto })
  async unvote(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: ReviewParamsDto,
  ): Promise<VoteResultDto> {
    return this.castVote(customer, params.reviewId, null);
  }

  @CustomerAuth()
  @Post('reviews/:reviewId/reports')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.reviewWrite)
  @ApiOperation({
    summary: 'Reporta una reseña inapropiada',
    description: 'Sigue visible hasta que la revise un moderador.',
  })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: 'Ya la reportaste (`reviews.already_reported`)' })
  async report(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: ReviewParamsDto,
    @Body() body: ReportReviewDto,
  ): Promise<void> {
    unwrapOrThrow(
      await this.commands.execute<ReportReviewCommand, Result<void, DomainError>>(
        new ReportReviewCommand(customer.customerId, params.reviewId, body.reason, body.details ?? null),
      ),
    );
  }

  private async castVote(
    customer: VerifiedCustomer,
    reviewId: string,
    helpful: boolean | null,
  ): Promise<VoteResultDto> {
    return unwrapOrThrow(
      await this.commands.execute<
        VoteReviewCommand,
        Result<{ helpfulYes: number; helpfulNo: number }, DomainError>
      >(new VoteReviewCommand(customer.customerId, reviewId, helpful)),
    );
  }
}

/** Las reseñas del cliente: lo que puede reseñar, escribir, editar y retirar. */
@ApiTags('customers-reviews')
@Controller('customers/me/reviews')
@CustomerAuth()
export class CustomerReviewsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Mis reseñas (con su estado de moderación)' })
  @ApiOkResponse({ type: [CustomerReviewDto] })
  async mine(@CurrentCustomer() customer: VerifiedCustomer): Promise<CustomerReviewDto[]> {
    const views = await this.queries.execute<ListMyReviewsQuery, CustomerReviewView[]>(
      new ListMyReviewsQuery(customer.customerId),
    );
    return views.map((view) => CustomerReviewDto.from(view));
  }

  @Get('pending')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Productos entregados que aún no reseñé' })
  @ApiOkResponse({ type: [ReviewableProductDto] })
  async pending(@CurrentCustomer() customer: VerifiedCustomer): Promise<ReviewableProductDto[]> {
    const products = await this.queries.execute<ListReviewableProductsQuery, ReviewableProduct[]>(
      new ListReviewableProductsQuery(customer.customerId),
    );
    return products.map((product) => ReviewableProductDto.from(product));
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.reviewWrite)
  @ApiOperation({
    summary: 'Escribe la reseña de un producto que recibí',
    description: 'Queda pendiente de moderación; se publica cuando la aprueba el personal.',
  })
  @ApiCreatedResponse({ type: CustomerReviewDto })
  @ApiConflictResponse({ description: 'Ya reseñaste ese producto (`reviews.already_reviewed`)' })
  @ApiUnprocessableEntityResponse({
    description: 'No es una compra entregada (`reviews.not_verified_purchase`) o contenido inválido',
  })
  async write(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Body() body: WriteReviewDto,
  ): Promise<CustomerReviewDto> {
    const result = await this.commands.execute<WriteReviewCommand, Result<CustomerReviewView, DomainError>>(
      new WriteReviewCommand(customer.customerId, body.productId, contentOf(body)),
    );
    return CustomerReviewDto.from(unwrapOrThrow(result));
  }

  @Put(':reviewId')
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.reviewWrite)
  @ApiOperation({ summary: 'Edita mi reseña (vuelve a moderación)' })
  @ApiOkResponse({ type: CustomerReviewDto })
  @ApiConflictResponse({ description: 'Versión distinta (`reviews.version_mismatch`)' })
  async edit(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: ReviewParamsDto,
    @Body() body: EditReviewDto,
  ): Promise<CustomerReviewDto> {
    const result = await this.commands.execute<EditReviewCommand, Result<CustomerReviewView, DomainError>>(
      new EditReviewCommand(customer.customerId, params.reviewId, body.version, contentOf(body)),
    );
    return CustomerReviewDto.from(unwrapOrThrow(result));
  }

  @Delete(':reviewId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Retira mi reseña' })
  @ApiNoContentResponse()
  async remove(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: ReviewParamsDto,
    @Query() query: VersionQueryDto,
  ): Promise<void> {
    unwrapOrThrow(
      await this.commands.execute<DeleteReviewCommand, Result<void, DomainError>>(
        new DeleteReviewCommand(customer.customerId, params.reviewId, query.version),
      ),
    );
  }
}

const MODERATE = 'ecommerce:reviews.moderate';

/** Moderación de reseñas en el backoffice (atención al cliente) y parámetros de la valoración. */
@ApiTags('backoffice · reseñas')
@StaffAuth()
@Controller('backoffice/reviews')
export class BackofficeReviewsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get()
  @RequirePermissions(MODERATE)
  @ApiOperation({
    summary: 'Bandeja de moderación (pendientes y reportadas primero, las más antiguas antes)',
  })
  @ApiOkResponse({ type: BackofficeReviewListDto })
  async list(@Query() query: BackofficeReviewsQueryDto): Promise<BackofficeReviewListDto> {
    const result = await this.queries.execute<
      ListBackofficeReviewsQuery,
      { items: BackofficeReviewSummary[]; total: number }
    >(
      new ListBackofficeReviewsQuery({
        status: query.status ?? null,
        productId: query.productId ?? null,
        rating: query.rating ?? null,
        reported: query.reported ?? false,
        flagged: query.flagged ?? false,
        q: query.q?.trim() || null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return BackofficeReviewListDto.from(result, query);
  }

  @Get('rating-settings')
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Parámetros del promedio bayesiano (`m` y `C`) con los sugeridos' })
  @ApiOkResponse({ type: RatingSettingsOverviewDto })
  async settings(): Promise<RatingSettingsOverviewDto> {
    return RatingSettingsOverviewDto.from(
      await this.queries.execute<GetRatingSettingsQuery, RatingSettingsOverview>(
        new GetRatingSettingsQuery(),
      ),
    );
  }

  @Put('rating-settings/:scope')
  @RequirePermissions(MODERATE)
  @ApiOperation({
    summary: 'Fija `m` y `C` (globales o de una categoría) y recalcula todas las valoraciones',
  })
  @ApiOkResponse({ type: RecomputedDto })
  async setSettings(
    @Param() params: RatingScopeParamsDto,
    @Body() body: RatingSettingsDto,
  ): Promise<RecomputedDto> {
    return unwrapOrThrow(
      await this.commands.execute<SetRatingSettingsCommand, Result<{ recomputed: number }, DomainError>>(
        new SetRatingSettingsCommand(params.scope, {
          meanRating: body.meanRating,
          confidenceWeight: body.confidenceWeight,
        }),
      ),
    );
  }

  @Delete('rating-settings/:scope')
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Quita los parámetros de una categoría (rigen los globales)' })
  @ApiOkResponse({ type: RecomputedDto })
  async removeSettings(@Param() params: RatingScopeParamsDto): Promise<RecomputedDto> {
    return unwrapOrThrow(
      await this.commands.execute<RemoveRatingSettingsCommand, Result<{ recomputed: number }, DomainError>>(
        new RemoveRatingSettingsCommand(params.scope),
      ),
    );
  }

  @Post('ratings/recompute')
  @HttpCode(200)
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Recalcula la valoración de todos los productos' })
  @ApiOkResponse({ type: RecomputedDto })
  async recompute(): Promise<RecomputedDto> {
    return this.commands.execute<RecomputeRatingsCommand, { recomputed: number }>(
      new RecomputeRatingsCommand(),
    );
  }

  @Get(':reviewId')
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Detalle con el autor, el pedido, las marcas y los reportes' })
  @ApiOkResponse({ type: BackofficeReviewDto })
  @ApiNotFoundResponse()
  async get(@Param() params: ReviewParamsDto): Promise<BackofficeReviewDto> {
    return this.detail(params.reviewId);
  }

  @Post(':reviewId/approve')
  @HttpCode(200)
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Publica la reseña (los reportes abiertos se descartan)' })
  @ApiOkResponse({ type: ModerationResultDto })
  @ApiConflictResponse({ description: 'Ya publicada o versión distinta' })
  async approve(
    @Param() params: ReviewParamsDto,
    @Body() body: VersionDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ModerationResultDto> {
    return this.moderate(
      new ModerateReviewCommand(params.reviewId, staff.userId, body.version, { approve: true }),
    );
  }

  @Post(':reviewId/reject')
  @HttpCode(200)
  @RequirePermissions(MODERATE)
  @ApiOperation({
    summary: 'Rechaza la reseña por la guía de contenido (los reportes abiertos se dan por ciertos)',
    description: 'Nunca por ser negativa. El autor ve el motivo y puede editarla.',
  })
  @ApiOkResponse({ type: ModerationResultDto })
  @ApiConflictResponse({ description: 'Ya rechazada o versión distinta' })
  async reject(
    @Param() params: ReviewParamsDto,
    @Body() body: RejectReviewDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ModerationResultDto> {
    return this.moderate(
      new ModerateReviewCommand(params.reviewId, staff.userId, body.version, {
        approve: false,
        code: body.code,
        note: body.note ?? null,
      }),
    );
  }

  @Put(':reviewId/response')
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Respuesta pública de la tienda (reemplaza la anterior)' })
  @ApiOkResponse({ type: ModerationResultDto })
  async respond(
    @Param() params: ReviewParamsDto,
    @Body() body: RespondReviewDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ModerationResultDto> {
    return this.answer(new RespondReviewCommand(params.reviewId, staff.userId, body.version, body.body));
  }

  @Delete(':reviewId/response')
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Quita la respuesta de la tienda' })
  @ApiOkResponse({ type: ModerationResultDto })
  async unrespond(
    @Param() params: ReviewParamsDto,
    @Query() query: VersionQueryDto,
    @CurrentStaff() staff: AuthenticatedStaff,
  ): Promise<ModerationResultDto> {
    return this.answer(new RespondReviewCommand(params.reviewId, staff.userId, query.version, null));
  }

  private async moderate(command: ModerateReviewCommand): Promise<ModerationResultDto> {
    const result = await this.commands.execute<ModerateReviewCommand, Result<ReviewProps, DomainError>>(
      command,
    );
    return ModerationResultDto.from(unwrapOrThrow(result));
  }

  private async answer(command: RespondReviewCommand): Promise<ModerationResultDto> {
    const result = await this.commands.execute<RespondReviewCommand, Result<ReviewProps, DomainError>>(
      command,
    );
    return ModerationResultDto.from(unwrapOrThrow(result));
  }

  private async detail(reviewId: string): Promise<BackofficeReviewDto> {
    const result = await this.queries.execute<
      GetBackofficeReviewQuery,
      Result<BackofficeReviewDetail, DomainError>
    >(new GetBackofficeReviewQuery(reviewId));
    return BackofficeReviewDto.fromDetail(unwrapOrThrow(result));
  }
}

/**
 * Solicitud de reseña por correo para **Vercel Cron** (`vercel.json`), con
 * `Authorization: Bearer $CRON_SECRET`. Sin secreto responde siempre 401.
 */
@ApiExcludeController()
@Controller('internal/reviews')
export class ReviewMaintenanceController {
  constructor(
    private readonly config: AppConfig,
    private readonly commands: CommandBus,
  ) {}

  @Public()
  @Get('requests')
  async requests(@Headers('authorization') authorization?: string): Promise<SendReviewRequestsResult> {
    const secret = this.config.cronSecret;
    const expected = Buffer.from(`Bearer ${secret ?? ''}`);
    const given = Buffer.from(authorization ?? '');
    if (secret === null || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Token del Cron inválido');
    }
    return this.commands.execute<SendReviewRequestsCommand, SendReviewRequestsResult>(
      new SendReviewRequestsCommand(),
    );
  }
}
