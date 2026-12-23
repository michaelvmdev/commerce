import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { type DomainError, type Result } from '@commerce/kernel';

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
  AnswerAsBuyerCommand,
  AskQuestionCommand,
  DeleteMyQuestionCommand,
  GetBackofficeQuestionQuery,
  GetProductQuestionsQuery,
  ListBackofficeQuestionsQuery,
  ListMyQuestionsQuery,
  ManageQuestionCommand,
  type ProductQuestionsPage,
  type QuestionAction,
} from '../../application/question-commands';
import {
  type BackofficeQuestionDetail,
  type BackofficeQuestionSummary,
  type CustomerQuestionView,
} from '../../application/question-ports';
import {
  AnswerParamsDto,
  AnswerQuestionDto,
  AskQuestionDto,
  BackofficeQuestionDto,
  BackofficeQuestionListDto,
  BackofficeQuestionsQueryDto,
  BuyerAnswerResultDto,
  CustomerQuestionDto,
  ProductQuestionsDto,
  PublicQuestionsQueryDto,
  QuestionParamsDto,
  RejectQuestionDto,
  StoreAnswerDto,
} from './question-dtos';
import { ProductSlugParamsDto, VersionDto, VersionQueryDto } from './review-dtos';

/** Preguntas publicadas de la ficha; preguntar y responder como comprador verificado. */
@ApiTags('store-questions')
@Controller('store')
export class StoreQuestionsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Public()
  @Get('products/:slug/questions')
  @Header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300')
  @ApiOperation({
    summary: 'Preguntas publicadas de un producto con sus respuestas',
    description: 'Solo las moderadas; en cada una, la respuesta de la tienda primero.',
  })
  @ApiOkResponse({ type: ProductQuestionsDto })
  @ApiNotFoundResponse({ description: 'La ficha no existe o no está publicada' })
  async list(
    @Param() params: ProductSlugParamsDto,
    @Query() query: PublicQuestionsQueryDto,
  ): Promise<ProductQuestionsDto> {
    const result = await this.queries.execute<
      GetProductQuestionsQuery,
      Result<ProductQuestionsPage, DomainError>
    >(
      new GetProductQuestionsQuery(params.slug, {
        sort: query.sort ?? 'recent',
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return ProductQuestionsDto.from(unwrapOrThrow(result));
  }

  @CustomerAuth()
  @Post('products/:slug/questions')
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.questionWrite)
  @ApiOperation({
    summary: 'Pregunta sobre un producto (se publica al moderarla)',
    description: 'Cualquier cliente con cuenta. Los filtros automáticos marcan datos personales o enlaces.',
  })
  @ApiCreatedResponse({ type: CustomerQuestionDto })
  @ApiUnprocessableEntityResponse({ description: '`questions.invalid_question`' })
  async ask(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: ProductSlugParamsDto,
    @Body() body: AskQuestionDto,
  ): Promise<CustomerQuestionDto> {
    const result = await this.commands.execute<AskQuestionCommand, Result<CustomerQuestionView, DomainError>>(
      new AskQuestionCommand(customer.customerId, params.slug, body.body),
    );
    return CustomerQuestionDto.from(unwrapOrThrow(result));
  }

  @CustomerAuth()
  @Post('questions/:questionId/answers')
  @Header('Cache-Control', 'no-store')
  @RateLimit(RATE_LIMITS.questionWrite)
  @ApiOperation({
    summary: 'Responde una pregunta como comprador verificado (se publica al moderarla)',
  })
  @ApiCreatedResponse({ type: BuyerAnswerResultDto })
  @ApiConflictResponse({ description: '`questions.already_answered`' })
  @ApiUnprocessableEntityResponse({
    description: '`questions.not_verified_purchase`, `own_question`, `invalid_answer`, `too_many_answers`',
  })
  async answer(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: QuestionParamsDto,
    @Body() body: AnswerQuestionDto,
  ): Promise<BuyerAnswerResultDto> {
    return unwrapOrThrow(
      await this.commands.execute<
        AnswerAsBuyerCommand,
        Result<{ id: string; status: 'pending' }, DomainError>
      >(new AnswerAsBuyerCommand(customer.customerId, params.questionId, body.body)),
    );
  }
}

/** Las preguntas del cliente con su estado y las respuestas publicadas. */
@ApiTags('customer-questions')
@Controller('customers/me/questions')
@CustomerAuth()
export class CustomerQuestionsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Mis preguntas (con el motivo si no se publicaron)' })
  @ApiOkResponse({ type: [CustomerQuestionDto] })
  async list(@CurrentCustomer() customer: VerifiedCustomer): Promise<CustomerQuestionDto[]> {
    const views = await this.queries.execute<ListMyQuestionsQuery, CustomerQuestionView[]>(
      new ListMyQuestionsQuery(customer.customerId),
    );
    return views.map(CustomerQuestionDto.from);
  }

  @Delete(':questionId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Retira mi pregunta (con sus respuestas)' })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: '`questions.version_mismatch`' })
  async remove(
    @CurrentCustomer() customer: VerifiedCustomer,
    @Param() params: QuestionParamsDto,
    @Query() query: VersionQueryDto,
  ): Promise<void> {
    unwrapOrThrow(
      await this.commands.execute<DeleteMyQuestionCommand, Result<void, DomainError>>(
        new DeleteMyQuestionCommand(customer.customerId, params.questionId, query.version),
      ),
    );
  }
}

const MODERATE = 'ecommerce:reviews.moderate';

/** Moderación de preguntas y respuestas y respuesta de la tienda. */
@ApiTags('backoffice · preguntas')
@StaffAuth()
@Controller('backoffice/questions')
export class BackofficeQuestionsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Get()
  @RequirePermissions(MODERATE)
  @ApiOperation({
    summary: 'Bandeja de preguntas (pendientes y sin responder primero, las más antiguas antes)',
  })
  @ApiOkResponse({ type: BackofficeQuestionListDto })
  async list(@Query() query: BackofficeQuestionsQueryDto): Promise<BackofficeQuestionListDto> {
    const result = await this.queries.execute<
      ListBackofficeQuestionsQuery,
      { items: BackofficeQuestionSummary[]; total: number }
    >(
      new ListBackofficeQuestionsQuery({
        status: query.status ?? null,
        productId: query.productId ?? null,
        unanswered: query.unanswered ?? false,
        pendingAnswers: query.pendingAnswers ?? false,
        q: query.q?.trim() || null,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
    return BackofficeQuestionListDto.from(result, query);
  }

  @Get(':questionId')
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Pregunta con su autor, marcas y todas sus respuestas' })
  @ApiOkResponse({ type: BackofficeQuestionDto })
  async detail(@Param() params: QuestionParamsDto): Promise<BackofficeQuestionDto> {
    const result = await this.queries.execute<
      GetBackofficeQuestionQuery,
      Result<BackofficeQuestionDetail, DomainError>
    >(new GetBackofficeQuestionQuery(params.questionId));
    return BackofficeQuestionDto.from(unwrapOrThrow(result));
  }

  @Post(':questionId/approve')
  @HttpCode(200)
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Publica la pregunta' })
  @ApiOkResponse({ type: BackofficeQuestionDto })
  approve(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: QuestionParamsDto,
    @Body() body: VersionDto,
  ): Promise<BackofficeQuestionDto> {
    return this.manage(staff, params.questionId, body.version, {
      kind: 'moderate',
      decision: { approve: true },
    });
  }

  @Post(':questionId/reject')
  @HttpCode(200)
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Rechaza la pregunta con un motivo de la guía de contenido' })
  @ApiOkResponse({ type: BackofficeQuestionDto })
  reject(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: QuestionParamsDto,
    @Body() body: RejectQuestionDto,
  ): Promise<BackofficeQuestionDto> {
    return this.manage(staff, params.questionId, body.version, {
      kind: 'moderate',
      decision: { approve: false, code: body.code, note: body.note ?? null },
    });
  }

  @Post(':questionId/answers')
  @HttpCode(200)
  @RequirePermissions(MODERATE)
  @ApiOperation({
    summary: 'Responde como la tienda',
    description:
      'La respuesta se publica al darla (y la pregunta, si esperaba moderación); se avisa por correo a quien preguntó.',
  })
  @ApiOkResponse({ type: BackofficeQuestionDto })
  answer(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: QuestionParamsDto,
    @Body() body: StoreAnswerDto,
  ): Promise<BackofficeQuestionDto> {
    return this.manage(staff, params.questionId, body.version, { kind: 'answer', body: body.body });
  }

  @Post(':questionId/answers/:answerId/approve')
  @HttpCode(200)
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Publica la respuesta de un comprador (se avisa a quien preguntó)' })
  @ApiOkResponse({ type: BackofficeQuestionDto })
  approveAnswer(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: AnswerParamsDto,
    @Body() body: VersionDto,
  ): Promise<BackofficeQuestionDto> {
    return this.manage(staff, params.questionId, body.version, {
      kind: 'moderate_answer',
      answerId: params.answerId,
      decision: { approve: true },
    });
  }

  @Post(':questionId/answers/:answerId/reject')
  @HttpCode(200)
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Rechaza la respuesta de un comprador' })
  @ApiOkResponse({ type: BackofficeQuestionDto })
  rejectAnswer(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: AnswerParamsDto,
    @Body() body: RejectQuestionDto,
  ): Promise<BackofficeQuestionDto> {
    return this.manage(staff, params.questionId, body.version, {
      kind: 'moderate_answer',
      answerId: params.answerId,
      decision: { approve: false, code: body.code, note: body.note ?? null },
    });
  }

  @Delete(':questionId/answers/:answerId')
  @RequirePermissions(MODERATE)
  @ApiOperation({ summary: 'Quita una respuesta (también la de la tienda)' })
  @ApiOkResponse({ type: BackofficeQuestionDto })
  removeAnswer(
    @CurrentStaff() staff: AuthenticatedStaff,
    @Param() params: AnswerParamsDto,
    @Query() query: VersionQueryDto,
  ): Promise<BackofficeQuestionDto> {
    return this.manage(staff, params.questionId, query.version, {
      kind: 'remove_answer',
      answerId: params.answerId,
    });
  }

  private async manage(
    staff: AuthenticatedStaff,
    questionId: string,
    version: number,
    action: QuestionAction,
  ): Promise<BackofficeQuestionDto> {
    const result = await this.commands.execute<
      ManageQuestionCommand,
      Result<BackofficeQuestionDetail, DomainError>
    >(new ManageQuestionCommand(questionId, staff.userId, version, action));
    return BackofficeQuestionDto.from(unwrapOrThrow(result));
  }
}
