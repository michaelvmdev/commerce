import { Injectable } from '@nestjs/common';
import { type Prisma } from '../../../../generated/prisma/client';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import {
  type ImportJobRepository,
  type ImportJobState,
  type ImportJobView,
  type ImportReadModel,
  type ImportRowResult,
  type ImportRowStatus,
  type ImportRowView,
  type InitialStockLookup,
  type NewImportJob,
  type Page,
  type ProductImportLookup,
} from '../../application/ports';
import { loadedKey, type WarehouseRef } from '../../domain/initial-stock-sheet';
import { type RowError, type SheetRecord, type SheetRow } from '../../domain/sheet';

const json = (value: unknown) => value as Prisma.InputJsonValue;

@Injectable()
export class PrismaImportJobRepository implements ImportJobRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(job: NewImportJob): Promise<void> {
    const errorRows = job.rows.filter((row) => row.status === 'error').length;
    await this.prisma.$transaction([
      this.prisma.importJob.create({
        data: {
          id: job.id,
          entity: job.entity,
          mode: 'dry_run',
          status: 'validated',
          fileId: job.fileId,
          totalRows: job.rows.length,
          okRows: job.rows.length - errorRows,
          errorRows,
          finishedAt: job.validatedAt,
          createdByUserId: job.createdByUserId,
          createdAt: job.validatedAt,
        },
      }),
      this.prisma.importJobRow.createMany({
        data: job.rows.map((row) => ({
          jobId: job.id,
          rowNumber: row.rowNumber,
          status: row.status,
          data: json(row.data),
          errors: row.errors.length === 0 ? undefined : json(row.errors),
        })),
      }),
    ]);
  }

  async find(id: string): Promise<ImportJobState | null> {
    return this.prisma.importJob.findUnique({
      where: { id },
      select: { id: true, entity: true, status: true, errorRows: true, startedAt: true },
    });
  }

  async claim(id: string, now: Date, staleBefore: Date): Promise<boolean> {
    // Una sola sentencia: de dos ejecuciones simultáneas, solo una cambia la fila.
    const { count } = await this.prisma.importJob.updateMany({
      where: {
        id,
        OR: [
          { status: 'validated', errorRows: 0 },
          { status: 'running', startedAt: { lt: staleBefore } },
        ],
      },
      data: { status: 'running', mode: 'execute', startedAt: now, finishedAt: null },
    });
    return count === 1;
  }

  async pendingRows(id: string): Promise<SheetRow[]> {
    const rows = await this.prisma.importJobRow.findMany({
      where: { jobId: id, status: 'ok', createdEntityId: null },
      orderBy: { rowNumber: 'asc' },
      select: { rowNumber: true, data: true },
    });
    return rows.map((row) => ({ rowNumber: row.rowNumber, record: row.data as SheetRecord }));
  }

  async saveRowResults(id: string, results: readonly ImportRowResult[]): Promise<void> {
    await this.prisma.$transaction(
      results.map((result) =>
        this.prisma.importJobRow.update({
          where: { jobId_rowNumber: { jobId: id, rowNumber: result.rowNumber } },
          data: {
            status: result.status,
            errors: result.errors.length === 0 ? json(null) : json(result.errors),
            createdEntityType: result.createdEntityType,
            createdEntityId: result.createdEntityId,
          },
        }),
      ),
    );
  }

  async complete(id: string, now: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const counts = await tx.importJobRow.groupBy({ by: ['status'], where: { jobId: id }, _count: true });
      const count = (status: string) => counts.find((c) => c.status === status)?._count ?? 0;
      await tx.importJob.update({
        where: { id },
        data: { status: 'completed', okRows: count('ok'), errorRows: count('error'), finishedAt: now },
      });
    });
  }
}

@Injectable()
export class PrismaProductImportLookup implements ProductImportLookup {
  constructor(private readonly prisma: PrismaService) {}

  async categoryIds(codes: readonly string[]): Promise<Map<string, string>> {
    if (codes.length === 0) return new Map();
    const rows = await this.prisma.productCategory.findMany({
      where: { code: { in: [...codes] }, isActive: true },
      select: { id: true, code: true },
    });
    return new Map(rows.map((row) => [row.code, row.id]));
  }

  async brandIds(names: readonly string[]): Promise<Map<string, string>> {
    if (names.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; name: string }[]>`
      SELECT id::text AS id, lower(name) AS name FROM brands
      WHERE is_active AND lower(name) = ANY(${[...names]}::text[])`;
    return new Map(rows.map((row) => [row.name, row.id]));
  }

  async existingSkus(skus: readonly string[]): Promise<string[]> {
    if (skus.length === 0) return [];
    const rows = await this.prisma.variant.findMany({
      where: { sku: { in: [...skus] } },
      select: { sku: true },
    });
    return rows.map((row) => row.sku);
  }
}

@Injectable()
export class PrismaInitialStockLookup implements InitialStockLookup {
  constructor(private readonly prisma: PrismaService) {}

  async warehouses(codes: readonly string[]): Promise<Map<string, WarehouseRef>> {
    if (codes.length === 0) return new Map();
    const rows = await this.prisma.warehouse.findMany({
      where: { code: { in: [...codes] } },
      include: { locations: { where: { isActive: true }, orderBy: { code: 'asc' } } },
    });
    const refs = new Map<string, WarehouseRef>();
    for (const row of rows) {
      // Igual que el inventario: la marcada por defecto o, si no hay, la primera activa.
      const fallback = row.locations.find((location) => location.isDefault) ?? row.locations[0];
      if (fallback === undefined) continue;
      refs.set(row.code, {
        id: row.id,
        isActive: row.isActive,
        defaultLocationId: fallback.id,
        locations: new Map(row.locations.map((location) => [location.code, location.id])),
      });
    }
    return refs;
  }

  async variantIds(skus: readonly string[]): Promise<Map<string, string>> {
    if (skus.length === 0) return new Map();
    const rows = await this.prisma.variant.findMany({
      where: { sku: { in: [...skus] }, status: { not: 'archived' } },
      select: { id: true, sku: true },
    });
    return new Map(rows.map((row) => [row.sku, row.id]));
  }

  async loaded(warehouseIds: readonly string[], variantIds: readonly string[]): Promise<Set<string>> {
    if (warehouseIds.length === 0 || variantIds.length === 0) return new Set();
    const rows = await this.prisma.stockMovement.findMany({
      where: { warehouseId: { in: [...warehouseIds] }, variantId: { in: [...variantIds] } },
      distinct: ['warehouseId', 'variantId'],
      select: { warehouseId: true, variantId: true },
    });
    return new Set(rows.map((row) => loadedKey(row.warehouseId, row.variantId)));
  }
}

const JOB_SELECT = {
  id: true,
  entity: true,
  mode: true,
  status: true,
  totalRows: true,
  okRows: true,
  errorRows: true,
  startedAt: true,
  finishedAt: true,
  createdByUserId: true,
  createdAt: true,
  file: { select: { id: true, originalName: true } },
} as const;

type JobRow = Prisma.ImportJobGetPayload<{ select: typeof JOB_SELECT }>;

function toView({ file, ...job }: JobRow): ImportJobView {
  return { ...job, file: file === null ? null : { id: file.id, name: file.originalName } };
}

@Injectable()
export class PrismaImportReadModel implements ImportReadModel {
  constructor(private readonly prisma: PrismaService) {}

  async list(criteria: { entity?: string; page: number; pageSize: number }): Promise<Page<ImportJobView>> {
    const where = criteria.entity === undefined ? {} : { entity: criteria.entity };
    const [rows, total] = await Promise.all([
      this.prisma.importJob.findMany({
        where,
        select: JOB_SELECT,
        orderBy: { createdAt: 'desc' },
        skip: (criteria.page - 1) * criteria.pageSize,
        take: criteria.pageSize,
      }),
      this.prisma.importJob.count({ where }),
    ]);
    return { items: rows.map(toView), page: criteria.page, pageSize: criteria.pageSize, total };
  }

  async job(id: string): Promise<ImportJobView | null> {
    const row = await this.prisma.importJob.findUnique({ where: { id }, select: JOB_SELECT });
    return row === null ? null : toView(row);
  }

  async rows(
    jobId: string,
    criteria: { status?: ImportRowStatus; page: number; pageSize: number },
  ): Promise<Page<ImportRowView>> {
    const where = { jobId, ...(criteria.status === undefined ? {} : { status: criteria.status }) };
    const [rows, total] = await Promise.all([
      this.prisma.importJobRow.findMany({
        where,
        orderBy: { rowNumber: 'asc' },
        skip: (criteria.page - 1) * criteria.pageSize,
        take: criteria.pageSize,
      }),
      this.prisma.importJobRow.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        rowNumber: row.rowNumber,
        status: row.status as ImportRowStatus,
        data: row.data as SheetRecord,
        errors: (row.errors as RowError[] | null) ?? [],
        createdEntityType: row.createdEntityType,
        createdEntityId: row.createdEntityId,
      })),
      page: criteria.page,
      pageSize: criteria.pageSize,
      total,
    };
  }
}
