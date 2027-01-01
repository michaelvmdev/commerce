import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { writeOutbox } from '../../../../shared/infrastructure/persistence/outbox';
import {
  type AnonymizationInput,
  type DataSubject,
  type DataSubjectRequestFilter,
  type DataSubjectRequestQueries,
  type DataSubjectRequestRepository,
  type DataSubjectRequestRow,
  type PersonalDataExport,
  type PersonalDataVault,
} from '../../application/privacy-ports';
import {
  ANONYMIZED_NAME,
  DataSubjectRequest,
  type DataSubjectRequestChannel,
  type DataSubjectRequestProps,
  type PendingObligations,
} from '../../domain/data-subject-request';

type Tx = Prisma.TransactionClient;
type RequestRow = Prisma.DataSubjectRequestGetPayload<object>;

/** Devoluciones que todavía esperan recepción, inspección o reembolso. */
const OPEN_RETURN_STATUSES = [
  'requested',
  'approved',
  'awaiting_shipment',
  'in_transit',
  'received',
  'inspected',
] as const;

/** Correos del Libro de Reclamaciones: se conservan (la hoja y su respuesta son obligatorias). */
const COMPLAINT_NOTIFICATION_PREFIX = 'complaint_';

function toDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function toProps(row: RequestRow): DataSubjectRequestProps {
  return {
    id: row.id,
    customerId: row.customerId,
    email: row.email,
    type: row.type,
    channel: row.channel as DataSubjectRequestChannel,
    status: row.status,
    details: row.details,
    dueOn: toDate(row.dueAt),
    response: row.response,
    handledByStaffId: row.handledByStaffId,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    version: row.version,
  };
}

function requestData(s: DataSubjectRequestProps) {
  return {
    status: s.status,
    response: s.response,
    handledByStaffId: s.handledByStaffId,
    completedAt: s.completedAt,
  };
}

async function createRequest(tx: Tx, request: DataSubjectRequest): Promise<void> {
  const s = request.snapshot();
  await tx.dataSubjectRequest.create({
    data: {
      id: s.id,
      customerId: s.customerId,
      email: s.email,
      type: s.type,
      channel: s.channel,
      details: s.details,
      dueAt: new Date(`${s.dueOn}T00:00:00Z`),
      createdAt: s.createdAt,
      version: s.version,
      ...requestData(s),
    },
  });
}

async function saveRequest(tx: Tx, request: DataSubjectRequest, expectedVersion: number): Promise<void> {
  const s = request.snapshot();
  const updated = await tx.dataSubjectRequest.updateMany({
    where: { id: s.id, version: expectedVersion },
    data: { ...requestData(s), version: expectedVersion + 1 },
  });
  if (updated.count === 0) throw new ConcurrencyConflictError('DataSubjectRequest', s.id);
}

@Injectable()
export class PrismaDataSubjectRequestRepository implements DataSubjectRequestRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<DataSubjectRequest | null> {
    const row = await this.prisma.dataSubjectRequest.findUnique({ where: { id } });
    return row === null ? null : DataSubjectRequest.restore(toProps(row));
  }

  async create(request: DataSubjectRequest): Promise<void> {
    await createRequest(this.prisma, request);
  }

  async save(request: DataSubjectRequest, expectedVersion: number): Promise<void> {
    await saveRequest(this.prisma, request, expectedVersion);
  }
}

@Injectable()
export class PrismaDataSubjectRequestQueries implements DataSubjectRequestQueries {
  constructor(private readonly prisma: PrismaService) {}

  async list(filter: DataSubjectRequestFilter): Promise<{ items: DataSubjectRequestRow[]; total: number }> {
    const where: Prisma.DataSubjectRequestWhereInput = {
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(filter.type === null ? {} : { type: filter.type }),
      ...(filter.overdueBefore === null
        ? {}
        : {
            status: { in: ['received', 'in_progress'] },
            dueAt: { lt: new Date(`${filter.overdueBefore}T00:00:00Z`) },
          }),
      ...(filter.q === null ? {} : { email: { contains: filter.q.trim().toLowerCase() } }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.dataSubjectRequest.findMany({
        where,
        // Abiertas primero, por vencimiento; luego las atendidas, las más recientes primero.
        orderBy: [{ completedAt: { sort: 'desc', nulls: 'first' } }, { dueAt: 'asc' }, { createdAt: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
      this.prisma.dataSubjectRequest.count({ where }),
    ]);
    return {
      total,
      items: rows.map((row) => {
        const p = toProps(row);
        return {
          id: p.id,
          customerId: p.customerId,
          email: p.email,
          type: p.type,
          channel: p.channel,
          status: p.status,
          dueOn: p.dueOn,
          createdAt: p.createdAt,
          completedAt: p.completedAt,
        };
      }),
    };
  }
}

/** Pedidos del titular: los de su cuenta y los de invitado con su correo. */
function subjectOrders(subject: DataSubject): Prisma.OrderWhereInput {
  return {
    OR: [
      ...(subject.customerId === null ? [] : [{ customerId: subject.customerId }]),
      { email: { equals: subject.email, mode: 'insensitive' } },
    ],
  };
}

function byCustomerOrEmail(subject: DataSubject, emailField: string): { OR: Record<string, unknown>[] } {
  return {
    OR: [
      ...(subject.customerId === null ? [] : [{ customerId: subject.customerId }]),
      { [emailField]: { equals: subject.email, mode: 'insensitive' } },
    ],
  };
}

const cents = (value: bigint | null): number | null => (value === null ? null : Number(value));

@Injectable()
export class PrismaPersonalDataVault implements PersonalDataVault {
  constructor(private readonly prisma: PrismaService) {}

  async obligations(subject: DataSubject): Promise<PendingObligations> {
    const orders = await this.prisma.order.findMany({
      where: subjectOrders(subject),
      select: { number: true, status: true, fulfillmentStatus: true },
      orderBy: { number: 'asc' },
    });
    const returns = await this.prisma.returnRequest.findMany({
      where: { order: subjectOrders(subject), status: { in: [...OPEN_RETURN_STATUSES] } },
      select: { number: true },
      orderBy: { number: 'asc' },
    });
    return {
      unpaidOrders: orders.filter((o) => o.status === 'pending_payment').map((o) => Number(o.number)),
      ordersInProgress: orders
        .filter(
          (o) =>
            o.status === 'confirmed' &&
            o.fulfillmentStatus !== 'delivered' &&
            o.fulfillmentStatus !== 'returned_to_sender',
        )
        .map((o) => Number(o.number)),
      returnsInProgress: returns.map((r) => r.number.toString()),
    };
  }

  /** Lo de marketing del titular para la descarga ARCO. */
  private async marketingOf(db: PrismaService, subject: DataSubject): Promise<Record<string, unknown>> {
    const alertWhere = byCustomerOrEmail(subject, 'email');
    const product = { variant: { select: { title: true, product: { select: { title: true } } } } } as const;
    const [preferences, backInStock, priceDrops, flows, campaigns] = await Promise.all([
      subject.customerId === null
        ? Promise.resolve([])
        : db.notificationPreference.findMany({ where: { customerId: subject.customerId } }),
      db.backInStockSubscription.findMany({
        where: alertWhere as Prisma.BackInStockSubscriptionWhereInput,
        include: product,
      }),
      db.priceDropSubscription.findMany({
        where: alertWhere as Prisma.PriceDropSubscriptionWhereInput,
        include: product,
      }),
      subject.customerId === null
        ? Promise.resolve([])
        : db.marketingFlowEnrollment.findMany({
            where: { customerId: subject.customerId },
            orderBy: { enrolledAt: 'asc' },
            include: { flow: { select: { name: true } } },
          }),
      subject.customerId === null
        ? Promise.resolve([])
        : db.marketingCampaignRecipient.findMany({
            where: { customerId: subject.customerId },
            include: { campaign: { select: { name: true, startedAt: true } } },
          }),
    ]);
    const productName = (row: (typeof backInStock)[number]) =>
      [row.variant.product.title, row.variant.title].filter(Boolean).join(' · ');
    return {
      topics: preferences.map((p) => ({
        channel: p.channel,
        topic: p.topic,
        enabled: p.enabled,
        updatedAt: p.updatedAt,
      })),
      backInStock: backInStock.map((row) => ({
        product: productName(row),
        createdAt: row.createdAt,
        notifiedAt: row.notifiedAt,
      })),
      priceDrops: priceDrops.map((row) => ({
        product: productName(row),
        thresholdCents: row.thresholdCents === null ? null : Number(row.thresholdCents),
        createdAt: row.createdAt,
        notifiedAt: row.notifiedAt,
      })),
      flows: flows.map((e) => ({
        flow: e.flow.name,
        status: e.status,
        stepsSent: e.currentStep,
        exitReason: e.exitReason,
        enrolledAt: e.enrolledAt,
        completedAt: e.completedAt,
      })),
      campaigns: campaigns.map((r) => ({
        campaign: r.campaign.name,
        status: r.status,
        skipReason: r.skipReason,
        processedAt: r.processedAt,
      })),
    };
  }

  async export(subject: DataSubject, now: Date): Promise<PersonalDataExport> {
    const db = this.prisma;
    const customer =
      subject.customerId === null
        ? null
        : await db.customer.findUnique({
            where: { id: subject.customerId },
            include: {
              addresses: { where: { archivedAt: null }, include: { ubigeo: true } },
              companies: true,
              metrics: true,
              segmentMemberships: { include: { segment: { select: { name: true } } } },
              wishlists: {
                orderBy: { createdAt: 'asc' },
                include: {
                  items: {
                    orderBy: { addedAt: 'desc' },
                    include: { variant: { select: { sku: true, product: { select: { title: true } } } } },
                  },
                },
              },
            },
          });
    const [
      consents,
      orders,
      complaints,
      requests,
      reviews,
      questions,
      answers,
      surveys,
      points,
      marketing,
      tickets,
    ] = await Promise.all([
      db.consent.findMany({
        where: byCustomerOrEmail(subject, 'email'),
        orderBy: { occurredAt: 'asc' },
        include: { legalDocumentVersion: { select: { versionNumber: true } } },
      }),
      db.order.findMany({
        where: subjectOrders(subject),
        orderBy: { placedAt: 'asc' },
        include: {
          lines: { orderBy: { position: 'asc' } },
          addresses: true,
          invoiceData: true,
          returnRequests: { orderBy: { createdAt: 'asc' } },
        },
      }),
      db.complaint.findMany({
        where: { consumerEmail: { equals: subject.email, mode: 'insensitive' } },
        orderBy: { filedAt: 'asc' },
      }),
      db.dataSubjectRequest.findMany({
        where: byCustomerOrEmail(subject, 'email') as Prisma.DataSubjectRequestWhereInput,
        orderBy: { createdAt: 'asc' },
      }),
      subject.customerId === null
        ? Promise.resolve([])
        : db.review.findMany({
            where: { customerId: subject.customerId },
            orderBy: { createdAt: 'asc' },
            include: { product: { select: { title: true } } },
          }),
      subject.customerId === null
        ? Promise.resolve([])
        : db.productQuestion.findMany({
            where: { customerId: subject.customerId },
            orderBy: { createdAt: 'asc' },
            include: { product: { select: { title: true } } },
          }),
      subject.customerId === null
        ? Promise.resolve([])
        : db.productAnswer.findMany({
            where: { authorType: 'customer', authorId: subject.customerId },
            orderBy: { createdAt: 'asc' },
            include: { question: { select: { body: true, product: { select: { title: true } } } } },
          }),
      db.surveyResponse.findMany({
        where: { invitation: byCustomerOrEmail(subject, 'email') as Prisma.SurveyInvitationWhereInput },
        orderBy: { respondedAt: 'asc' },
        include: { survey: { select: { name: true } } },
      }),
      subject.customerId === null
        ? Promise.resolve([])
        : db.valueTransaction.findMany({
            where: { account: { customerId: subject.customerId, type: 'loyalty_points' } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            include: { order: { select: { number: true } }, couponCode: { select: { code: true } } },
          }),
      this.marketingOf(db, subject),
      db.supportTicket.findMany({
        where: byCustomerOrEmail(subject, 'requesterEmail') as Prisma.SupportTicketWhereInput,
        orderBy: { createdAt: 'asc' },
        include: {
          messages: { where: { kind: 'message' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
          order: { select: { number: true } },
        },
      }),
    ]);
    return {
      generatedAt: now.toISOString(),
      subject: { customerId: subject.customerId, email: subject.email },
      profile:
        customer === null
          ? null
          : {
              email: customer.email,
              emailVerifiedAt: customer.emailVerifiedAt,
              firstName: customer.firstName,
              lastName: customer.lastName,
              phone: customer.phone,
              documentType: customer.documentType,
              documentNumber: customer.documentNumber,
              birthDate: customer.birthDate === null ? null : toDate(customer.birthDate),
              customerType: customer.customerType,
              status: customer.status,
              createdAt: customer.createdAt,
            },
      addresses:
        customer?.addresses.map((a) => ({
          label: a.label,
          recipientName: a.recipientName,
          phone: a.phone,
          ubigeoCode: a.ubigeoCode,
          department: a.ubigeo.department,
          province: a.ubigeo.province,
          district: a.ubigeo.district,
          addressLine1: a.addressLine1,
          addressLine2: a.addressLine2,
          reference: a.reference,
          isDefaultShipping: a.isDefaultShipping,
          isDefaultBilling: a.isDefaultBilling,
        })) ?? [],
      companies:
        customer?.companies.map((c) => ({
          ruc: c.ruc,
          legalName: c.legalName,
          fiscalAddress: c.fiscalAddress,
        })) ?? [],
      consents: consents.map((c) => ({
        purpose: c.purpose,
        action: c.action,
        legalDocumentVersion: c.legalDocumentVersion?.versionNumber ?? null,
        channel: c.channel,
        ip: c.ip,
        occurredAt: c.occurredAt,
      })),
      orders: orders.map((o) => ({
        number: Number(o.number),
        placedAt: o.placedAt,
        status: o.status,
        paymentStatus: o.paymentStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        email: o.email,
        phone: o.phone,
        customerName: o.customerName,
        totalCents: cents(o.totalCents),
        refundedCents: cents(o.refundedCents),
        invoice:
          o.invoiceData === null
            ? null
            : {
                kind: o.invoiceKind,
                documentType: o.invoiceData.documentType,
                documentNumber: o.invoiceData.documentNumber,
                name: o.invoiceData.name,
                fiscalAddress: o.invoiceData.fiscalAddress,
              },
        addresses: o.addresses.map((a) => ({
          kind: a.kind,
          recipientName: a.recipientName,
          phone: a.phone,
          ubigeoCode: a.ubigeoCode,
          department: a.department,
          province: a.province,
          district: a.district,
          addressLine1: a.addressLine1,
          addressLine2: a.addressLine2,
          reference: a.reference,
        })),
        lines: o.lines.map((l) => ({
          sku: l.sku,
          product: l.productTitle,
          variant: l.variantTitle,
          quantity: l.quantity,
          totalCents: cents(l.totalCents),
        })),
      })),
      returns: orders.flatMap((o) =>
        o.returnRequests.map((r) => ({
          number: r.number.toString(),
          orderNumber: Number(o.number),
          status: r.status,
          reasonCode: r.reasonCode,
          comment: r.comment,
          createdAt: r.createdAt,
        })),
      ),
      complaints: complaints.map((c) => ({
        code: c.code,
        kind: c.kind,
        status: c.status,
        filedAt: c.filedAt,
      })),
      reviews: reviews.map((r) => ({
        product: r.product.title,
        displayName: r.displayName,
        rating: r.rating,
        title: r.title,
        body: r.body,
        fit: r.fit,
        wouldRecommend: r.wouldRecommend,
        status: r.status,
        createdAt: r.createdAt,
        publishedAt: r.publishedAt,
        editedAt: r.editedAt,
      })),
      questions: questions.map((q) => ({
        product: q.product.title,
        displayName: q.displayName,
        body: q.body,
        status: q.status,
        createdAt: q.createdAt,
        publishedAt: q.publishedAt,
      })),
      answers: answers.map((a) => ({
        product: a.question.product.title,
        question: a.question.body,
        displayName: a.displayName,
        body: a.body,
        status: a.status,
        createdAt: a.createdAt,
        publishedAt: a.publishedAt,
      })),
      surveyResponses: surveys.map((r) => ({
        survey: r.survey.name,
        score: r.score,
        comment: r.comment,
        respondedAt: r.respondedAt,
      })),
      segmentation:
        customer === null
          ? null
          : {
              metrics:
                customer.metrics === null
                  ? null
                  : {
                      ordersCount: customer.metrics.ordersCount,
                      totalSpentCents: Number(customer.metrics.totalSpentCents),
                      averageOrderValueCents: Number(customer.metrics.averageOrderValueCents),
                      firstOrderAt: customer.metrics.firstOrderAt,
                      lastOrderAt: customer.metrics.lastOrderAt,
                      returnsCount: customer.metrics.returnsCount,
                      rfmSegment: customer.metrics.rfmSegment,
                      computedAt: customer.metrics.computedAt,
                    },
              segments: customer.segmentMemberships.map((m) => ({
                name: m.segment.name,
                addedAt: m.addedAt,
              })),
            },
      marketing,
      loyaltyPoints: points.map((t) => ({
        type: t.type,
        points: Number(t.amount),
        balanceAfter: Number(t.balanceAfter),
        reason: t.reason,
        orderNumber: t.order === null ? null : Number(t.order.number),
        couponCode: t.couponCode?.code ?? null,
        expiresAt: t.expiresAt,
        createdAt: t.createdAt,
      })),
      wishlists:
        customer?.wishlists.map((w) => ({
          name: w.name,
          isDefault: w.isDefault,
          shared: w.isPublic,
          createdAt: w.createdAt,
          items: w.items.map((i) => ({
            product: i.variant.product.title,
            sku: i.variant.sku,
            priceAtAddCents: i.priceAtAddCents === null ? null : Number(i.priceAtAddCents),
            addedAt: i.addedAt,
          })),
        })) ?? [],
      supportTickets: tickets.map((t) => ({
        code: `TCK-${String(t.number).padStart(6, '0')}`,
        channel: t.channel,
        subject: t.subject,
        category: t.category,
        status: t.status,
        orderNumber: t.order === null ? null : Number(t.order.number),
        createdAt: t.createdAt,
        messages: t.messages.map((m) => ({
          fromStore: m.authorKind === 'staff',
          channel: m.channel,
          body: m.body,
          createdAt: m.createdAt,
        })),
      })),
      dataRequests: requests.map((r) => ({
        type: r.type,
        status: r.status,
        createdAt: r.createdAt,
        dueOn: toDate(r.dueAt),
        completedAt: r.completedAt,
        response: r.response,
      })),
    };
  }

  /**
   * Una transacción: reemplaza los datos personales de la cuenta y de los pedidos del titular,
   * borra credenciales, sesiones, direcciones y suscripciones, guarda la solicitud completada y,
   * si algún pedido llegó a pagarse, deja `CustomerAnonymized` en el outbox.
   *
   * Se conservan por obligación legal: documento y nombre del comprobante (`order_invoice_data`),
   * el Libro de Reclamaciones y sus correos, y los consentimientos (hechos inmutables, prueba de
   * que el tratamiento fue lícito). Ver doc 08 §2.2.
   */
  async anonymize(input: AnonymizationInput): Promise<{ readonly paidOrderIds: readonly string[] }> {
    const { subject, replacementEmail, now } = input;
    return this.prisma.$transaction(async (tx) => {
      const orders = await tx.order.findMany({
        where: subjectOrders(subject),
        select: { id: true, paidAt: true },
        orderBy: { placedAt: 'asc' },
      });
      const orderIds = orders.map((o) => o.id);
      const paidOrderIds = orders.filter((o) => o.paidAt !== null).map((o) => o.id);

      if (orderIds.length > 0) {
        await tx.order.updateMany({
          where: { id: { in: orderIds } },
          data: {
            email: replacementEmail,
            phone: null,
            customerName: ANONYMIZED_NAME,
            customerNote: null,
            referrer: null,
            landingPage: null,
            ip: null,
            userAgent: null,
          },
        });
        await tx.orderAddress.updateMany({
          where: { orderId: { in: orderIds } },
          data: {
            recipientName: ANONYMIZED_NAME,
            phone: '',
            addressLine1: ANONYMIZED_NAME,
            addressLine2: null,
            reference: null,
            latitude: null,
            longitude: null,
          },
        });
        // Documento, nombre y domicilio fiscal se quedan: son del comprobante emitido.
        await tx.orderInvoiceData.updateMany({ where: { orderId: { in: orderIds } }, data: { email: null } });
        await tx.paymentAttempt.updateMany({
          where: { payment: { orderId: { in: orderIds } } },
          data: { ip: null, userAgent: null },
        });
      }
      await tx.redemption.updateMany({
        where: {
          OR: [
            { orderId: { in: orderIds } },
            ...(subject.customerId === null ? [] : [{ customerId: subject.customerId }]),
          ],
        },
        data: { email: null },
      });
      await tx.cart.updateMany({
        where: byCustomerOrEmail(subject, 'email') as Prisma.CartWhereInput,
        data: { email: null },
      });
      const notifications = {
        AND: [
          byCustomerOrEmail(subject, 'recipient') as Prisma.NotificationLogWhereInput,
          { NOT: { idempotencyKey: { startsWith: COMPLAINT_NOTIFICATION_PREFIX } } },
        ],
      } satisfies Prisma.NotificationLogWhereInput;
      // Lo pendiente ya no se reintenta: el correo de destino deja de existir.
      await tx.notificationLog.updateMany({
        where: { AND: [notifications, { status: { in: ['queued', 'failed'] } }] },
        data: { status: 'failed', nextAttemptAt: null, error: 'Titular anonimizado (ARCO)' },
      });
      await tx.notificationLog.updateMany({
        where: notifications,
        data: { recipient: replacementEmail, variables: Prisma.DbNull, subject: null },
      });
      // Las respuestas a encuestas quedan (miden la tienda), sin el correo de la invitación.
      await tx.surveyInvitation.updateMany({
        where: byCustomerOrEmail(subject, 'email') as Prisma.SurveyInvitationWhereInput,
        data: { email: replacementEmail },
      });
      // Los tickets de soporte quedan (historial de atención) sin los datos del solicitante ni el
      // texto que escribió; las respuestas de la tienda se conservan.
      const tickets = await tx.supportTicket.findMany({
        where: byCustomerOrEmail(subject, 'requesterEmail') as Prisma.SupportTicketWhereInput,
        select: { id: true },
      });
      if (tickets.length > 0) {
        const ticketIds = tickets.map((t) => t.id);
        await tx.supportTicket.updateMany({
          where: { id: { in: ticketIds } },
          data: { requesterName: ANONYMIZED_NAME, requesterEmail: replacementEmail, anonymizedAt: now },
        });
        await tx.supportMessage.updateMany({
          where: { ticketId: { in: ticketIds }, authorKind: 'customer', redactedAt: null },
          data: { body: '', authorName: ANONYMIZED_NAME, redactedAt: now },
        });
        await tx.supportInboundEmail.updateMany({
          where: { ticketId: { in: ticketIds } },
          data: { fromAddress: replacementEmail, toAddresses: [], subject: null },
        });
      }
      await tx.supportInboundEmail.updateMany({
        where: { fromAddress: { equals: subject.email, mode: 'insensitive' } },
        data: { fromAddress: replacementEmail, toAddresses: [], subject: null },
      });
      await tx.customerLoginAttempt.deleteMany({
        where: byCustomerOrEmail(subject, 'email') as Prisma.CustomerLoginAttemptWhereInput,
      });
      await tx.backInStockSubscription.deleteMany({
        where: byCustomerOrEmail(subject, 'email') as Prisma.BackInStockSubscriptionWhereInput,
      });
      await tx.priceDropSubscription.deleteMany({
        where: byCustomerOrEmail(subject, 'email') as Prisma.PriceDropSubscriptionWhereInput,
      });

      if (subject.customerId !== null) {
        const customerId = subject.customerId;
        await tx.cart.updateMany({ where: { customerId, status: 'active' }, data: { status: 'expired' } });
        await tx.customerRefreshToken.deleteMany({ where: { customerId } });
        await tx.emailVerification.deleteMany({ where: { customerId } });
        await tx.passwordReset.deleteMany({ where: { customerId } });
        await tx.customerCredential.deleteMany({ where: { customerId } });
        await tx.customerAddress.deleteMany({ where: { customerId } });
        await tx.customerCompany.deleteMany({ where: { customerId } });
        await tx.notificationPreference.deleteMany({ where: { customerId } });
        await tx.inboxNotification.deleteMany({ where: { customerId } });
        await tx.segmentMembership.deleteMany({ where: { customerId } });
        // Marketing: sale de los flujos y de las campañas pendientes; el historial queda sin el correo.
        await tx.marketingFlowEnrollment.updateMany({
          where: { customerId, status: 'active' },
          data: { status: 'exited', exitReason: 'anonymized', nextRunAt: null, completedAt: now },
        });
        await tx.marketingFlowEnrollment.updateMany({
          where: { customerId },
          data: { email: replacementEmail },
        });
        await tx.marketingCampaignRecipient.updateMany({
          where: { customerId, status: 'pending' },
          data: { status: 'skipped', skipReason: 'anonymized', processedAt: now },
        });
        await tx.marketingCampaignRecipient.updateMany({
          where: { customerId },
          data: { email: replacementEmail },
        });
        await tx.customerMetrics.deleteMany({ where: { customerId } });
        await tx.customerNote.deleteMany({ where: { customerId } });
        await tx.wishlist.deleteMany({ where: { customerId } });
        // Las reseñas quedan (son opinión sobre el producto, no identifican) pero sin el nombre.
        await tx.review.updateMany({ where: { customerId }, data: { displayName: 'Cliente' } });
        // Igual las preguntas y las respuestas que dio como comprador.
        await tx.productQuestion.updateMany({ where: { customerId }, data: { displayName: 'Cliente' } });
        await tx.productAnswer.updateMany({
          where: { authorType: 'customer', authorId: customerId },
          data: { displayName: 'Cliente' },
        });
        await this.closePointsAccount(tx, customerId, now);
        await tx.customer.updateMany({
          where: { id: customerId, status: { not: 'anonymized' } },
          data: {
            email: replacementEmail,
            emailNormalized: replacementEmail,
            emailVerifiedAt: null,
            phone: null,
            firstName: ANONYMIZED_NAME,
            lastName: ANONYMIZED_NAME,
            documentType: null,
            documentNumber: null,
            birthDate: null,
            tags: [],
            lastActivityAt: null,
            status: 'anonymized',
            anonymizedAt: now,
            version: { increment: 1 },
          },
        });
      }

      if (input.expectedVersion === null) await createRequest(tx, input.request);
      else await saveRequest(tx, input.request, input.expectedVersion);
      if (paidOrderIds.length > 0) await writeOutbox(tx, [input.event(paidOrderIds)]);
      return { paidOrderIds };
    });
  }

  /**
   * Cancelación de la cuenta: el saldo de puntos se pierde con un ajuste que queda en el libro, la
   * cuenta se cierra y los cupones de puntos sin usar se desactivan.
   */
  private async closePointsAccount(
    tx: Prisma.TransactionClient,
    customerId: string,
    now: Date,
  ): Promise<void> {
    const [account] = await tx.$queryRaw<{ id: string; balance: bigint }[]>`
      SELECT id, balance FROM value_accounts
       WHERE customer_id = ${customerId}::uuid AND type = 'loyalty_points'
       FOR UPDATE`;
    if (account === undefined) return;
    if (account.balance > 0n) {
      await tx.valueTransaction.create({
        data: {
          accountId: account.id,
          type: 'adjust',
          amount: -account.balance,
          balanceAfter: 0n,
          reason: 'Cuenta eliminada por el titular (ARCO)',
          createdByType: 'system',
          createdAt: now,
        },
      });
    }
    await tx.valueAccount.update({
      where: { id: account.id },
      data: {
        balance: account.balance > 0n ? 0n : account.balance,
        status: 'closed',
        version: { increment: 1 },
      },
    });
    await tx.couponCode.updateMany({
      where: {
        customerId,
        usedCount: 0,
        reservedCount: 0,
        isActive: true,
        coupon: { promotion: { managedBy: 'loyalty' } },
      },
      data: { isActive: false },
    });
  }
}
