import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type BackofficeAnswerView,
  type BackofficeQuestionDetail,
  type BackofficeQuestionFilter,
  type BackofficeQuestionSummary,
  type CustomerQuestionView,
  type PublicAnswerView,
  type PublicQuestionSort,
  type PublicQuestionView,
  type QuestionContact,
  type QuestionQueries,
  type QuestionRepository,
} from '../../application/question-ports';
import { type ModerationFlag } from '../../domain/moderation';
import {
  type AnswerProps,
  ProductQuestion,
  type QuestionStatus,
  type Rejection,
} from '../../domain/question';
import { type RejectionCode } from '../../domain/review';

const include = {
  answers: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.ProductQuestionInclude;
type QuestionRow = Prisma.ProductQuestionGetPayload<{ include: typeof include }>;
type AnswerRow = QuestionRow['answers'][number];

const rejectionOf = (row: {
  rejectionCode: string | null;
  rejectionReason: string | null;
}): Rejection | null =>
  row.rejectionCode === null
    ? null
    : { code: row.rejectionCode as RejectionCode, reason: row.rejectionReason ?? '' };

const answerOf = (row: AnswerRow): AnswerProps => ({
  id: row.id,
  author: { type: row.authorType === 'staff' ? 'staff' : 'customer', id: row.authorId },
  displayName: row.displayName,
  body: row.body,
  isVerifiedBuyer: row.isVerifiedBuyer,
  status: row.status as QuestionStatus,
  flags: row.moderationFlags as ModerationFlag[],
  rejection: rejectionOf(row),
  moderatedAt: row.moderatedAt,
  moderatedByStaffId: row.moderatedByStaffId,
  publishedAt: row.publishedAt,
  createdAt: row.createdAt,
});

function toDomain(row: QuestionRow): ProductQuestion {
  return ProductQuestion.restore({
    id: row.id,
    productId: row.productId,
    customerId: row.customerId,
    displayName: row.displayName,
    body: row.body,
    status: row.status as QuestionStatus,
    flags: row.moderationFlags as ModerationFlag[],
    rejection: rejectionOf(row),
    moderatedAt: row.moderatedAt,
    moderatedByStaffId: row.moderatedByStaffId,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
    version: row.version,
    answers: row.answers.map(answerOf),
  });
}

const moderation = (props: {
  status: QuestionStatus;
  flags: readonly ModerationFlag[];
  rejection: Rejection | null;
  moderatedAt: Date | null;
  moderatedByStaffId: string | null;
  publishedAt: Date | null;
}) => ({
  status: props.status,
  moderationFlags: [...props.flags],
  rejectionCode: props.rejection?.code ?? null,
  rejectionReason: props.rejection?.reason ?? null,
  moderatedAt: props.moderatedAt,
  moderatedByStaffId: props.moderatedByStaffId,
  publishedAt: props.publishedAt,
});

const answerData = (answer: AnswerProps) => ({
  authorType: answer.author.type,
  authorId: answer.author.id,
  displayName: answer.displayName,
  body: answer.body,
  isVerifiedBuyer: answer.isVerifiedBuyer,
  createdAt: answer.createdAt,
  ...moderation(answer),
});

@Injectable()
export class PrismaQuestionRepository implements QuestionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<ProductQuestion | null> {
    const row = await this.prisma.productQuestion.findUnique({ where: { id }, include });
    return row === null ? null : toDomain(row);
  }

  async create(question: ProductQuestion): Promise<void> {
    const s = question.snapshot();
    await this.prisma.productQuestion.create({
      data: {
        id: s.id,
        productId: s.productId,
        customerId: s.customerId,
        displayName: s.displayName,
        body: s.body,
        createdAt: s.createdAt,
        answersCount: question.answersCount,
        ...moderation(s),
        answers: { create: s.answers.map((answer) => ({ id: answer.id, ...answerData(answer) })) },
      },
    });
  }

  async save(question: ProductQuestion, expectedVersion: number): Promise<void> {
    const s = question.snapshot();
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.productQuestion.updateMany({
        where: { id: s.id, version: expectedVersion },
        data: { ...moderation(s), answersCount: question.answersCount, version: { increment: 1 } },
      });
      if (updated.count === 0) throw new ConcurrencyConflictError('ProductQuestion', s.id);
      await tx.productAnswer.deleteMany({
        where: { questionId: s.id, id: { notIn: s.answers.map((answer) => answer.id) } },
      });
      for (const answer of s.answers) {
        await tx.productAnswer.upsert({
          where: { id: answer.id },
          create: { id: answer.id, questionId: s.id, ...answerData(answer) },
          update: moderation(answer),
        });
      }
    });
    question.persistedAs(expectedVersion + 1);
  }

  async delete(question: ProductQuestion, expectedVersion: number): Promise<void> {
    const deleted = await this.prisma.productQuestion.deleteMany({
      where: { id: question.snapshot().id, version: expectedVersion },
    });
    if (deleted.count === 0) throw new ConcurrencyConflictError('ProductQuestion', question.snapshot().id);
  }
}

/** La de la tienda primero; después las de compradores por fecha. */
function publicAnswers(rows: readonly AnswerRow[]): PublicAnswerView[] {
  return rows
    .filter((row) => row.status === 'approved' && row.publishedAt !== null)
    .sort(
      (a, b) =>
        Number(b.authorType === 'staff') - Number(a.authorType === 'staff') ||
        (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0),
    )
    .map((row) => ({
      id: row.id,
      displayName: row.displayName,
      body: row.body,
      isStore: row.authorType === 'staff',
      isVerifiedBuyer: row.isVerifiedBuyer,
      publishedAt: row.publishedAt ?? row.createdAt,
    }));
}

const PUBLIC_ORDER: Record<PublicQuestionSort, Prisma.ProductQuestionOrderByWithRelationInput[]> = {
  recent: [{ publishedAt: 'desc' }, { id: 'asc' }],
  answered: [{ answersCount: 'desc' }, { publishedAt: 'desc' }, { id: 'asc' }],
};

const backofficeAnswer = (row: AnswerRow): BackofficeAnswerView => ({
  id: row.id,
  authorType: row.authorType === 'staff' ? 'staff' : 'customer',
  authorId: row.authorId,
  displayName: row.displayName,
  body: row.body,
  isVerifiedBuyer: row.isVerifiedBuyer,
  status: row.status as QuestionStatus,
  flags: row.moderationFlags,
  rejectionReason: row.rejectionReason,
  moderatedAt: row.moderatedAt,
  moderatedByStaffId: row.moderatedByStaffId,
  publishedAt: row.publishedAt,
  createdAt: row.createdAt,
});

@Injectable()
export class PrismaQuestionQueries implements QuestionQueries {
  constructor(private readonly prisma: PrismaService) {}

  async publicQuestions(filter: {
    productId: string;
    sort: PublicQuestionSort;
    page: number;
    pageSize: number;
  }): Promise<{ items: PublicQuestionView[]; total: number }> {
    const where = {
      productId: filter.productId,
      status: 'approved',
    } satisfies Prisma.ProductQuestionWhereInput;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.productQuestion.findMany({
        where,
        include,
        orderBy: PUBLIC_ORDER[filter.sort],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.productQuestion.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        displayName: row.displayName,
        body: row.body,
        publishedAt: row.publishedAt ?? row.createdAt,
        answers: publicAnswers(row.answers),
      })),
      total,
    };
  }

  async forCustomer(customerId: string): Promise<CustomerQuestionView[]> {
    const rows = await this.prisma.productQuestion.findMany({
      where: { customerId },
      include: { ...include, product: { select: { title: true, slug: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      productId: row.productId,
      productTitle: row.product.title,
      productSlug: row.product.slug,
      body: row.body,
      status: row.status as QuestionStatus,
      rejectionReason: row.rejectionReason,
      publishedAt: row.publishedAt,
      createdAt: row.createdAt,
      version: row.version,
      answers: publicAnswers(row.answers),
    }));
  }

  async backofficeList(
    filter: BackofficeQuestionFilter,
  ): Promise<{ items: BackofficeQuestionSummary[]; total: number }> {
    const where: Prisma.ProductQuestionWhereInput = {
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(filter.productId === null ? {} : { productId: filter.productId }),
      ...(filter.unanswered ? { status: 'approved', answersCount: 0 } : {}),
      ...(filter.pendingAnswers ? { answers: { some: { status: 'pending' } } } : {}),
      ...(filter.q === null
        ? {}
        : {
            OR: [
              { body: { contains: filter.q, mode: 'insensitive' } },
              { product: { title: { contains: filter.q, mode: 'insensitive' } } },
              { customer: { email: { contains: filter.q, mode: 'insensitive' } } },
            ],
          }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.productQuestion.findMany({
        where,
        include: {
          ...include,
          product: { select: { title: true } },
          customer: { select: { email: true } },
        },
        // Lo que espera al personal primero (pendientes y sin responder), de lo más antiguo.
        orderBy: [{ status: 'asc' }, { answersCount: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.productQuestion.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        productId: row.productId,
        productTitle: row.product.title,
        customerEmail: row.customer?.email ?? null,
        displayName: row.displayName,
        body: row.body,
        status: row.status as QuestionStatus,
        flags: row.moderationFlags,
        answersCount: row.answersCount,
        pendingAnswers: row.answers.filter((answer) => answer.status === 'pending').length,
        createdAt: row.createdAt,
      })),
      total,
    };
  }

  async backofficeDetail(questionId: string): Promise<BackofficeQuestionDetail | null> {
    const row = await this.prisma.productQuestion.findUnique({
      where: { id: questionId },
      include: {
        ...include,
        product: { select: { title: true, slug: true } },
        customer: { select: { email: true } },
      },
    });
    if (row === null) return null;
    return {
      id: row.id,
      productId: row.productId,
      productTitle: row.product.title,
      productSlug: row.product.slug,
      customerId: row.customerId,
      customerEmail: row.customer?.email ?? null,
      displayName: row.displayName,
      body: row.body,
      status: row.status as QuestionStatus,
      flags: row.moderationFlags,
      rejectionReason: row.rejectionReason,
      moderatedAt: row.moderatedAt,
      moderatedByStaffId: row.moderatedByStaffId,
      publishedAt: row.publishedAt,
      createdAt: row.createdAt,
      version: row.version,
      answers: row.answers.map(backofficeAnswer),
    };
  }

  async contact(questionId: string): Promise<QuestionContact | null> {
    const row = await this.prisma.productQuestion.findUnique({
      where: { id: questionId },
      select: {
        product: { select: { title: true, slug: true } },
        customer: { select: { email: true, firstName: true, status: true } },
      },
    });
    if (row?.customer === null || row?.customer === undefined || row.customer.status !== 'active')
      return null;
    return {
      email: row.customer.email,
      firstName: row.customer.firstName,
      productTitle: row.product.title,
      productSlug: row.product.slug,
    };
  }
}
