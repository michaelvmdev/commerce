import { Inject, Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type IsoDate, rateToBasisPoints } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { ID_GENERATOR } from '../../../../shared/application/tokens';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { InventoryDocument } from '../../../inventory/domain/inventory-document';
import { PrismaStockLedger } from '../../../inventory/infrastructure/persistence/prisma-inventory';
import { centsToSoles, solesToCents } from '../../../inventory/infrastructure/persistence/stock-summaries';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import {
  type CashMovementRecord,
  type PendingReturn,
  type PendingSale,
  type PosPolicy,
  type PosReferenceData,
  type PosRegisterRepository,
  type PosReturns,
  type PosSales,
  type PosSessionRepository,
  type RecordReturnInput,
  type RecordSaleInput,
  type ReturnableSale,
} from '../../application/ports';
import { POS_MAX_ATTEMPTS } from '../../application/sale-commands';
import { PosRegister } from '../../domain/pos-register';
import { returnNumber } from '../../domain/pos-return';
import { type CatalogItem, type PaymentMedium, saleNumber, type TaxCategory } from '../../domain/pos-sale';
import {
  type CashFlows,
  type CashMovementKind,
  expectedCash,
  PosSession,
  type SessionStatus,
  sessionNumber,
} from '../../domain/pos-session';

type Tx = Prisma.TransactionClient;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (value: bigint | number | Prisma.Decimal | null): number => (value === null ? 0 : Number(value));

/** Corta la transacción devolviendo un error de dominio (deshace lo escrito). */
class Rollback extends Error {
  constructor(readonly error: DomainError) {
    super(error.message);
  }
}

const isUnique = (error: unknown, target?: string) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === 'P2002' &&
  (target === undefined || JSON.stringify(error.meta ?? {}).includes(target));

async function runTx<T>(
  prisma: PrismaService,
  work: (tx: Tx) => Promise<T>,
): Promise<Result<T, DomainError>> {
  try {
    return ok(await prisma.$transaction(work));
  } catch (error) {
    if (error instanceof Rollback) return err(error.error);
    throw error;
  }
}

/** Bloquea el turno y verifica que siga abierto y sea de quien opera. */
async function lockOpenSession(tx: Tx, sessionId: string, userId: string): Promise<void> {
  const [row] = await tx.$queryRaw<{ status: string; cashier_user_id: string }[]>`
    SELECT status, cashier_user_id FROM pos_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
  if (row === undefined || row.status !== 'open') {
    throw new Rollback(DomainError.conflict('pos.session_closed', 'El turno de caja está cerrado'));
  }
  if (row.cashier_user_id !== userId) {
    throw new Rollback(DomainError.businessRule('pos.not_session_cashier', 'El turno es de otro cajero'));
  }
}

async function defaultLocation(tx: Tx, warehouseId: string): Promise<string> {
  const location = await tx.location.findFirst({
    where: { warehouseId, isDefault: true, isActive: true },
    select: { id: true },
  });
  if (location === null) {
    throw new Rollback(
      DomainError.businessRule(
        'pos.no_default_location',
        'El almacén de la caja no tiene ubicación por defecto',
      ),
    );
  }
  return location.id;
}

async function nextInventoryNumber(tx: Tx): Promise<string> {
  const [sequence] = (await tx.$queryRaw<
    { value: bigint }[]
  >`SELECT nextval('inventory_document_number_seq') AS value`) as [{ value: bigint }];
  return `INV-${String(sequence.value).padStart(6, '0')}`;
}

async function nextValue(tx: Tx, sequence: string): Promise<bigint> {
  const [row] = (await tx.$queryRawUnsafe<{ value: bigint }[]>(`SELECT nextval('${sequence}') AS value`)) as [
    { value: bigint },
  ];
  return row.value;
}

// ─── Cajas ──────────────────────────────────────────────────────────────────

type RegisterRow = Prisma.PosRegisterGetPayload<object>;

const toRegister = (row: RegisterRow): PosRegister =>
  PosRegister.restore({
    id: row.id,
    code: row.code,
    name: row.name,
    warehouseId: row.warehouseId,
    priceListId: row.priceListId,
    isActive: row.isActive,
    cashOnHandCents: num(row.cashOnHandCents),
    version: row.version,
  });

@Injectable()
export class PrismaPosRegisters implements PosRegisterRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<PosRegister | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.posRegister.findUnique({ where: { id } });
    return row === null ? null : toRegister(row);
  }

  async create(register: PosRegister): Promise<Result<void, DomainError>> {
    const s = register.snapshot();
    try {
      await this.prisma.posRegister.create({
        data: {
          id: s.id,
          code: s.code,
          name: s.name,
          warehouseId: s.warehouseId,
          priceListId: s.priceListId,
          isActive: s.isActive,
          version: s.version,
        },
      });
      return ok(undefined);
    } catch (error) {
      if (isUnique(error)) {
        return err(DomainError.conflict('pos.register_code_taken', `Ya hay una caja ${s.code}`));
      }
      throw error;
    }
  }

  async save(register: PosRegister, expectedVersion: number): Promise<Result<void, DomainError>> {
    const s = register.snapshot();
    const updated = await this.prisma.posRegister.updateMany({
      where: { id: s.id, version: expectedVersion },
      data: {
        name: s.name,
        warehouseId: s.warehouseId,
        priceListId: s.priceListId,
        isActive: s.isActive,
        version: s.version,
      },
    });
    return updated.count === 1
      ? ok(undefined)
      : err(DomainError.conflict('pos.version_mismatch', 'Otro usuario modificó la caja'));
  }
}

/** Almacenes, listas de precios y el precio de cada variante para la caja. */
@Injectable()
export class PrismaPosReferenceData implements PosReferenceData {
  constructor(private readonly prisma: PrismaService) {}

  async warehouse(id: string): Promise<{ isActive: boolean; hasDefaultLocation: boolean } | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.warehouse.findUnique({
      where: { id },
      select: {
        isActive: true,
        locations: { where: { isDefault: true, isActive: true }, select: { id: true } },
      },
    });
    return row === null ? null : { isActive: row.isActive, hasDefaultLocation: row.locations.length > 0 };
  }

  async priceList(id: string): Promise<{ isActive: boolean; pricesIncludeTax: boolean } | null> {
    if (!UUID.test(id)) return null;
    return this.prisma.priceList.findUnique({
      where: { id },
      select: { isActive: true, pricesIncludeTax: true },
    });
  }

  async catalog(
    priceListId: string | null,
    variantIds: readonly string[],
    at: Date,
  ): Promise<Map<string, CatalogItem>> {
    const ids = variantIds.filter((id) => UUID.test(id));
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        sku: string;
        name: string;
        tax_category: string;
        sellable: boolean;
        price_cents: bigint | null;
      }[]
    >`
      SELECT v.id, v.sku, v.name, v.tax_category::text AS tax_category,
             (v.status = 'active' AND v.is_sellable AND v.is_stockable) AS sellable,
             ${priceSql(priceListId, at)} AS price_cents
        FROM variants v
       WHERE v.id = ANY(${ids}::uuid[])`;
    return new Map(
      rows.map((row) => [
        row.id,
        {
          variantId: row.id,
          sku: row.sku,
          description: row.name,
          unitPriceCents: row.price_cents === null ? null : Number(row.price_cents),
          taxCategory: row.tax_category as TaxCategory,
          sellable: row.sellable,
        },
      ]),
    );
  }
}

/** Precio con IGV de 1 unidad de `v`: el de la lista de la caja o, si no lo tiene, el de la `DEFAULT`. */
export function priceSql(priceListId: string | null, at: Date): Prisma.Sql {
  const fromDefault = Prisma.sql`
    (SELECT e.price_cents FROM price_list_entries e JOIN price_lists pl ON pl.id = e.price_list_id
      WHERE e.variant_id = v.id AND pl.is_default AND e.min_quantity <= 1
        AND (e.valid_from IS NULL OR e.valid_from <= ${at}) AND (e.valid_to IS NULL OR e.valid_to > ${at})
      ORDER BY e.min_quantity DESC, e.valid_from DESC NULLS LAST LIMIT 1)`;
  if (priceListId === null) return fromDefault;
  return Prisma.sql`COALESCE(
    (SELECT e.price_cents FROM price_list_entries e JOIN price_lists pl ON pl.id = e.price_list_id
      WHERE e.variant_id = v.id AND e.price_list_id = ${priceListId}::uuid
        AND pl.is_active AND pl.prices_include_tax AND e.min_quantity <= 1
        AND (e.valid_from IS NULL OR e.valid_from <= ${at}) AND (e.valid_to IS NULL OR e.valid_to > ${at})
      ORDER BY e.min_quantity DESC, e.valid_from DESC NULLS LAST LIMIT 1),
    ${fromDefault})`;
}

/** Parámetros y políticas de `settings` con sus valores por defecto. */
@Injectable()
export class SettingsPosPolicy implements PosPolicy {
  constructor(private readonly queryBus: QueryBus) {}

  private async value(
    kind: 'tax_parameter' | 'business_policy',
    key: string,
    on: IsoDate,
  ): Promise<number | null> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery(kind, key, on),
    );
    if (!setting.ok) return null;
    const value = Number(setting.value.decimalValue ?? setting.value.jsonValue);
    return Number.isFinite(value) ? value : null;
  }

  async igvRateBasisPoints(on: IsoDate): Promise<number | null> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('tax_parameter', 'igv_rate', on),
    );
    return setting.ok && setting.value.decimalValue !== null
      ? rateToBasisPoints(setting.value.decimalValue)
      : null;
  }

  async maxDiscountBasisPoints(on: IsoDate): Promise<number> {
    const percent = await this.value('business_policy', 'pos_max_discount_percent', on);
    return percent !== null && percent >= 0 && percent <= 100 ? Math.round(percent * 100) : 1_000;
  }

  async cashToleranceCents(on: IsoDate): Promise<number> {
    const cents = await this.value('business_policy', 'pos_cash_difference_tolerance_cents', on);
    return cents !== null && Number.isInteger(cents) && cents >= 0 ? cents : 0;
  }

  async identificationThresholdCents(on: IsoDate): Promise<number | null> {
    const soles = await this.value('tax_parameter', 'boleta_identification_threshold_pen', on);
    return soles !== null && soles > 0 ? Math.round(soles * 100) : null;
  }

  async returnWindowDays(on: IsoDate): Promise<number> {
    const days = await this.value('business_policy', 'return_window_days', on);
    return days !== null && Number.isInteger(days) && days > 0 ? days : 30;
  }
}

// ─── Turnos ─────────────────────────────────────────────────────────────────

type SessionRow = Prisma.PosSessionGetPayload<object>;

const toSession = (row: SessionRow): PosSession =>
  PosSession.restore({
    id: row.id,
    number: row.number,
    registerId: row.registerId,
    cashier: { userId: row.cashierUserId, name: row.cashierName },
    status: row.status as SessionStatus,
    previousCashCents: num(row.previousCashCents),
    openingFloatCents: num(row.openingFloatCents),
    openedAt: row.openedAt,
    closing:
      row.closedAt === null
        ? null
        : {
            closedAt: row.closedAt,
            closedBy: { userId: row.closedByUserId as string, name: row.closedByName ?? '' },
            expectedCashCents: num(row.expectedCashCents),
            countedCashCents: num(row.countedCashCents),
            differenceCents: num(row.differenceCents),
            depositCents: num(row.depositCents),
            notes: row.closingNotes,
          },
    version: row.version,
  });

/** Efectivo del turno: cobros (sin el vuelto), devoluciones, ingresos y retiros. */
export async function sessionFlows(db: Tx | PrismaService, sessionId: string): Promise<CashFlows> {
  const [row] = await db.$queryRaw<
    { sales: bigint | null; refunds: bigint | null; pay_in: bigint | null; pay_out: bigint | null }[]
  >`
    SELECT
      (SELECT sum(p.amount_cents) FROM pos_payments p JOIN pos_sales s ON s.id = p.sale_id
        WHERE s.session_id = ${sessionId}::uuid AND p.medium = 'cash') AS sales,
      (SELECT sum(f.amount_cents) FROM pos_refunds f JOIN pos_returns r ON r.id = f.return_id
        WHERE r.session_id = ${sessionId}::uuid AND f.medium = 'cash') AS refunds,
      (SELECT sum(amount_cents) FROM pos_cash_movements
        WHERE session_id = ${sessionId}::uuid AND kind = 'pay_in') AS pay_in,
      (SELECT sum(amount_cents) FROM pos_cash_movements
        WHERE session_id = ${sessionId}::uuid AND kind = 'pay_out') AS pay_out`;
  return {
    cashSalesCents: num(row?.sales ?? null),
    cashRefundsCents: num(row?.refunds ?? null),
    payInCents: num(row?.pay_in ?? null),
    payOutCents: num(row?.pay_out ?? null),
  };
}

@Injectable()
export class PrismaPosSessions implements PosSessionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<PosSession | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.posSession.findUnique({ where: { id } });
    return row === null ? null : toSession(row);
  }

  async open(
    build: (input: { number: string; previousCashCents: number }) => Result<PosSession, DomainError>,
    registerId: string,
    cashierUserId: string,
  ): Promise<Result<PosSession, DomainError>> {
    const alreadyOpen = () =>
      DomainError.conflict('pos.session_already_open', 'La caja o el cajero ya tienen un turno abierto');
    try {
      return await runTx(this.prisma, async (tx) => {
        const [register] = await tx.$queryRaw<{ cash_on_hand_cents: bigint }[]>`
          SELECT cash_on_hand_cents FROM pos_registers WHERE id = ${registerId}::uuid FOR UPDATE`;
        const open = await tx.posSession.count({
          where: { status: 'open', OR: [{ registerId }, { cashierUserId }] },
        });
        if (open > 0) throw new Rollback(alreadyOpen());
        const number = sessionNumber(await nextValue(tx, 'pos_session_number_seq'));
        const built = build({ number, previousCashCents: num(register?.cash_on_hand_cents ?? null) });
        if (!built.ok) throw new Rollback(built.error);
        const s = built.value.snapshot();
        await tx.posSession.create({
          data: {
            id: s.id,
            number: s.number,
            registerId: s.registerId,
            cashierUserId: s.cashier.userId,
            cashierName: s.cashier.name.slice(0, 200),
            status: s.status,
            previousCashCents: BigInt(s.previousCashCents),
            openingFloatCents: BigInt(s.openingFloatCents),
            openedAt: s.openedAt,
            version: s.version,
          },
        });
        return built.value;
      });
    } catch (error) {
      // Dos aperturas a la vez: los índices únicos parciales dejan pasar solo una.
      if (isUnique(error)) return err(alreadyOpen());
      throw error;
    }
  }

  flows(sessionId: string): Promise<CashFlows> {
    return sessionFlows(this.prisma, sessionId);
  }

  async addMovement(sessionId: string, movement: CashMovementRecord): Promise<Result<void, DomainError>> {
    return runTx(this.prisma, async (tx) => {
      await lockOpenSession(tx, sessionId, movement.createdBy.userId);
      if (movement.kind === 'pay_out') {
        const [row] = await tx.$queryRaw<{ previous_cash_cents: bigint }[]>`
          SELECT previous_cash_cents FROM pos_sessions WHERE id = ${sessionId}::uuid`;
        const available = expectedCash(
          num(row?.previous_cash_cents ?? null),
          await sessionFlows(tx, sessionId),
        );
        if (movement.amountCents > available) {
          throw new Rollback(
            DomainError.businessRule('pos.insufficient_cash', 'La caja no tiene ese efectivo', {
              availableCents: available,
            }),
          );
        }
      }
      await tx.posCashMovement.create({
        data: {
          id: movement.id,
          sessionId,
          kind: movement.kind,
          amountCents: BigInt(movement.amountCents),
          reason: movement.reason,
          createdByUserId: movement.createdBy.userId,
          createdAt: movement.at,
        },
      });
    });
  }

  async close(session: PosSession, expectedVersion: number): Promise<Result<void, DomainError>> {
    const s = session.snapshot();
    const closing = s.closing;
    if (closing === null) throw new Error('El turno no tiene cierre');
    return runTx(this.prisma, async (tx) => {
      const [row] = await tx.$queryRaw<{ status: string; version: number }[]>`
        SELECT status, version FROM pos_sessions WHERE id = ${s.id}::uuid FOR UPDATE`;
      if (row?.status !== 'open' || row.version !== expectedVersion) {
        throw new Rollback(DomainError.conflict('pos.version_mismatch', 'Otro usuario modificó el turno'));
      }
      // Con el turno bloqueado nadie más vende en él: lo esperado tiene que seguir igual.
      const expected = expectedCash(s.previousCashCents, await sessionFlows(tx, s.id));
      if (expected !== closing.expectedCashCents) {
        throw new Rollback(
          DomainError.conflict('pos.session_changed', 'Hubo movimientos mientras cerrabas: vuelve a contar'),
        );
      }
      await tx.posSession.update({
        where: { id: s.id },
        data: {
          status: 'closed',
          closedAt: closing.closedAt,
          closedByUserId: closing.closedBy.userId,
          closedByName: closing.closedBy.name.slice(0, 200),
          expectedCashCents: BigInt(closing.expectedCashCents),
          countedCashCents: BigInt(closing.countedCashCents),
          differenceCents: BigInt(closing.differenceCents),
          depositCents: BigInt(closing.depositCents),
          closingNotes: closing.notes,
          version: s.version,
        },
      });
      await tx.posRegister.update({
        where: { id: s.registerId },
        data: {
          cashOnHandCents: BigInt(closing.countedCashCents - closing.depositCents),
          version: { increment: 1 },
        },
      });
    });
  }
}

// ─── Ventas ─────────────────────────────────────────────────────────────────

@Injectable()
export class PrismaPosSales implements PosSales {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: PrismaStockLedger,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async findPending(id: string): Promise<PendingSale | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.posSale.findUnique({
      where: { id },
      include: { payments: { where: { medium: { not: 'cash' } }, orderBy: { lineNumber: 'asc' } } },
    });
    if (row === null) return null;
    return {
      id: row.id,
      number: row.number,
      salesOrderId: row.salesOrderId,
      sessionId: row.sessionId,
      status: row.status as PendingSale['status'],
      totalCents: num(row.totalCents),
      changeCents: num(row.changeCents),
      attempts: row.attempts,
      lastError: row.lastError,
      createdAt: row.createdAt,
      payments: row.payments.map((payment) => ({
        provider: payment.provider as string,
        operationNumber: payment.operationNumber as string,
        amountCents: num(payment.amountCents),
      })),
    };
  }

  async findReturnable(id: string): Promise<ReturnableSale | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.posSale.findUnique({
      where: { id },
      include: {
        session: { select: { registerId: true, register: { select: { warehouseId: true } } } },
        payments: { orderBy: { lineNumber: 'asc' }, include: { refunds: { select: { amountCents: true } } } },
        salesOrder: {
          select: {
            lines: {
              orderBy: { lineNumber: 'asc' },
              include: { posReturnLines: { select: { amountCents: true, taxCents: true } } },
            },
          },
        },
      },
    });
    if (row === null) return null;
    return {
      id: row.id,
      number: row.number,
      sessionId: row.sessionId,
      registerId: row.session.registerId,
      warehouseId: row.session.register.warehouseId,
      salesOrderId: row.salesOrderId,
      status: row.status as ReturnableSale['status'],
      createdAt: row.createdAt,
      lines: row.salesOrder.lines.map((line) => {
        const cost = solesToCents(line.unitCostAtSale);
        return {
          salesOrderLineId: line.id,
          variantId: line.variantId,
          sku: line.sku,
          quantity: num(line.quantity),
          quantityReturned: num(line.quantityReturned),
          totalCents: num(line.totalCents),
          taxCents: num(line.taxCents),
          returnedAmountCents: line.posReturnLines.reduce((sum, r) => sum + num(r.amountCents), 0),
          returnedTaxCents: line.posReturnLines.reduce((sum, r) => sum + num(r.taxCents), 0),
          unitCostCents: cost === null ? null : Math.round(cost),
        };
      }),
      payments: row.payments.map((payment) => ({
        id: payment.id,
        medium: payment.medium as PaymentMedium,
        provider: payment.provider,
        operationNumber: payment.operationNumber,
        amountCents: num(payment.amountCents),
        refundedCents: payment.refunds.reduce((sum, r) => sum + num(r.amountCents), 0),
      })),
    };
  }

  async record(input: RecordSaleInput): Promise<Result<{ number: string; created: boolean }, DomainError>> {
    try {
      const recorded = await runTx(this.prisma, (tx) => this.recordIn(tx, input));
      return recorded.ok ? ok({ number: recorded.value, created: true }) : recorded;
    } catch (error) {
      // La misma venta enviada dos veces a la vez: gana la primera.
      if (isUnique(error)) {
        const existing = await this.findPending(input.saleId);
        if (existing !== null) return ok({ number: existing.number, created: false });
        if (isUnique(error, 'operation')) {
          return err(
            DomainError.conflict(
              'pos.operation_number_taken',
              'Ese número de operación ya se registró en otra venta',
            ),
          );
        }
      }
      throw error;
    }
  }

  private async recordIn(tx: Tx, input: RecordSaleInput): Promise<string> {
    await lockOpenSession(tx, input.sessionId, input.staff.userId);
    const taken = await tx.posPayment.findFirst({
      where: {
        OR: input.payments
          .filter((payment) => payment.provider !== null)
          .map((payment) => ({ provider: payment.provider, operationNumber: payment.operationNumber })),
      },
      select: { provider: true, operationNumber: true },
    });
    if (taken !== null && input.payments.some((payment) => payment.provider !== null)) {
      throw new Rollback(
        DomainError.conflict(
          'pos.operation_number_taken',
          'Ese número de operación ya se registró en otra venta',
          {
            provider: taken.provider,
            operationNumber: taken.operationNumber,
          },
        ),
      );
    }
    const number = saleNumber(await nextValue(tx, 'pos_sales_order_number_seq'));
    const locationId = await defaultLocation(tx, input.warehouseId);

    // 1. Cliente (salvo «CLIENTES VARIOS»): por documento, sin borrar lo que no llega.
    const { buyer } = input;
    let customerId: string | null = null;
    if (!buyer.anonymous) {
      const customer = await tx.customer.upsert({
        where: {
          documentType_documentNumber: {
            documentType: buyer.documentType,
            documentNumber: buyer.documentNumber,
          },
        },
        create: {
          id: this.ids.next(),
          kind: 'b2c',
          documentType: buyer.documentType,
          documentNumber: buyer.documentNumber,
          name: buyer.name,
          fiscalAddress: buyer.fiscalAddress,
          email: buyer.email,
          phone: buyer.phone,
        },
        update: {
          fiscalAddress: buyer.fiscalAddress ?? undefined,
          email: buyer.email ?? undefined,
          phone: buyer.phone ?? undefined,
          version: { increment: 1 },
        },
        select: { id: true },
      });
      customerId = customer.id;
      await tx.customer.updateMany({
        where: { id: customer.id, status: 'anonymized' },
        data: { status: 'active', anonymizedAt: null },
      });
    }

    // 2. Salida por venta (SUNAT 01) del almacén de la caja, al costo promedio; respeta lo reservado.
    const quantities = new Map(input.lines.map((line) => [line.variantId, line.quantity]));
    const variants = [...quantities.keys()].sort();
    const document = InventoryDocument.create({
      id: this.ids.next(),
      number: await nextInventoryNumber(tx),
      type: 'sale_shipment',
      warehouseId: input.warehouseId,
      reason: null,
      reference: number,
      occurredAt: input.now,
      createdBy: input.staff,
      now: input.now,
      lineIds: variants.map(() => this.ids.next()),
      lines: variants.map((variantId) => ({
        variantId,
        locationId,
        quantity: quantities.get(variantId) as number,
      })),
    });
    if (!document.ok) throw new Rollback(document.error);
    const posted = await this.ledger.postIn(tx, document.value, null, input.staff, input.now);
    if (!posted.ok) throw new Rollback(posted.error);
    const cost = new Map(posted.value.map((movement) => [movement.variantId, movement.unitCostCents]));

    // 3. Pedido de venta `POS-` cobrado y entregado en el acto.
    const salesOrderId = this.ids.next();
    await tx.salesOrder.create({
      data: {
        id: salesOrderId,
        number,
        channel: 'pos',
        externalReference: number,
        customerId,
        status: 'shipped',
        currency: 'PEN',
        warehouseId: input.warehouseId,
        paymentTermsDays: 0,
        invoiceKind: input.invoiceKind,
        invoiceData: {
          documentType: buyer.documentType,
          documentNumber: buyer.documentNumber,
          name: buyer.name,
          email: buyer.email ?? '',
          phone: buyer.phone ?? '',
          fiscalAddress: buyer.fiscalAddress,
          ecommerceCustomerId: null,
        },
        itemsSubtotalCents: BigInt(input.totals.itemsSubtotalCents),
        discountCents: BigInt(input.totals.discountCents),
        shippingCents: 0n,
        taxCents: BigInt(input.totals.taxCents),
        totalCents: BigInt(input.totals.totalCents),
        placedAt: input.now,
        approvedAt: input.now,
        salesRepUserId: input.staff.userId,
        lines: {
          createMany: {
            data: input.lines.map((line, index) => ({
              id: this.ids.next(),
              lineNumber: index + 1,
              externalLineId: null,
              variantId: line.variantId,
              sku: line.sku,
              description: line.description,
              quantity: new Prisma.Decimal(line.quantity),
              quantityShipped: new Prisma.Decimal(line.quantity),
              unitPriceCents: BigInt(line.unitPriceCents),
              discountCents: BigInt(line.discountCents),
              totalCents: BigInt(line.totalCents),
              taxCategory: line.taxCategory,
              taxCents: BigInt(line.taxCents),
              unitCostAtSale: centsToSoles(cost.get(line.variantId) as number),
            })),
          },
        },
      },
    });

    // 4. La venta de caja con sus pagos.
    await tx.posSale.create({
      data: {
        id: input.saleId,
        number,
        sessionId: input.sessionId,
        salesOrderId,
        inventoryDocumentId: document.value.snapshot().id,
        totalCents: BigInt(input.totals.totalCents),
        changeCents: BigInt(input.changeCents),
        createdByUserId: input.staff.userId,
        createdAt: input.now,
        nextAttemptAt: input.now,
        payments: {
          createMany: {
            data: input.payments.map((payment) => ({
              id: this.ids.next(),
              lineNumber: payment.lineNumber,
              medium: payment.medium,
              provider: payment.provider,
              amountCents: BigInt(payment.amountCents),
              tenderedCents: payment.tenderedCents === null ? null : BigInt(payment.tenderedCents),
              operationNumber: payment.operationNumber,
              cardBrand: payment.cardBrand,
              cardLast4: payment.cardLast4,
            })),
          },
        },
      },
    });
    return number;
  }

  async markCompleted(id: string, at: Date): Promise<void> {
    await this.prisma.posSale.updateMany({
      where: { id, status: 'pending' },
      data: { status: 'completed', completedAt: at, lastError: null },
    });
  }

  async markFailed(id: string, error: string, nextAttemptAt: Date): Promise<void> {
    await this.prisma.posSale.updateMany({
      where: { id, status: 'pending' },
      data: { attempts: { increment: 1 }, lastError: error.slice(0, 300), nextAttemptAt },
    });
  }

  async due(at: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.posSale.findMany({
      where: { status: 'pending', nextAttemptAt: { lte: at }, attempts: { lt: POS_MAX_ATTEMPTS } },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
      take: limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }
}

// ─── Devoluciones ───────────────────────────────────────────────────────────

@Injectable()
export class PrismaPosReturns implements PosReturns {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: PrismaStockLedger,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async findPending(id: string): Promise<PendingReturn | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.posReturn.findUnique({
      where: { id },
      include: {
        sale: { select: { number: true, salesOrderId: true } },
        lines: true,
        refunds: {
          where: { medium: { not: 'cash' } },
          orderBy: { lineNumber: 'asc' },
          include: { payment: true },
        },
      },
    });
    if (row === null) return null;
    return {
      id: row.id,
      number: row.number,
      kind: row.kind as PendingReturn['kind'],
      reason: row.reason,
      saleNumber: row.sale.number,
      salesOrderId: row.sale.salesOrderId,
      status: row.status as PendingReturn['status'],
      attempts: row.attempts,
      createdAt: row.createdAt,
      lines: row.lines.map((line) => ({
        salesOrderLineId: line.salesOrderLineId,
        quantity: line.quantity,
        amountCents: num(line.amountCents),
        taxCents: num(line.taxCents),
      })),
      refunds: row.refunds.map((refund) => ({
        lineNumber: refund.lineNumber,
        provider: refund.payment?.provider as string,
        operationNumber: refund.payment?.operationNumber as string,
        amountCents: num(refund.amountCents),
      })),
    };
  }

  async record(input: RecordReturnInput): Promise<Result<{ number: string }, DomainError>> {
    try {
      return await runTx(this.prisma, (tx) => this.recordIn(tx, input));
    } catch (error) {
      if (isUnique(error, 'void')) {
        return err(DomainError.conflict('pos.sale_already_voided', 'La venta ya se anuló'));
      }
      throw error;
    }
  }

  private async recordIn(tx: Tx, input: RecordReturnInput): Promise<{ number: string }> {
    const { sale } = input;
    await lockOpenSession(tx, input.sessionId, input.staff.userId);
    // Las líneas de la venta, bloqueadas: otra devolución no puede haberse adelantado.
    const lineIds = sale.lines.map((line) => line.salesOrderLineId);
    const current = await tx.$queryRaw<{ id: string; quantity_returned: Prisma.Decimal }[]>`
      SELECT id, quantity_returned FROM sales_order_lines
       WHERE id = ANY(${lineIds}::uuid[]) ORDER BY id FOR UPDATE`;
    const returned = new Map(current.map((row) => [row.id, num(row.quantity_returned)]));
    if (sale.lines.some((line) => returned.get(line.salesOrderLineId) !== line.quantityReturned)) {
      throw new Rollback(
        DomainError.conflict(
          'pos.sale_changed',
          'Otra devolución de esta venta se registró a la vez: recarga',
        ),
      );
    }
    if (input.refunds.some((refund) => refund.medium === 'cash')) {
      const [session] = await tx.$queryRaw<{ previous_cash_cents: bigint }[]>`
        SELECT previous_cash_cents FROM pos_sessions WHERE id = ${input.sessionId}::uuid`;
      const available = expectedCash(
        num(session?.previous_cash_cents ?? null),
        await sessionFlows(tx, input.sessionId),
      );
      const cash = input.refunds
        .filter((r) => r.medium === 'cash')
        .reduce((sum, r) => sum + r.amountCents, 0);
      if (cash > available) {
        throw new Rollback(
          DomainError.businessRule('pos.insufficient_cash', 'La caja no tiene ese efectivo para devolver', {
            availableCents: available,
          }),
        );
      }
    }
    const number = returnNumber(await nextValue(tx, 'pos_return_number_seq'));
    const locationId = await defaultLocation(tx, sale.warehouseId);

    // 1. Entrada por devolución (SUNAT 05) al costo con que salió.
    const document = InventoryDocument.create({
      id: this.ids.next(),
      number: await nextInventoryNumber(tx),
      type: 'customer_return',
      warehouseId: sale.warehouseId,
      reason:
        `${input.kind === 'void' ? 'Anulación' : 'Devolución'} ${number} de ${sale.number}: ${input.reason}`.slice(
          0,
          250,
        ),
      reference: number,
      occurredAt: input.now,
      createdBy: input.staff,
      now: input.now,
      lineIds: input.lines.map(() => this.ids.next()),
      lines: input.lines.map((line) => ({
        variantId: line.variantId,
        locationId,
        quantity: line.quantity,
        toStatus: line.toStatus,
        unitCostCents: line.unitCostCents,
      })),
    });
    if (!document.ok) throw new Rollback(document.error);
    const posted = await this.ledger.postIn(tx, document.value, null, input.staff, input.now);
    if (!posted.ok) throw new Rollback(posted.error);
    for (const line of input.lines) {
      await tx.$executeRaw`
        UPDATE sales_order_lines SET quantity_returned = quantity_returned + ${line.quantity}
         WHERE id = ${line.salesOrderLineId}::uuid`;
    }

    // 2. La devolución con sus líneas y cómo se devolvió el dinero.
    await tx.posReturn.create({
      data: {
        id: input.returnId,
        number,
        saleId: sale.id,
        sessionId: input.sessionId,
        kind: input.kind,
        reason: input.reason,
        amountCents: BigInt(input.amountCents),
        inventoryDocumentId: document.value.snapshot().id,
        createdByUserId: input.staff.userId,
        createdAt: input.now,
        nextAttemptAt: input.now,
        lines: {
          createMany: {
            data: input.lines.map((line) => ({
              id: this.ids.next(),
              salesOrderLineId: line.salesOrderLineId,
              quantity: line.quantity,
              amountCents: BigInt(line.amountCents),
              taxCents: BigInt(line.taxCents),
              toStatus: line.toStatus,
            })),
          },
        },
        refunds: {
          createMany: {
            data: input.refunds.map((refund) => ({
              id: this.ids.next(),
              lineNumber: refund.lineNumber,
              medium: refund.medium,
              paymentId: refund.payment?.id ?? null,
              amountCents: BigInt(refund.amountCents),
            })),
          },
        },
      },
    });
    return { number };
  }

  async markCompleted(id: string, at: Date): Promise<void> {
    await this.prisma.posReturn.updateMany({
      where: { id, status: 'pending' },
      data: { status: 'completed', completedAt: at, lastError: null },
    });
  }

  async markFailed(id: string, error: string, nextAttemptAt: Date): Promise<void> {
    await this.prisma.posReturn.updateMany({
      where: { id, status: 'pending' },
      data: { attempts: { increment: 1 }, lastError: error.slice(0, 300), nextAttemptAt },
    });
  }

  async due(at: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.posReturn.findMany({
      where: { status: 'pending', nextAttemptAt: { lte: at }, attempts: { lt: POS_MAX_ATTEMPTS } },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
      take: limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }
}

export type { CashMovementKind };
