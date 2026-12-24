import { Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate, Money, addTax, rateToBasisPoints } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import {
  type B2bCustomerFilter,
  type B2bCustomerRepository,
  type B2bCustomerRow,
  type B2bDirectory,
  type B2bReadModel,
  type CreditFacts,
  type CreditLedger,
  type Page,
  type QuoteConversion,
  type QuoteFilter,
  type QuoteRepository,
  type QuoteRow,
  type ShipToPlace,
} from '../../application/b2b-ports';
import {
  B2bCustomer,
  type B2bCustomerProps,
  type B2bCustomerStatus,
  type CreditLine,
  type CreditStatus,
  type CreditTermsDays,
} from '../../domain/b2b-customer';
import { type PricedVariant, Quote, type QuoteProps, type QuoteStatus } from '../../domain/quote';
import { b2bOrderNumber, type SalesOrder } from '../../domain/sales-order';
import { orderData } from './prisma-sales';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isoDate = (date: Date): IsoDate => date.toISOString().slice(0, 10) as IsoDate;
const dbDate = (date: IsoDate): Date => new Date(`${date}T00:00:00Z`);

// ─── Clientes B2B ────────────────────────────────────────────────────────────

const customerInclude = {
  contacts: { orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }] },
  creditProfile: true,
} satisfies Prisma.CustomerInclude;

type CustomerRow = Prisma.CustomerGetPayload<{ include: typeof customerInclude }>;

function creditOf(row: CustomerRow['creditProfile']): CreditLine | null {
  if (row === null) return null;
  return {
    limitCents: Number(row.creditLimitCents),
    termsDays: row.termsDays,
    status: row.status as CreditStatus,
    approvedByUserId: row.approvedByUserId,
    approvedAt: row.approvedAt,
    reviewOn: row.reviewAt === null ? null : isoDate(row.reviewAt),
    notes: row.notes,
    request:
      row.approvalRequestId === null || row.requestedLimitCents === null || row.requestedTermsDays === null
        ? null
        : {
            limitCents: Number(row.requestedLimitCents),
            termsDays: row.requestedTermsDays as CreditTermsDays,
            approvalRequestId: row.approvalRequestId,
            notes: row.requestNotes,
          },
  };
}

function customerOf(row: CustomerRow): B2bCustomer {
  return B2bCustomer.restore({
    id: row.id,
    documentNumber: row.documentNumber,
    legalName: row.name,
    tradeName: row.tradeName,
    fiscalAddress: row.fiscalAddress ?? '',
    ubigeoCode: row.ubigeoCode,
    email: row.email,
    phone: row.phone,
    isWithholdingAgent: row.isWithholdingAgent,
    isGoodTaxpayer: row.isGoodTaxpayer,
    priceListId: row.priceListId,
    salesRepUserId: row.salesRepUserId,
    status: row.status as B2bCustomerStatus,
    contacts: row.contacts.map((contact) => ({
      id: contact.id,
      name: contact.name,
      role: contact.role,
      email: contact.email,
      phone: contact.phone,
      isPrimary: contact.isPrimary,
    })),
    credit: creditOf(row.creditProfile),
    version: row.version,
  });
}

function customerColumns(c: B2bCustomerProps) {
  return {
    kind: 'b2b' as const,
    name: c.legalName,
    tradeName: c.tradeName,
    fiscalAddress: c.fiscalAddress,
    ubigeoCode: c.ubigeoCode,
    email: c.email,
    phone: c.phone,
    isWithholdingAgent: c.isWithholdingAgent,
    isGoodTaxpayer: c.isGoodTaxpayer,
    priceListId: c.priceListId,
    salesRepUserId: c.salesRepUserId,
    paymentTermsDays: c.credit?.status === 'active' ? c.credit.termsDays : 0,
    status: c.status,
  };
}

async function writeChildren(tx: Prisma.TransactionClient, customerId: string, c: B2bCustomerProps) {
  await tx.customerContact.deleteMany({ where: { customerId } });
  if (c.contacts.length > 0) {
    await tx.customerContact.createMany({
      data: c.contacts.map((contact) => ({
        id: contact.id,
        customerId,
        name: contact.name,
        role: contact.role,
        email: contact.email,
        phone: contact.phone,
        isPrimary: contact.isPrimary,
      })),
    });
  }
  const credit = c.credit;
  if (credit === null) {
    await tx.customerCreditProfile.deleteMany({ where: { customerId } });
    return;
  }
  const data = {
    creditLimitCents: BigInt(credit.limitCents),
    termsDays: credit.termsDays,
    status: credit.status,
    approvedByUserId: credit.approvedByUserId,
    approvedAt: credit.approvedAt,
    reviewAt: credit.reviewOn === null ? null : dbDate(credit.reviewOn),
    notes: credit.notes,
    approvalRequestId: credit.request?.approvalRequestId ?? null,
    requestedLimitCents: credit.request === null ? null : BigInt(credit.request.limitCents),
    requestedTermsDays: credit.request?.termsDays ?? null,
    requestNotes: credit.request?.notes ?? null,
  };
  await tx.customerCreditProfile.upsert({
    where: { customerId },
    create: { customerId, ...data },
    update: data,
  });
}

@Injectable()
export class PrismaB2bCustomerRepository implements B2bCustomerRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<B2bCustomer | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.customer.findFirst({
      where: { id, kind: 'b2b' },
      include: customerInclude,
    });
    return row === null ? null : customerOf(row);
  }

  async create(
    customer: B2bCustomer,
  ): Promise<{ outcome: 'created' | 'upgraded' | 'exists'; id: string; version: number }> {
    const c = customer.snapshot();
    return this.prisma.$transaction(async (tx) => {
      const [existing] = await tx.$queryRaw<{ id: string; kind: string; version: number }[]>`
        SELECT id, kind::text AS kind, version FROM customers
        WHERE document_type = 'ruc' AND document_number = ${c.documentNumber}
        FOR UPDATE`;
      if (existing !== undefined && existing.kind === 'b2b')
        return { outcome: 'exists' as const, id: existing.id, version: existing.version };
      if (existing !== undefined) {
        // El cliente B2C de la tienda pasa a B2B: conserva su id, pedidos y comprobantes.
        await tx.customer.update({
          where: { id: existing.id },
          data: { ...customerColumns(c), anonymizedAt: null, version: existing.version + 1 },
        });
        await writeChildren(tx, existing.id, c);
        return { outcome: 'upgraded' as const, id: existing.id, version: existing.version + 1 };
      }
      await tx.customer.create({
        data: {
          id: c.id,
          documentType: 'ruc',
          documentNumber: c.documentNumber,
          ...customerColumns(c),
          version: 0,
        },
      });
      await writeChildren(tx, c.id, c);
      return { outcome: 'created' as const, id: c.id, version: 0 };
    });
  }

  async save(customer: B2bCustomer, expectedVersion: number): Promise<boolean> {
    const c = customer.snapshot();
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.customer.updateMany({
        where: { id: c.id, kind: 'b2b', version: expectedVersion },
        data: { ...customerColumns(c), version: c.version },
      });
      if (updated.count === 0) return false;
      await writeChildren(tx, c.id, c);
      return true;
    });
  }
}

// ─── Cotizaciones ────────────────────────────────────────────────────────────

const quoteInclude = { lines: { orderBy: { lineNumber: 'asc' } } } satisfies Prisma.QuoteInclude;
type QuoteRowDb = Prisma.QuoteGetPayload<{ include: typeof quoteInclude }>;

function quoteOf(row: QuoteRowDb): Quote {
  return Quote.restore({
    id: row.id,
    number: row.number,
    customerId: row.customerId,
    priceListId: row.priceListId,
    status: row.status,
    currency: 'PEN',
    validUntil: isoDate(row.validUntil),
    terms: row.terms,
    salesRepUserId: row.salesRepUserId,
    approvalRequestId: row.approvalRequestId,
    statusReason: row.statusReason,
    convertedSalesOrderId: row.convertedSalesOrderId,
    lines: row.lines.map((line) => ({
      id: line.id,
      lineNumber: line.lineNumber,
      variantId: line.variantId,
      sku: line.sku,
      description: line.description,
      quantity: line.quantity.toNumber(),
      listUnitPriceCents: Number(line.listUnitPriceCents),
      discountBasisPoints: Math.round((line.discountPercent?.toNumber() ?? 0) * 100),
      unitPriceCents: Number(line.unitPriceCents),
      totalCents: Number(line.totalCents),
      taxCategory: line.taxCategory,
      taxCents: Number(line.taxCents),
      belowMinimum: line.belowMinimum,
    })),
    totals: {
      subtotalCents: Number(row.subtotalCents),
      discountCents: Number(row.discountCents),
      taxCents: Number(row.taxCents),
      totalCents: Number(row.totalCents),
    },
    version: row.version,
  });
}

function quoteHeader(q: QuoteProps) {
  return {
    status: q.status,
    validUntil: dbDate(q.validUntil),
    subtotalCents: BigInt(q.totals.subtotalCents),
    discountCents: BigInt(q.totals.discountCents),
    taxCents: BigInt(q.totals.taxCents),
    totalCents: BigInt(q.totals.totalCents),
    terms: q.terms,
    salesRepUserId: q.salesRepUserId,
    approvalRequestId: q.approvalRequestId,
    statusReason: q.statusReason,
    convertedSalesOrderId: q.convertedSalesOrderId,
    version: q.version,
  };
}

function quoteLines(q: QuoteProps): Prisma.QuoteLineCreateManyInput[] {
  return q.lines.map((line) => ({
    id: line.id,
    quoteId: q.id,
    lineNumber: line.lineNumber,
    variantId: line.variantId,
    sku: line.sku,
    description: line.description,
    quantity: new Prisma.Decimal(line.quantity),
    listUnitPriceCents: BigInt(line.listUnitPriceCents),
    discountPercent: new Prisma.Decimal(line.discountBasisPoints).div(100),
    unitPriceCents: BigInt(line.unitPriceCents),
    totalCents: BigInt(line.totalCents),
    taxCategory: line.taxCategory,
    taxCents: BigInt(line.taxCents),
    belowMinimum: line.belowMinimum,
  }));
}

@Injectable()
export class PrismaQuoteRepository implements QuoteRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<Quote | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.quote.findUnique({ where: { id }, include: quoteInclude });
    return row === null ? null : quoteOf(row);
  }

  async nextNumber(): Promise<string> {
    const [row] = (await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT nextval('quote_number_seq') AS n`) as [
      { n: bigint },
    ];
    return `COT-${String(row.n).padStart(6, '0')}`;
  }

  async create(quote: Quote): Promise<void> {
    const q = quote.snapshot();
    await this.prisma.$transaction(async (tx) => {
      // Siempre nace en borrador: las líneas solo se escriben en borrador (trigger).
      await tx.quote.create({
        data: {
          id: q.id,
          number: q.number,
          customerId: q.customerId,
          priceListId: q.priceListId,
          currency: q.currency,
          ...quoteHeader(q),
          status: 'draft',
        },
      });
      await tx.quoteLine.createMany({ data: quoteLines(q) });
    });
  }

  async save(quote: Quote, expectedVersion: number): Promise<boolean> {
    const q = quote.snapshot();
    return this.prisma.$transaction(async (tx) => {
      // Las líneas cambian solo en borrador: se reescriben antes de que la cabecera salga de él.
      const [current] = await tx.$queryRaw<{ status: QuoteStatus; version: number }[]>`
        SELECT status::text AS status, version FROM quotes WHERE id = ${q.id}::uuid FOR UPDATE`;
      if (current === undefined || current.version !== expectedVersion) return false;
      if (current.status === 'draft') {
        await tx.quote.update({
          where: { id: q.id },
          data: { ...quoteHeader(q), status: 'draft' },
        });
        await tx.quoteLine.deleteMany({ where: { quoteId: q.id } });
        await tx.quoteLine.createMany({ data: quoteLines(q) });
      }
      await tx.quote.update({ where: { id: q.id }, data: quoteHeader(q) });
      return true;
    });
  }

  async expireDue(today: IsoDate, limit: number): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE quotes SET status = 'expired', version = version + 1, updated_at = now()
      WHERE id IN (
        SELECT id FROM quotes WHERE status = 'sent' AND valid_until < ${dbDate(today)}::date
        ORDER BY valid_until LIMIT ${limit}
      )`;
  }
}

/** Aceptar: bloquea la cotización, crea el pedido `VD-` y la marca aceptada, todo junto. */
@Injectable()
export class PrismaQuoteConversion implements QuoteConversion {
  constructor(private readonly prisma: PrismaService) {}

  async convert(input: {
    quoteId: string;
    expectedVersion: number;
    today: IsoDate;
    build: (quote: Quote, number: string) => SalesOrder;
  }): Promise<Result<{ order: SalesOrder; quoteVersion: number }, DomainError>> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM quotes WHERE id = ${input.quoteId}::uuid FOR UPDATE`;
      const row = await tx.quote.findUnique({ where: { id: input.quoteId }, include: quoteInclude });
      if (row === null) return err(DomainError.notFound('sales.quote_not_found', 'La cotización no existe'));
      if (row.version !== input.expectedVersion)
        return err(
          DomainError.conflict('sales.version_mismatch', 'Otro usuario modificó la cotización: recárgala', {
            currentVersion: row.version,
          }),
        );
      const quote = quoteOf(row);
      const [seq] = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('b2b_sales_order_number_seq') AS n`;
      const order = input.build(quote, b2bOrderNumber(Number(seq?.n ?? 0)));
      const accepted = quote.accept(order.id, input.today);
      if (!accepted.ok) return accepted;
      const s = order.snapshot();
      await tx.salesOrder.create({ data: orderData(s, s.customerId as string) });
      const q = quote.snapshot();
      await tx.quote.update({
        where: { id: q.id },
        data: { status: q.status, convertedSalesOrderId: q.convertedSalesOrderId, version: q.version },
      });
      return ok({ order, quoteVersion: q.version });
    });
  }
}

// ─── Precios, crédito y directorio ───────────────────────────────────────────

interface EntryRow {
  variant_id: string;
  price_list_id: string;
  price_cents: bigint;
  minimum_price_cents: bigint | null;
  prices_include_tax: boolean;
}

@Injectable()
export class PrismaB2bDirectory implements B2bDirectory {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queryBus: QueryBus,
  ) {}

  async prices(
    lines: readonly { variantId: string; quantity: number }[],
    priceListId: string | null,
    igvBasisPoints: number,
    on: Date,
  ): Promise<Map<string, PricedVariant>> {
    const ids = [...new Set(lines.map((line) => line.variantId).filter((id) => UUID.test(id)))];
    const result = new Map<string, PricedVariant>();
    const variants = await this.prisma.variant.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        sku: true,
        name: true,
        taxCategory: true,
        isSellable: true,
        status: true,
        product: { select: { status: true } },
      },
    });
    const lists = await this.prisma.priceList.findMany({
      where: {
        isActive: true,
        OR: [{ isDefault: true }, ...(priceListId === null ? [] : [{ id: priceListId }])],
      },
      select: { id: true, isDefault: true },
    });
    const defaultId = lists.find((list) => list.isDefault)?.id ?? null;
    const customerList = lists.find((list) => list.id === priceListId && !list.isDefault)?.id ?? null;
    const listIds = lists.map((list) => list.id);
    const entries =
      listIds.length === 0
        ? []
        : await this.prisma.$queryRaw<(EntryRow & { min_quantity: Prisma.Decimal })[]>`
            SELECT e.variant_id, e.price_list_id, e.price_cents, e.minimum_price_cents, e.min_quantity,
                   l.prices_include_tax
            FROM price_list_entries e JOIN price_lists l ON l.id = e.price_list_id
            WHERE e.variant_id = ANY(${ids}::uuid[]) AND e.price_list_id = ANY(${listIds}::uuid[])
              AND (e.valid_from IS NULL OR e.valid_from <= ${on})
              AND (e.valid_to IS NULL OR e.valid_to > ${on})
              AND (l.valid_from IS NULL OR l.valid_from <= ${on})
              AND (l.valid_to IS NULL OR l.valid_to > ${on})
            ORDER BY e.min_quantity DESC`;
    const quantityOf = new Map<string, number>();
    for (const line of lines)
      quantityOf.set(line.variantId, Math.max(quantityOf.get(line.variantId) ?? 0, line.quantity));
    for (const variant of variants) {
      const quantity = quantityOf.get(variant.id) as number;
      // La lista acordada del cliente manda; si no tiene el SKU, la DEFAULT. Escala: mayor mínimo ≤ cantidad.
      const pick = (listId: string | null) =>
        listId === null
          ? undefined
          : entries.find(
              (entry) =>
                entry.variant_id === variant.id &&
                entry.price_list_id === listId &&
                entry.min_quantity.toNumber() <= quantity,
            );
      const entry = pick(customerList) ?? pick(defaultId);
      const withTax = (cents: bigint | null) => {
        if (cents === null || entry === undefined) return null;
        if (entry.prices_include_tax || variant.taxCategory !== 'gravado') return Number(cents);
        return addTax(Money.cents(Number(cents), 'PEN'), igvBasisPoints).total.cents;
      };
      result.set(variant.id, {
        variantId: variant.id,
        sku: variant.sku,
        name: variant.name,
        taxCategory: variant.taxCategory,
        listUnitPriceCents: withTax(entry?.price_cents ?? null),
        minimumUnitPriceCents: withTax(entry?.minimum_price_cents ?? null),
        sellable: variant.isSellable && variant.status === 'active' && variant.product.status === 'active',
      });
    }
    return result;
  }

  async igvRateBasisPoints(on: IsoDate): Promise<number | null> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('tax_parameter', 'igv_rate', on),
    );
    return setting.ok && setting.value.decimalValue !== null
      ? rateToBasisPoints(setting.value.decimalValue)
      : null;
  }

  async priceListActive(id: string): Promise<boolean> {
    if (!UUID.test(id)) return false;
    return (await this.prisma.priceList.count({ where: { id, isActive: true } })) > 0;
  }

  async activeUser(id: string): Promise<boolean> {
    if (!UUID.test(id)) return false;
    return (await this.prisma.user.count({ where: { id, status: 'active' } })) > 0;
  }

  async place(ubigeoCode: string): Promise<ShipToPlace | null> {
    if (!/^\d{6}$/.test(ubigeoCode)) return null;
    const row = await this.prisma.ubigeo.findFirst({
      where: { code: ubigeoCode, isActive: true },
      select: { department: true, province: true, district: true },
    });
    return row;
  }
}

@Injectable()
export class PrismaCreditLedger implements CreditLedger {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queryBus: QueryBus,
  ) {}

  async facts(customerId: string, today: IsoDate): Promise<CreditFacts> {
    const grace = await this.graceDays(today);
    const [exposure] = (await this.prisma.$queryRaw<{ receivable: bigint; orders: bigint }[]>`
      SELECT
        (SELECT COALESCE(SUM(r.balance_cents), 0) FROM receivables r
          WHERE r.customer_id = ${customerId}::uuid AND r.debtor_kind = 'customer'
            AND r.status IN ('open', 'partially_paid', 'overdue', 'disputed')) AS receivable,
        (SELECT COALESCE(SUM(ROUND(l.total_cents * (l.quantity - l.quantity_invoiced) / l.quantity)), 0)
          FROM sales_orders o JOIN sales_order_lines l ON l.sales_order_id = o.id
          WHERE o.customer_id = ${customerId}::uuid AND o.channel = 'b2b'
            AND o.status NOT IN ('cancelled', 'rejected', 'closed', 'draft')) AS orders`) as [
      { receivable: bigint; orders: bigint },
    ];
    // Agregados sin GROUP BY: siempre una fila (COALESCE evita los null).
    const [overdue] = (await this.prisma.$queryRaw<{ cents: bigint; oldest: Date | null }[]>`
      SELECT COALESCE(SUM(i.amount_cents - i.paid_cents), 0) AS cents, MIN(i.due_date) AS oldest
      FROM receivable_installments i JOIN receivables r ON r.id = i.receivable_id
      WHERE r.customer_id = ${customerId}::uuid AND r.debtor_kind = 'customer'
        AND i.status IN ('open', 'partially_paid', 'overdue')
        AND i.due_date < ${dbDate(today)}::date - ${grace}::int`) as [{ cents: bigint; oldest: Date | null }];
    const overdueCents = Number(overdue.cents);
    return {
      exposureCents: Number(exposure.receivable) + Number(exposure.orders),
      overdueCents,
      oldestOverdueOn: overdue.oldest === null ? null : isoDate(overdue.oldest),
    };
  }

  private async graceDays(on: IsoDate): Promise<number> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('business_policy', 'credit_overdue_grace_days', on),
    );
    // Política de negocio (JSON); sin versión vigente o inválida, sin gracia.
    const value = setting.ok ? Number(setting.value.jsonValue) : 0;
    return Number.isInteger(value) && value > 0 ? value : 0;
  }
}

// ─── Consultas ───────────────────────────────────────────────────────────────

@Injectable()
export class PrismaB2bReadModel implements B2bReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async customers(filter: B2bCustomerFilter): Promise<Page<B2bCustomerRow>> {
    const q = filter.q?.trim() ?? '';
    const where: Prisma.CustomerWhereInput = {
      kind: 'b2b',
      ...(filter.status === null ? {} : { status: filter.status }),
      ...(q === ''
        ? {}
        : {
            OR: [
              { documentNumber: { startsWith: q } },
              { name: { contains: q, mode: 'insensitive' } },
              { tradeName: { contains: q, mode: 'insensitive' } },
            ],
          }),
    };
    const [total, rows] = await Promise.all([
      this.prisma.customer.count({ where }),
      this.prisma.customer.findMany({
        where,
        include: { creditProfile: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
    ]);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        documentNumber: row.documentNumber,
        legalName: row.name,
        tradeName: row.tradeName,
        status: row.status as B2bCustomerStatus,
        creditStatus: (row.creditProfile?.status as CreditStatus | undefined) ?? null,
        creditLimitCents:
          row.creditProfile?.status === 'active' ? Number(row.creditProfile.creditLimitCents) : 0,
        paymentTermsDays: row.paymentTermsDays,
        creditRequestPending: (row.creditProfile?.approvalRequestId ?? null) !== null,
        salesRepUserId: row.salesRepUserId,
        version: row.version,
      })),
    };
  }

  async quotes(filter: QuoteFilter, today: IsoDate): Promise<Page<QuoteRow>> {
    const q = filter.q?.trim() ?? '';
    const day = dbDate(today);
    const statusWhere: Prisma.QuoteWhereInput =
      filter.status === null
        ? {}
        : filter.status === 'expired'
          ? { OR: [{ status: 'expired' }, { status: 'sent', validUntil: { lt: day } }] }
          : filter.status === 'sent'
            ? { status: 'sent', validUntil: { gte: day } }
            : { status: filter.status };
    const where: Prisma.QuoteWhereInput = {
      AND: [
        statusWhere,
        filter.customerId === null ? {} : { customerId: filter.customerId },
        q === ''
          ? {}
          : {
              OR: [
                { number: { contains: q.toUpperCase() } },
                { customer: { name: { contains: q, mode: 'insensitive' } } },
                { customer: { documentNumber: { startsWith: q } } },
              ],
            },
      ],
    };
    const [total, rows] = await Promise.all([
      this.prisma.quote.count({ where }),
      this.prisma.quote.findMany({
        where,
        include: { customer: { select: { name: true, documentNumber: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
      }),
    ]);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        number: row.number,
        customerId: row.customerId,
        customerName: row.customer.name,
        customerDocument: row.customer.documentNumber,
        status: row.status === 'sent' && row.validUntil < day ? 'expired' : row.status,
        validUntil: isoDate(row.validUntil),
        totalCents: Number(row.totalCents),
        salesRepUserId: row.salesRepUserId,
        convertedSalesOrderId: row.convertedSalesOrderId,
        createdAt: row.createdAt,
        version: row.version,
      })),
    };
  }

  async openCounts(customerId: string): Promise<{ quotes: number; orders: number }> {
    const [quotes, orders] = await Promise.all([
      this.prisma.quote.count({
        where: { customerId, status: { in: ['draft', 'pending_approval', 'sent'] } },
      }),
      this.prisma.salesOrder.count({
        where: { customerId, channel: 'b2b', status: { notIn: ['cancelled', 'rejected', 'closed'] } },
      }),
    ]);
    return { quotes, orders };
  }

  async customerNames(ids: readonly string[]): Promise<Map<string, { name: string; document: string }>> {
    const rows = await this.prisma.customer.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true, documentNumber: true },
    });
    return new Map(rows.map((row) => [row.id, { name: row.name, document: row.documentNumber }]));
  }
}
