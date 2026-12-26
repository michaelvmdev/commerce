import { Injectable } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { DomainError, err, ok, type Result } from '@commerce/kernel';
import { type IsoDate } from '@commerce/peru';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { GetEffectiveSettingQuery } from '../../../settings/application/queries';
import { type Setting } from '../../../settings/domain/setting';
import {
  type ClosingPolicy,
  type DailyClosingRepository,
  type PspReceivableRepository,
  type ReceivablesPolicy,
  type SettlementMatching,
  type SettlementRepository,
} from '../../application/ports';
import {
  type ClosingException,
  type ClosingSummary,
  DailySalesClosing,
  type ClosingStatus,
} from '../../domain/daily-closing';
import {
  type CreditKind,
  debtorKindOf,
  type PspProvider,
  PspReceivable,
  type ReceivableCredit,
} from '../../domain/psp-receivable';
import {
  type MatchOutcome,
  PspSettlement,
  type SettlementItemKind,
  type SettlementStatus,
} from '../../domain/psp-settlement';

type Client = Prisma.TransactionClient | PrismaService;

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const versionMismatch = (what: string) =>
  DomainError.conflict('receivables.version_mismatch', `Otra persona cambió ${what}; recárgala`);

/** Corta una transacción para devolver un `DomainError` sin confirmarla. */
class Abort extends Error {
  constructor(readonly error: DomainError) {
    super(error.message);
  }
}

const RECEIVABLE_INCLUDE = {
  credits: { orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] },
  settlementItems: { where: { kind: 'charge', matched: true }, select: { id: true }, take: 1 },
} as const satisfies Prisma.ReceivableInclude;

type ReceivableRow = Prisma.ReceivableGetPayload<{ include: typeof RECEIVABLE_INCLUDE }>;

function toReceivable(row: ReceivableRow): PspReceivable {
  return PspReceivable.rehydrate({
    id: row.id,
    provider: row.pspProvider as PspProvider,
    chargeId: row.externalChargeId ?? '',
    salesOrderId: row.salesOrderId,
    currency: row.currency,
    totalCents: Number(row.totalCents),
    estimatedFeeCents: row.estimatedFeeCents === null ? null : Number(row.estimatedFeeCents),
    chargedAt: row.chargedAt ?? row.createdAt,
    creditedCents: Number(row.creditedCents),
    paidCents: Number(row.paidCents),
    chargeSettled: row.settlementItems.length > 0,
    credits: row.credits.map((credit): ReceivableCredit => ({
      id: credit.id,
      kind: credit.kind as CreditKind,
      externalId: credit.externalId,
      returnExternalId: credit.returnExternalId,
      amountCents: Number(credit.amountCents),
      occurredAt: credit.occurredAt,
    })),
    createdAt: row.createdAt,
    version: row.version,
  });
}

function creditData(receivableId: string, credit: ReceivableCredit) {
  return {
    id: credit.id,
    receivableId,
    kind: credit.kind,
    externalId: credit.externalId,
    returnExternalId: credit.returnExternalId,
    amountCents: BigInt(credit.amountCents),
    occurredAt: credit.occurredAt,
  };
}

/** Cuentas por cobrar a la pasarela en `receivables` (deudor `psp`) + `receivable_credits`. */
@Injectable()
export class PrismaPspReceivables implements PspReceivableRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByCharge(provider: PspProvider, chargeId: string): Promise<PspReceivable | null> {
    const row = await this.prisma.receivable.findUnique({
      where: { pspProvider_externalChargeId: { pspProvider: provider, externalChargeId: chargeId } },
      include: RECEIVABLE_INCLUDE,
    });
    return row === null ? null : toReceivable(row);
  }

  async findForEcommerceOrder(externalOrderId: string): Promise<PspReceivable | null> {
    const row = await this.prisma.receivable.findFirst({
      where: { debtorKind: 'psp', salesOrder: { channel: 'ecommerce', externalReference: externalOrderId } },
      include: RECEIVABLE_INCLUDE,
      orderBy: { createdAt: 'asc' },
    });
    return row === null ? null : toReceivable(row);
  }

  async salesOrderIdFor(externalOrderId: string): Promise<string | null> {
    const order = await this.prisma.salesOrder.findUnique({
      where: { channel_externalReference: { channel: 'ecommerce', externalReference: externalOrderId } },
      select: { id: true },
    });
    return order?.id ?? null;
  }

  async create(receivable: PspReceivable): Promise<boolean> {
    const s = receivable.snapshot();
    try {
      await this.prisma.receivable.create({
        data: {
          id: s.id,
          debtorKind: debtorKindOf(s.provider),
          pspProvider: s.provider,
          externalChargeId: s.chargeId,
          salesOrderId: s.salesOrderId,
          currency: s.currency,
          totalCents: BigInt(s.totalCents),
          creditedCents: BigInt(s.creditedCents),
          paidCents: BigInt(s.paidCents),
          balanceCents: BigInt(s.balanceCents),
          estimatedFeeCents: s.estimatedFeeCents === null ? null : BigInt(s.estimatedFeeCents),
          status: s.status,
          chargedAt: s.chargedAt,
          createdAt: s.createdAt,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
    receivable.persistedAs(0);
    return true;
  }

  async addCredit(
    receivable: PspReceivable,
    credit: ReceivableCredit,
    expectedVersion: number,
  ): Promise<Result<boolean, DomainError>> {
    const s = receivable.snapshot();
    try {
      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.receivable.updateMany({
          where: { id: s.id, version: expectedVersion },
          data: {
            creditedCents: BigInt(s.creditedCents),
            balanceCents: BigInt(s.balanceCents),
            status: s.status,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw new Abort(versionMismatch('la cuenta por cobrar'));
        await tx.receivableCredit.create({ data: creditData(s.id, credit) });
      });
    } catch (error) {
      if (error instanceof Abort) return err(error.error);
      if (isUniqueViolation(error)) return ok(false);
      throw error;
    }
    receivable.persistedAs(expectedVersion + 1);
    return ok(true);
  }
}

const SETTLEMENT_INCLUDE = {
  items: { orderBy: { id: 'asc' } },
} as const satisfies Prisma.PspSettlementInclude;

type SettlementRow = Prisma.PspSettlementGetPayload<{ include: typeof SETTLEMENT_INCLUDE }>;

export function toSettlement(row: SettlementRow, createdByName: string | null): PspSettlement {
  return PspSettlement.rehydrate({
    id: row.id,
    provider: row.provider as PspProvider,
    externalId: row.externalId,
    settlementDate: row.settlementDate.toISOString().slice(0, 10),
    currency: row.currency,
    grossCents: Number(row.grossCents),
    feesCents: Number(row.feesCents),
    feesTaxCents: Number(row.feesTaxCents),
    refundsCents: Number(row.refundsCents),
    chargebacksCents: Number(row.chargebacksCents),
    netCents: Number(row.netCents),
    status: row.status as SettlementStatus,
    depositedAt: row.depositedAt,
    depositReference: row.depositReference,
    createdBy:
      row.createdByUserId === null ? null : { userId: row.createdByUserId, name: createdByName ?? '' },
    items: row.items.map((item) => ({
      id: item.id,
      kind: item.kind as SettlementItemKind,
      chargeId: item.externalChargeId ?? '',
      amountCents: Number(item.amountCents),
      feeCents: Number(item.feeCents),
      feeTaxCents: Number(item.feeTaxCents),
      receivableId: item.receivableId,
      matched: item.matched,
      exception: item.exception,
    })),
    createdAt: row.createdAt,
    version: row.version,
  });
}

async function loadSettlement(client: Client, id: string): Promise<PspSettlement | null> {
  const row = await client.pspSettlement.findUnique({ where: { id }, include: SETTLEMENT_INCLUDE });
  if (row === null) return null;
  const user =
    row.createdByUserId === null
      ? null
      : await client.user.findUnique({ where: { id: row.createdByUserId }, select: { fullName: true } });
  return toSettlement(row, user?.fullName ?? null);
}

/** Liquidaciones (`psp_settlements` + `psp_settlement_items`) y su cruce con las cuentas. */
@Injectable()
export class PrismaSettlements implements SettlementRepository, SettlementMatching {
  constructor(private readonly prisma: PrismaService) {}

  findById(id: string): Promise<PspSettlement | null> {
    return loadSettlement(this.prisma, id);
  }

  async saveDeposit(settlement: PspSettlement, expectedVersion: number): Promise<boolean> {
    const s = settlement.snapshot();
    const updated = await this.prisma.pspSettlement.updateMany({
      where: { id: s.id, version: expectedVersion, status: 'matched' },
      data: {
        status: s.status,
        depositedAt: s.depositedAt,
        depositReference: s.depositReference,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) return false;
    settlement.persistedAs(expectedVersion + 1);
    return true;
  }

  async register(
    settlement: PspSettlement,
    nextId: () => string,
  ): Promise<Result<PspSettlement, DomainError>> {
    try {
      await this.prisma.$transaction(
        async (tx) => {
          const outcome = await this.lockAndMatch(tx, settlement, nextId);
          const s = settlement.snapshot();
          await tx.pspSettlement.create({
            data: {
              id: s.id,
              provider: s.provider,
              externalId: s.externalId,
              settlementDate: new Date(`${s.settlementDate}T00:00:00.000Z`),
              currency: s.currency,
              grossCents: BigInt(s.grossCents),
              feesCents: BigInt(s.feesCents),
              feesTaxCents: BigInt(s.feesTaxCents),
              refundsCents: BigInt(s.refundsCents),
              chargebacksCents: BigInt(s.chargebacksCents),
              netCents: BigInt(s.netCents),
              status: s.status,
              createdByUserId: s.createdBy?.userId ?? null,
              createdAt: s.createdAt,
            },
          });
          await tx.pspSettlementItem.createMany({
            data: s.items.map((item) => ({
              id: item.id,
              settlementId: s.id,
              kind: item.kind,
              externalChargeId: item.chargeId,
              receivableId: item.receivableId,
              amountCents: BigInt(item.amountCents),
              feeCents: BigInt(item.feeCents),
              feeTaxCents: BigInt(item.feeTaxCents),
              matched: item.matched,
              exception: item.exception,
            })),
          });
          await persistReceivables(tx, outcome);
        },
        { timeout: 30_000 },
      );
    } catch (error) {
      if (error instanceof Abort) return err(error.error);
      if (isUniqueViolation(error)) {
        return err(
          DomainError.conflict('receivables.settlement_exists', 'Esa liquidación ya está registrada'),
        );
      }
      throw error;
    }
    settlement.persistedAs(0);
    return ok(settlement);
  }

  async rematch(
    settlementId: string,
    expectedVersion: number,
    nextId: () => string,
  ): Promise<Result<PspSettlement, DomainError>> {
    try {
      const settlement = await this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM psp_settlements WHERE id = ${settlementId}::uuid FOR UPDATE`;
          const current = await loadSettlement(tx, settlementId);
          if (current === null) {
            throw new Abort(
              DomainError.notFound('receivables.settlement_not_found', 'No encontramos esa liquidación'),
            );
          }
          if (current.version !== expectedVersion) throw new Abort(versionMismatch('la liquidación'));
          const pendingIds = current
            .snapshot()
            .items.filter((item) => !item.matched)
            .map((item) => item.id);
          const outcome = await this.lockAndMatch(tx, current, nextId);
          const s = current.snapshot();
          const changed = s.items.filter((item) => pendingIds.includes(item.id));
          if (changed.length > 0) {
            await tx.$executeRaw`
              UPDATE psp_settlement_items AS i
              SET matched = v.matched, receivable_id = v.receivable_id, exception = v.exception
              FROM unnest(
                ${changed.map((item) => item.id)}::uuid[],
                ${changed.map((item) => item.matched)}::boolean[],
                ${changed.map((item) => item.receivableId)}::uuid[],
                ${changed.map((item) => item.exception)}::text[]
              ) AS v(id, matched, receivable_id, exception)
              WHERE i.id = v.id`;
          }
          await tx.pspSettlement.update({
            where: { id: s.id },
            data: { status: s.status, version: { increment: 1 } },
          });
          await persistReceivables(tx, outcome);
          current.persistedAs(expectedVersion + 1);
          return current;
        },
        { timeout: 30_000 },
      );
      return ok(settlement);
    } catch (error) {
      if (error instanceof Abort) return err(error.error);
      throw error;
    }
  }

  /** Bloquea las cuentas de los cargos pendientes (orden por id) y cruza en memoria. */
  private async lockAndMatch(
    tx: Prisma.TransactionClient,
    settlement: PspSettlement,
    nextId: () => string,
  ): Promise<MatchOutcome> {
    const s = settlement.snapshot();
    const chargeIds = settlement.pendingChargeIds();
    const byChargeId = new Map<string, PspReceivable>();
    if (chargeIds.length > 0) {
      await tx.$queryRaw`
        SELECT id FROM receivables
        WHERE psp_provider = ${s.provider} AND external_charge_id = ANY(${chargeIds}::text[])
        ORDER BY id FOR UPDATE`;
      const rows = await tx.receivable.findMany({
        where: { pspProvider: s.provider, externalChargeId: { in: chargeIds } },
        include: RECEIVABLE_INCLUDE,
      });
      for (const row of rows) byChargeId.set(row.externalChargeId ?? '', toReceivable(row));
    }
    const matched = settlement.match(byChargeId, nextId);
    if (!matched.ok) throw new Abort(matched.error);
    return matched.value;
  }
}

/** Guarda en lote lo que el cruce cambió en las cuentas (filas ya bloqueadas) y los contracargos. */
async function persistReceivables(tx: Prisma.TransactionClient, outcome: MatchOutcome): Promise<void> {
  if (outcome.touched.length > 0) {
    const rows = outcome.touched.map((receivable) => receivable.snapshot());
    await tx.$executeRaw`
      UPDATE receivables AS r
      SET paid_cents = v.paid, credited_cents = v.credited, balance_cents = v.balance,
          status = v.status::receivable_status, version = r.version + 1, updated_at = now()
      FROM unnest(
        ${rows.map((row) => row.id)}::uuid[],
        ${rows.map((row) => row.paidCents)}::bigint[],
        ${rows.map((row) => row.creditedCents)}::bigint[],
        ${rows.map((row) => row.balanceCents)}::bigint[],
        ${rows.map((row) => row.status)}::text[]
      ) AS v(id, paid, credited, balance, status)
      WHERE r.id = v.id`;
  }
  if (outcome.credits.length > 0) {
    await tx.receivableCredit.createMany({
      data: outcome.credits.map(({ receivableId, credit }) => creditData(receivableId, { ...credit })),
    });
  }
}

// ─── Cierre diario ──────────────────────────────────────────────────────────

/** `daily_sales_closings`; quién cerró va con su nombre dentro del resumen (la tabla solo guarda el id). */
@Injectable()
export class PrismaDailyClosings implements DailyClosingRepository {
  constructor(private readonly prisma: PrismaService) {}

  async find(date: IsoDate): Promise<DailySalesClosing | null> {
    const row = await this.prisma.dailySalesClosing.findUnique({
      where: { date: new Date(`${date}T00:00:00.000Z`) },
    });
    return row === null ? null : toClosing(row);
  }

  async save(closing: DailySalesClosing): Promise<boolean> {
    const s = closing.snapshot();
    const summary = JSON.stringify({ ...s.summary, closedByName: s.closedBy?.name ?? null });
    const exceptions = JSON.stringify(s.exceptions);
    const written = await this.prisma.$executeRaw`
      INSERT INTO daily_sales_closings (date, status, summary, exceptions, closed_by_user_id, closed_at, updated_at)
      VALUES (${s.date}::date, ${s.status}, ${summary}::jsonb, ${exceptions}::jsonb,
              ${s.closedBy?.userId ?? null}::uuid, ${s.closedAt}, ${s.updatedAt})
      ON CONFLICT (date) DO UPDATE SET
        status = EXCLUDED.status, summary = EXCLUDED.summary, exceptions = EXCLUDED.exceptions,
        closed_by_user_id = EXCLUDED.closed_by_user_id, closed_at = EXCLUDED.closed_at,
        updated_at = EXCLUDED.updated_at
      WHERE daily_sales_closings.status <> 'closed'`;
    return written === 1;
  }
}

export function toClosing(row: {
  date: Date;
  status: string;
  summary: Prisma.JsonValue;
  exceptions: Prisma.JsonValue;
  closedByUserId: string | null;
  closedAt: Date | null;
  updatedAt: Date;
}): DailySalesClosing {
  const { closedByName, ...summary } = row.summary as unknown as ClosingSummary & {
    closedByName?: string | null;
  };
  return DailySalesClosing.rehydrate({
    date: row.date.toISOString().slice(0, 10),
    status: row.status as ClosingStatus,
    summary,
    exceptions: row.exceptions as unknown as ClosingException[],
    closedBy: row.closedByUserId === null ? null : { userId: row.closedByUserId, name: closedByName ?? '' },
    closedAt: row.closedAt,
    updatedAt: row.updatedAt,
  });
}

/** Plazos de `business_policies` (por defecto 7 días para liquidar y 3 para depositar). */
@Injectable()
export class SettingsReceivablesPolicy implements ReceivablesPolicy {
  constructor(private readonly queryBus: QueryBus) {}

  async closingPolicy(on: IsoDate): Promise<ClosingPolicy> {
    const [settlementDays, depositDays] = await Promise.all([
      this.days('psp_settlement_days', on, 7),
      this.days('psp_deposit_days', on, 3),
    ]);
    return { settlementDays, depositDays };
  }

  private async days(key: string, on: IsoDate, fallback: number): Promise<number> {
    const setting: Result<Setting, DomainError> = await this.queryBus.execute(
      new GetEffectiveSettingQuery('business_policy', key, on),
    );
    const value = setting.ok ? Number(setting.value.jsonValue ?? setting.value.decimalValue) : Number.NaN;
    return Number.isInteger(value) && value >= 0 ? value : fallback;
  }
}
