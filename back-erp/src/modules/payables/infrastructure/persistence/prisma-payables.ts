import { Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { type DomainError, type Result } from '@commerce/kernel';
import { addBusinessDays, type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import {
  type CreateOutcome,
  type OrderForMatch,
  type OrderLineSnapshot,
  type PayablesDirectory,
  type SupplierInvoiceRepository,
  type SupplierRef,
} from '../../application/ports';
import { type LineMatch, type MatchResult, type MatchTolerance, toleranceFrom } from '../../domain/matching';
import {
  type ApprovalState,
  type DetractionRule,
  type DetractionStatus,
  type InvoiceMatchStatus,
  type InvoiceStatus,
  type PayableStatus,
  SupplierInvoice,
  type SupplierInvoiceProps,
} from '../../domain/supplier-invoice';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEN_THOUSAND = 10_000;

export const isoDate = (value: Date): IsoDate => value.toISOString().slice(0, 10);
export const isoDateOrNull = (value: Date | null): IsoDate | null => (value === null ? null : isoDate(value));
export const dateOf = (value: IsoDate): Date => new Date(`${value}T00:00:00Z`);
const dateOrNull = (value: IsoDate | null): Date | null => (value === null ? null : dateOf(value));
/** Decimal de la BD → número con 4 decimales exactos. */
export const quantityOf = (value: Prisma.Decimal): number => Number(value.toFixed(4));
/** Diezmilésimas → Decimal(18,4). */
const quantityDecimal = (tenThousandths: number) => new Prisma.Decimal(tenThousandths).div(TEN_THOUSAND);
const numberOrNull = (value: bigint | null): number | null => (value === null ? null : Number(value));
const bigintOrNull = (value: number | null): bigint | null => (value === null ? null : BigInt(value));

/** Corta la transacción del registro con un resultado distinto de `created`. */
class Abort extends Error {
  constructor(readonly outcome: CreateOutcome) {
    super(outcome);
  }
}

// ─── Repositorio ─────────────────────────────────────────────────────────────

const INVOICE_INCLUDE = {
  lines: { include: { match: true }, orderBy: { lineNumber: 'asc' } },
  payable: { include: { installments: { orderBy: { installmentNumber: 'asc' } } } },
  detraction: { include: { detractionType: { select: { sunatCode: true, ratePercent: true } } } },
} as const satisfies Prisma.SupplierInvoiceInclude;

type InvoiceRecord = Prisma.SupplierInvoiceGetPayload<{ include: typeof INVOICE_INCLUDE }>;
type LineRecord = InvoiceRecord['lines'][number];

function matchFrom(line: LineRecord): LineMatch | null {
  const match = line.match;
  if (match === null) return null;
  return {
    result: match.result as MatchResult,
    purchaseOrderLineId: line.purchaseOrderLineId,
    variantId: line.variantId,
    priceDifferenceCents: numberOrNull(match.priceDifferenceCents),
    quantityDifference:
      match.quantityDifference === null
        ? null
        : Math.round(quantityOf(match.quantityDifference) * TEN_THOUSAND),
  };
}

/** Lo que no se guarda (unidad, códigos del proveedor) solo sirve al hacer el match. */
function invoiceFrom(row: InvoiceRecord): SupplierInvoice {
  const payable = row.payable;
  if (payable === null) throw new Error(`La factura ${row.id} no tiene cuenta por pagar`);
  const detraction = row.detraction;
  const props: SupplierInvoiceProps = {
    id: row.id,
    supplierId: row.supplierId,
    purchaseOrderId: row.purchaseOrderId,
    sunatDocCode: row.sunatDocCode === '91' ? '91' : '01',
    series: row.series,
    number: row.number,
    issueDate: isoDate(row.issueDate),
    dueDate: isoDateOrNull(row.dueDate),
    receivedAt: row.receivedAt,
    taxPeriod: row.taxPeriod ?? '',
    currency: row.currency as 'PEN' | 'USD',
    exchangeRate: row.exchangeRate?.toFixed(6) ?? null,
    taxableBaseCents: Number(row.taxableBaseCents),
    igvCents: Number(row.igvCents),
    nonTaxableCents: Number(row.nonTaxableCents),
    iscCents: Number(row.iscCents),
    icbperCents: Number(row.icbperCents),
    otherTaxesCents: Number(row.otherTaxesCents),
    totalCents: Number(row.totalCents),
    paymentForm: row.paymentForm,
    netPendingCents: numberOrNull(row.netPendingCents),
    isNegotiable: row.isNegotiable,
    conformityStatus: row.conformityStatus as 'pending' | 'disconformity' | null,
    conformityDeadline: isoDateOrNull(row.conformityDeadline),
    disconformityAt: row.disconformityAt,
    disconformityReason: row.disconformityReason,
    matchStatus: row.matchStatus as InvoiceMatchStatus,
    approval: row.approvalStatus as ApprovalState | null,
    approvalRequestId: row.approvalRequestId,
    status: row.status as InvoiceStatus,
    statusReason: row.statusReason,
    notes: row.notes,
    expenseCategoryId: row.expenseCategoryId,
    createdBy: row.createdByUserId ?? '',
    createdAt: row.createdAt,
    cancelledAt: row.cancelledAt,
    lines: row.lines.map((line) => ({
      id: line.id,
      lineNumber: line.lineNumber,
      description: line.description,
      quantityTenThousandths: Math.round(quantityOf(line.quantity) * TEN_THOUSAND),
      unitCode: 'NIU',
      unitValueMicros: BigInt(line.unitPrice.toFixed(6).replace('.', '')),
      lineExtensionCents: Number(line.taxableBaseCents),
      igvCents: Number(line.igvCents),
      affectationCode: line.igvAffectationCode,
      sellersItemCode: null,
      gtin: null,
      match: matchFrom(line),
    })),
    payable: {
      id: payable.id,
      totalCents: Number(payable.totalCents),
      netToPayCents: Number(payable.netToPayCents),
      paidCents: Number(payable.paidCents),
      status: payable.status as PayableStatus,
      holdReason: payable.holdReason,
      installments: payable.installments.map((installment) => ({
        id: installment.id,
        number: installment.installmentNumber,
        dueDate: isoDate(installment.dueDate),
        amountCents: Number(installment.amountCents),
        paidCents: Number(installment.paidCents),
        status: installment.status as PayableStatus,
      })),
    },
    detraction:
      detraction === null
        ? null
        : {
            id: detraction.id,
            typeId: detraction.detractionTypeId,
            code: detraction.detractionType.sunatCode,
            ratePercent: detraction.detractionType.ratePercent.toFixed(4),
            baseAmountCents: Number(detraction.baseAmountCents),
            amountCents: Number(detraction.amountCents),
            dueDate: isoDate(detraction.dueDate),
            status: detraction.status as DetractionStatus,
            depositedAt: isoDateOrNull(detraction.depositedAt),
            certificateNumber: detraction.certificateNumber,
            depositAccount: detraction.depositAccount,
          },
    version: row.version,
  };
  return SupplierInvoice.restore(props);
}

/** Columnas que cambian después del registro (el trigger impide tocar las demás). */
function mutableColumns(props: SupplierInvoiceProps) {
  return {
    status: props.status,
    matchStatus: props.matchStatus,
    approvalStatus: props.approval,
    approvalRequestId: props.approvalRequestId,
    statusReason: props.statusReason,
    conformityStatus: props.conformityStatus,
    disconformityAt: props.disconformityAt,
    disconformityReason: props.disconformityReason,
    cancelledAt: props.cancelledAt,
    version: props.version,
  };
}

type Tx = Prisma.TransactionClient;

@Injectable()
export class PrismaSupplierInvoiceRepository implements SupplierInvoiceRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<SupplierInvoice | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.supplierInvoice.findUnique({ where: { id }, include: INVOICE_INCLUDE });
    return row === null ? null : invoiceFrom(row);
  }

  async findByDetraction(detractionId: string): Promise<SupplierInvoice | null> {
    if (!UUID.test(detractionId)) return null;
    const row = await this.prisma.supplierInvoice.findFirst({
      where: { detraction: { id: detractionId } },
      include: INVOICE_INCLUDE,
    });
    return row === null ? null : invoiceFrom(row);
  }

  async exists(supplierId: string, sunatDocCode: string, series: string, number: string): Promise<boolean> {
    const found = await this.prisma.supplierInvoice.findUnique({
      where: { supplierId_sunatDocCode_series_number: { supplierId, sunatDocCode, series, number } },
      select: { id: true },
    });
    return found !== null;
  }

  async create(
    invoice: SupplierInvoice,
    fileId: string | null,
    order: readonly OrderLineSnapshot[],
  ): Promise<CreateOutcome> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.claimOrderLines(tx, order);
        await this.insert(tx, invoice.toProps(), fileId);
      });
      return 'created';
    } catch (error) {
      if (error instanceof Abort) return error.outcome;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'duplicate';
      throw error;
    }
  }

  /** Bloquea las líneas de la OC, comprueba que nada cambió desde el match y suma lo facturado. */
  private async claimOrderLines(tx: Tx, order: readonly OrderLineSnapshot[]): Promise<void> {
    if (order.length === 0) return;
    const ids = order.map((line) => line.orderLineId);
    const rows = await tx.$queryRaw<{ id: string; quantity_invoiced: Prisma.Decimal }[]>`
      SELECT id, quantity_invoiced FROM purchase_order_lines
      WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
    const current = new Map(rows.map((row) => [row.id, quantityOf(row.quantity_invoiced)]));
    for (const line of order) {
      if (current.get(line.orderLineId) !== line.quantityInvoiced) throw new Abort('order_changed');
      await tx.purchaseOrderLine.update({
        where: { id: line.orderLineId },
        data: { quantityInvoiced: { increment: quantityDecimal(line.addTenThousandths) } },
      });
    }
  }

  private async insert(tx: Tx, props: SupplierInvoiceProps, fileId: string | null): Promise<void> {
    await tx.supplierInvoice.create({
      data: {
        id: props.id,
        supplierId: props.supplierId,
        docType: props.sunatDocCode === '91' ? 'non_domiciled' : 'factura',
        sunatDocCode: props.sunatDocCode,
        series: props.series,
        number: props.number,
        issueDate: dateOf(props.issueDate),
        receivedAt: props.receivedAt,
        dueDate: dateOrNull(props.dueDate),
        currency: props.currency,
        exchangeRate: props.exchangeRate === null ? null : new Prisma.Decimal(props.exchangeRate),
        taxableBaseCents: BigInt(props.taxableBaseCents),
        igvCents: BigInt(props.igvCents),
        nonTaxableCents: BigInt(props.nonTaxableCents),
        iscCents: BigInt(props.iscCents),
        icbperCents: BigInt(props.icbperCents),
        otherTaxesCents: BigInt(props.otherTaxesCents),
        totalCents: BigInt(props.totalCents),
        paymentForm: props.paymentForm,
        netPendingCents: bigintOrNull(props.netPendingCents),
        taxPeriod: props.taxPeriod,
        isNegotiable: props.isNegotiable,
        conformityDeadline: dateOrNull(props.conformityDeadline),
        purchaseOrderId: props.purchaseOrderId,
        expenseCategoryId: props.expenseCategoryId,
        notes: props.notes,
        createdByUserId: props.createdBy,
        createdAt: props.createdAt,
        ...mutableColumns(props),
        lines: {
          create: props.lines.map((line) => ({
            id: line.id,
            lineNumber: line.lineNumber,
            description: line.description,
            variantId: line.match?.variantId ?? null,
            purchaseOrderLineId: line.match?.purchaseOrderLineId ?? null,
            quantity: quantityDecimal(line.quantityTenThousandths),
            unitPrice: new Prisma.Decimal(line.unitValueMicros.toString()).div(1_000_000),
            taxableBaseCents: BigInt(line.lineExtensionCents),
            igvCents: BigInt(line.igvCents),
            totalCents: BigInt(line.lineExtensionCents + line.igvCents),
            igvAffectationCode: line.affectationCode,
            match:
              line.match === null
                ? undefined
                : {
                    create: {
                      result: line.match.result,
                      priceDifferenceCents: bigintOrNull(line.match.priceDifferenceCents),
                      quantityDifference:
                        line.match.quantityDifference === null
                          ? null
                          : quantityDecimal(line.match.quantityDifference),
                      createdAt: props.createdAt,
                    },
                  },
          })),
        },
        files: fileId === null ? undefined : { create: [{ fileId, kind: 'xml' }] },
      },
    });
    const payable = props.payable;
    await tx.payable.create({
      data: {
        id: payable.id,
        supplierId: props.supplierId,
        supplierInvoiceId: props.id,
        currency: props.currency,
        totalCents: BigInt(payable.totalCents),
        netToPayCents: BigInt(payable.netToPayCents),
        paidCents: BigInt(payable.paidCents),
        status: payable.status,
        holdReason: payable.holdReason,
        version: props.version,
        installments: {
          create: payable.installments.map((installment) => ({
            id: installment.id,
            installmentNumber: installment.number,
            dueDate: dateOf(installment.dueDate),
            amountCents: BigInt(installment.amountCents),
            paidCents: BigInt(installment.paidCents),
            status: installment.status,
          })),
        },
      },
    });
    const detraction = props.detraction;
    if (detraction === null) return;
    await tx.detraction.create({
      data: {
        id: detraction.id,
        supplierInvoiceId: props.id,
        detractionTypeId: detraction.typeId,
        baseAmountCents: BigInt(detraction.baseAmountCents),
        amountCents: BigInt(detraction.amountCents),
        dueDate: dateOf(detraction.dueDate),
        status: detraction.status,
        depositAccount: detraction.depositAccount,
      },
    });
  }

  async save(invoice: SupplierInvoice, expectedVersion: number): Promise<boolean> {
    const props = invoice.toProps();
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.supplierInvoice.findUnique({
        where: { id: props.id },
        select: { status: true },
      });
      const updated = await tx.supplierInvoice.updateMany({
        where: { id: props.id, version: expectedVersion },
        data: mutableColumns(props),
      });
      if (updated.count === 0) return false;
      const payable = props.payable;
      await tx.payable.update({
        where: { id: payable.id },
        data: { status: payable.status, holdReason: payable.holdReason, version: props.version },
      });
      for (const installment of payable.installments) {
        await tx.payableInstallment.update({
          where: { id: installment.id },
          data: { status: installment.status },
        });
      }
      const detraction = props.detraction;
      if (detraction !== null) {
        await tx.detraction.update({
          where: { id: detraction.id },
          data: {
            status: detraction.status,
            depositedAt: dateOrNull(detraction.depositedAt),
            certificateNumber: detraction.certificateNumber,
            depositAccount: detraction.depositAccount,
          },
        });
      }
      if (props.status === 'cancelled' && before?.status !== 'cancelled')
        await this.releaseOrderLines(tx, props);
      return true;
    });
  }

  /** Al anular, lo facturado vuelve a la OC. */
  private async releaseOrderLines(tx: Tx, props: SupplierInvoiceProps): Promise<void> {
    for (const line of props.lines) {
      const orderLineId = line.match?.purchaseOrderLineId ?? null;
      if (orderLineId === null) continue;
      await tx.purchaseOrderLine.update({
        where: { id: orderLineId },
        data: { quantityInvoiced: { decrement: quantityDecimal(line.quantityTenThousandths) } },
      });
    }
  }
}

// ─── Datos de otros módulos ──────────────────────────────────────────────────

/** Días que se cargan de feriados al sumar días hábiles (holgura de sobra para 5–8 días). */
const HOLIDAY_WINDOW_DAYS = 90;
const DEFAULT_DEPOSIT_DAYS = 5;

@Injectable()
export class PrismaPayablesDirectory implements PayablesDirectory {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queryBus: QueryBus,
  ) {}

  async companyRuc(): Promise<string | null> {
    const company = await this.prisma.company.findUnique({ where: { id: 1 }, select: { ruc: true } });
    return company?.ruc ?? null;
  }

  supplierByRuc(ruc: string): Promise<SupplierRef | null> {
    return this.prisma.supplier.findFirst({
      where: { documentType: 'ruc', documentNumber: ruc },
      select: { id: true, legalName: true, status: true, country: true },
    });
  }

  async supplierById(id: string): Promise<SupplierRef | null> {
    if (!UUID.test(id)) return null;
    return this.prisma.supplier.findUnique({
      where: { id },
      select: { id: true, legalName: true, status: true, country: true },
    });
  }

  async orderForMatch(id: string): Promise<OrderForMatch | null> {
    if (!UUID.test(id)) return null;
    const order = await this.prisma.purchaseOrder.findUnique({
      where: { id },
      include: {
        lines: {
          include: { variant: { select: { sku: true, barcode: true } } },
          orderBy: { lineNumber: 'asc' },
        },
      },
    });
    if (order === null) return null;
    return {
      id: order.id,
      number: order.number,
      supplierId: order.supplierId,
      currency: order.currency as 'PEN' | 'USD',
      status: order.status,
      lines: order.lines.map((line) => ({
        id: line.id,
        variantId: line.variantId ?? '',
        sku: line.variant?.sku ?? '',
        barcode: line.variant?.barcode ?? null,
        quantity: quantityOf(line.quantity),
        quantityReceived: quantityOf(line.quantityReceived),
        quantityInvoiced: quantityOf(line.quantityInvoiced),
        unitPrice: line.unitPrice.toFixed(6),
        discountPercent: line.discountPercent?.toFixed(2) ?? null,
      })),
    };
  }

  async detractionRule(code: string, on: IsoDate): Promise<DetractionRule | null> {
    const date = dateOf(on);
    const row = await this.prisma.detractionType.findFirst({
      where: {
        sunatCode: code,
        validFrom: { lte: date },
        OR: [{ validTo: null }, { validTo: { gte: date } }],
      },
      orderBy: { validFrom: 'desc' },
    });
    return row === null
      ? null
      : {
          id: row.id,
          code: row.sunatCode,
          ratePercent: row.ratePercent.toFixed(4),
          minimumAmountCents: Number(row.minimumAmountCents),
        };
  }

  async matchTolerance(on: IsoDate): Promise<MatchTolerance> {
    const setting = await this.policy('invoice_match_tolerance', on);
    return toleranceFrom(setting?.jsonValue ?? null);
  }

  async detractionDepositBusinessDays(on: IsoDate): Promise<number> {
    const setting = await this.policy('detraction_deposit_business_days', on);
    const days = Number(setting?.jsonValue ?? setting?.decimalValue);
    return Number.isInteger(days) && days > 0 && days <= 20 ? days : DEFAULT_DEPOSIT_DAYS;
  }

  async addBusinessDays(start: IsoDate, days: number): Promise<IsoDate> {
    const from = dateOf(start);
    const to = new Date(from.getTime() + HOLIDAY_WINDOW_DAYS * 86_400_000);
    const holidays = await this.prisma.holiday.findMany({
      where: { date: { gt: from, lte: to } },
      select: { date: true },
    });
    return addBusinessDays(start, days, new Set(holidays.map((holiday) => isoDate(holiday.date))));
  }

  async exchangeRate(on: IsoDate): Promise<string | null> {
    const row = await this.prisma.exchangeRate.findFirst({
      where: { currency: 'USD', source: 'sunat', date: { lte: dateOf(on) } },
      orderBy: { date: 'desc' },
    });
    return row?.sell.toFixed(6) ?? null;
  }

  async expenseCategoryByCode(code: string): Promise<{ readonly id: string } | null> {
    return this.prisma.expenseCategory.findFirst({
      where: { code, isActive: true },
      select: { id: true },
    });
  }

  private async policy(key: string, on: IsoDate): Promise<Setting | null> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('business_policy', key, on),
    );
    return setting.ok ? setting.value : null;
  }
}
