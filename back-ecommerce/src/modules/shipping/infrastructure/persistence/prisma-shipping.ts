import { Injectable } from '@nestjs/common';
import { ConcurrencyConflictError } from '@commerce/kernel';

import { Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { ShippingMethod, type ShippingMethodProps } from '../../domain/shipping-method';
import { type ShippingRate, ShippingZone, type ShippingZoneProps } from '../../domain/shipping-zone';
import {
  type SaveOutcome,
  type ShippingMethodRepository,
  type ShippingQueries,
  type ShippingZoneRepository,
  type ShippingZoneSummary,
} from '../../application/ports';

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const toNumber = (value: bigint | null) => (value === null ? null : Number(value));
const toBigInt = (value: number | null) => (value === null ? null : BigInt(value));

type MethodRow = Prisma.ShippingMethodGetPayload<object>;

function methodProps(row: MethodRow): ShippingMethodProps {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind,
    description: row.description,
    cutoffTime: row.cutoffTime,
    preparationDays: row.preparationDays,
    carrierCode: row.carrierCode,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    requiresAddress: row.requiresAddress,
    version: row.version,
  };
}

const WITH_RULES = { ubigeos: true, rates: { orderBy: { id: 'asc' } } } satisfies Prisma.ShippingZoneInclude;
type ZoneRow = Prisma.ShippingZoneGetPayload<{ include: typeof WITH_RULES }>;

function zoneProps(row: ZoneRow): ShippingZoneProps {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    priority: row.priority,
    isActive: row.isActive,
    ubigeoPrefixes: row.ubigeos.map((u) => u.ubigeoPrefix).sort(),
    rates: row.rates.map((rate): ShippingRate => ({
      methodId: rate.methodId,
      type: rate.type,
      minWeightGrams: rate.minWeightGrams,
      maxWeightGrams: rate.maxWeightGrams,
      minOrderCents: toNumber(rate.minOrderCents),
      maxOrderCents: toNumber(rate.maxOrderCents),
      priceCents: Number(rate.priceCents),
      extraPerKgCents: toNumber(rate.extraPerKgCents),
      transitDaysMin: rate.transitDaysMin,
      transitDaysMax: rate.transitDaysMax,
      validFrom: rate.validFrom,
      validTo: rate.validTo,
      isActive: rate.isActive,
    })),
    version: row.version,
  };
}

/** Métodos de envío (`shipping_methods`). */
@Injectable()
export class PrismaShippingMethodRepository implements ShippingMethodRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<ShippingMethod | null> {
    const row = await this.prisma.shippingMethod.findUnique({ where: { id } });
    return row === null ? null : ShippingMethod.restore(methodProps(row));
  }

  async save(method: ShippingMethod, expectedVersion: number | null): Promise<SaveOutcome> {
    const { id, version: _version, ...data } = method.snapshot;
    try {
      if (expectedVersion === null) {
        await this.prisma.shippingMethod.create({ data: { id, ...data, version: 0 } });
      } else {
        const { count } = await this.prisma.shippingMethod.updateMany({
          where: { id, version: expectedVersion },
          data: { ...data, version: { increment: 1 } },
        });
        if (count === 0) throw new ConcurrencyConflictError('ShippingMethod', id);
      }
      return 'saved';
    } catch (error) {
      if (isUniqueViolation(error)) return 'code_taken';
      throw error;
    }
  }
}

/** Zonas con sus prefijos de Ubigeo y tarifas (que se reemplazan al editar). */
@Injectable()
export class PrismaShippingZoneRepository implements ShippingZoneRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<ShippingZone | null> {
    const row = await this.prisma.shippingZone.findUnique({ where: { id }, include: WITH_RULES });
    return row === null ? null : ShippingZone.restore(zoneProps(row));
  }

  async save(zone: ShippingZone, expectedVersion: number | null): Promise<SaveOutcome> {
    const s = zone.snapshot;
    const scalars = {
      code: s.code,
      name: s.name,
      description: s.description,
      priority: s.priority,
      isActive: s.isActive,
    };
    try {
      await this.prisma.$transaction(async (tx) => {
        if (expectedVersion === null) {
          await tx.shippingZone.create({ data: { id: s.id, ...scalars, version: 0 } });
        } else {
          const { count } = await tx.shippingZone.updateMany({
            where: { id: s.id, version: expectedVersion },
            data: { ...scalars, version: { increment: 1 } },
          });
          if (count === 0) throw new ConcurrencyConflictError('ShippingZone', s.id);
          await tx.shippingZoneUbigeo.deleteMany({ where: { zoneId: s.id } });
          await tx.shippingRate.deleteMany({ where: { zoneId: s.id } });
        }
        await tx.shippingZoneUbigeo.createMany({
          data: s.ubigeoPrefixes.map((ubigeoPrefix) => ({ zoneId: s.id, ubigeoPrefix })),
        });
        if (s.rates.length > 0) {
          await tx.shippingRate.createMany({
            data: s.rates.map((rate) => ({
              zoneId: s.id,
              methodId: rate.methodId,
              type: rate.type,
              minWeightGrams: rate.minWeightGrams,
              maxWeightGrams: rate.maxWeightGrams,
              minOrderCents: toBigInt(rate.minOrderCents),
              maxOrderCents: toBigInt(rate.maxOrderCents),
              priceCents: BigInt(rate.priceCents),
              extraPerKgCents: toBigInt(rate.extraPerKgCents),
              transitDaysMin: rate.transitDaysMin,
              transitDaysMax: rate.transitDaysMax,
              validFrom: rate.validFrom,
              validTo: rate.validTo,
              isActive: rate.isActive,
            })),
          });
        }
      });
      return 'saved';
    } catch (error) {
      if (isUniqueViolation(error)) return 'code_taken';
      throw error;
    }
  }
}

@Injectable()
export class PrismaShippingQueries implements ShippingQueries {
  constructor(private readonly prisma: PrismaService) {}

  async methods(): Promise<ShippingMethodProps[]> {
    const rows = await this.prisma.shippingMethod.findMany({
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
    return rows.map(methodProps);
  }

  async zones(): Promise<ShippingZoneSummary[]> {
    const rows = await this.prisma.shippingZone.findMany({
      orderBy: [{ priority: 'desc' }, { code: 'asc' }],
      include: { _count: { select: { ubigeos: true, rates: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      priority: row.priority,
      isActive: row.isActive,
      prefixCount: row._count.ubigeos,
      rateCount: row._count.rates,
      version: row.version,
    }));
  }

  async activeZonesCovering(ubigeoCode: string): Promise<ShippingZoneProps[]> {
    if (!/^\d{6}$/.test(ubigeoCode)) return [];
    const prefixes = [ubigeoCode.slice(0, 2), ubigeoCode.slice(0, 4), ubigeoCode];
    const rows = await this.prisma.shippingZone.findMany({
      where: { isActive: true, ubigeos: { some: { ubigeoPrefix: { in: prefixes } } } },
      include: WITH_RULES,
    });
    return rows.map(zoneProps);
  }

  async missingMethodIds(ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const found = await this.prisma.shippingMethod.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true },
    });
    const existing = new Set(found.map((row) => row.id));
    return ids.filter((id) => !existing.has(id));
  }
}
