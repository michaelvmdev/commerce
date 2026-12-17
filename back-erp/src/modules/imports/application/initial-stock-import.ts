import { Inject } from '@nestjs/common';
import { CommandBus, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { UploadFile } from '@commerce/files';
import { type Clock, type DomainError, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  CreateInventoryDocumentCommand,
  type DocumentRef,
} from '../../inventory/application/inventory-commands';
import { decodeText, parseCsv } from '../domain/csv';
import {
  type InitialStockRecord,
  parseInitialStockRows,
  planInitialStockDocuments,
  readInitialStockSheet,
  resolveInitialStock,
  type StockCheck,
  type StockDocumentPlan,
} from '../domain/initial-stock-sheet';
import { type SheetRow } from '../domain/sheet';
import { startExecution } from './import-jobs';
import {
  IMPORT_JOB_REPOSITORY,
  IMPORT_READ_MODEL,
  type ImportJobRepository,
  type ImportJobView,
  type ImportReadModel,
  type ImportRowRecord,
  type ImportRowResult,
  INITIAL_STOCK_LOOKUP,
  type InitialStockLookup,
} from './ports';

/** Motivo de los documentos de saldo inicial que crea una importación. */
export const INITIAL_STOCK_REASON = 'Saldo inicial importado';

/** Valida contra la plantilla y la BD (almacenes, ubicaciones, SKUs y lo ya cargado). */
async function checkInitialStock(
  rows: readonly SheetRow<InitialStockRecord>[],
  lookup: InitialStockLookup,
): Promise<StockCheck> {
  const parse = parseInitialStockRows(rows);
  const [warehouses, variants] = await Promise.all([
    lookup.warehouses([...new Set(parse.drafts.map((d) => d.warehouseCode))]),
    lookup.variantIds([...new Set(parse.drafts.map((d) => d.sku))]),
  ]);
  const loaded = await lookup.loaded(
    [...warehouses.values()].map((w) => w.id),
    [...new Set(variants.values())],
  );
  return resolveInitialStock(parse, { warehouses, variants, loaded });
}

// ─── Simular ─────────────────────────────────────────────────────────────────

export class SimulateInitialStockImportCommand {
  constructor(
    readonly file: {
      readonly originalName: string;
      readonly contentType: string;
      readonly content: Uint8Array;
    },
    readonly staffId: string,
  ) {}
}

/**
 * Lee el CSV del stock inicial, valida cada fila sin mover stock y guarda el trabajo con su
 * resultado por fila (`dry_run` → `validated`). El archivo queda guardado (privado).
 */
@CommandHandler(SimulateInitialStockImportCommand)
export class SimulateInitialStockImportHandler implements ICommandHandler<
  SimulateInitialStockImportCommand,
  Result<ImportJobView, DomainError>
> {
  constructor(
    @Inject(IMPORT_JOB_REPOSITORY) private readonly jobs: ImportJobRepository,
    @Inject(IMPORT_READ_MODEL) private readonly reads: ImportReadModel,
    @Inject(INITIAL_STOCK_LOOKUP) private readonly lookup: InitialStockLookup,
    private readonly upload: UploadFile,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({
    file,
    staffId,
  }: SimulateInitialStockImportCommand): Promise<Result<ImportJobView, DomainError>> {
    const cells = parseCsv(decodeText(file.content));
    if (!cells.ok) return cells;
    const rows = readInitialStockSheet(cells.value);
    if (!rows.ok) return rows;

    const jobId = this.ids.next();
    const stored = await this.upload.execute({
      ...file,
      classification: 'private',
      owner: { type: 'import_job', id: jobId },
      uploadedBy: { type: 'user', id: staffId },
    });
    if (!stored.ok) return stored;

    const check = await checkInitialStock(rows.value, this.lookup);
    const records: ImportRowRecord[] = rows.value.map((row) => {
      const errors = check.errors.get(row.rowNumber) ?? [];
      return {
        rowNumber: row.rowNumber,
        status: errors.length === 0 ? 'ok' : 'error',
        data: row.record,
        errors,
        createdEntityType: null,
        createdEntityId: null,
      };
    });
    await this.jobs.create({
      id: jobId,
      entity: 'initial_stock',
      fileId: stored.value.id,
      createdByUserId: staffId,
      validatedAt: this.clock.now(),
      rows: records,
    });
    return ok((await this.reads.job(jobId))!);
  }
}

// ─── Ejecutar ────────────────────────────────────────────────────────────────

export class ExecuteInitialStockImportCommand {
  constructor(
    readonly jobId: string,
    readonly staff: AuthenticatedStaff,
  ) {}
}

/**
 * Contabiliza el stock inicial de una simulación sin errores: un documento `initial_balance` por
 * almacén (varios si pasa de 500 líneas) con el mismo caso de uso del alta manual, así el ledger,
 * el costo promedio, el kardex y `StockUpdated` son los mismos. Vuelve a validar contra la BD por
 * si algo cambió desde la simulación. Cada documento se registra al terminar: si la ejecución se
 * corta, se puede retomar y no repite lo ya contabilizado.
 */
@CommandHandler(ExecuteInitialStockImportCommand)
export class ExecuteInitialStockImportHandler implements ICommandHandler<
  ExecuteInitialStockImportCommand,
  Result<ImportJobView, DomainError>
> {
  constructor(
    @Inject(IMPORT_JOB_REPOSITORY) private readonly jobs: ImportJobRepository,
    @Inject(IMPORT_READ_MODEL) private readonly reads: ImportReadModel,
    @Inject(INITIAL_STOCK_LOOKUP) private readonly lookup: InitialStockLookup,
    private readonly commands: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    jobId,
    staff,
  }: ExecuteInitialStockImportCommand): Promise<Result<ImportJobView, DomainError>> {
    const started = await startExecution(this.jobs, jobId, 'initial_stock', this.clock);
    if (!started.ok) return started;

    const pending = (await this.jobs.pendingRows(jobId)) as SheetRow<InitialStockRecord>[];
    const check = await checkInitialStock(pending, this.lookup);
    const failed: ImportRowResult[] = [...check.errors].map(([rowNumber, errors]) => ({
      rowNumber,
      status: 'error',
      errors,
      createdEntityType: null,
      createdEntityId: null,
    }));
    if (failed.length > 0) await this.jobs.saveRowResults(jobId, failed);

    for (const plan of planInitialStockDocuments(check.lines)) {
      await this.jobs.saveRowResults(jobId, await this.post(plan, jobId, staff));
    }
    await this.jobs.complete(jobId, this.clock.now());
    return ok((await this.reads.job(jobId))!);
  }

  private async post(
    plan: StockDocumentPlan,
    jobId: string,
    staff: AuthenticatedStaff,
  ): Promise<ImportRowResult[]> {
    const posted = await this.commands.execute<
      CreateInventoryDocumentCommand,
      Result<DocumentRef, DomainError>
    >(
      new CreateInventoryDocumentCommand(
        {
          type: 'initial_balance',
          warehouseId: plan.warehouseId,
          reason: INITIAL_STOCK_REASON,
          reference: `Importación ${jobId}`,
          occurredAt: null,
          lines: plan.lines.map((line) => ({
            variantId: line.variantId,
            locationId: line.locationId,
            quantity: line.quantity,
            toStatus: line.status,
            unitCostCents: line.unitCostCents,
          })),
        },
        staff,
      ),
    );
    return plan.lines.map((line) =>
      posted.ok
        ? {
            rowNumber: line.rowNumber,
            status: 'ok',
            errors: [],
            createdEntityType: 'inventory_document',
            createdEntityId: posted.value.id,
          }
        : {
            rowNumber: line.rowNumber,
            status: 'error',
            errors: [{ field: null, code: posted.error.code, message: posted.error.message }],
            createdEntityType: null,
            createdEntityId: null,
          },
    );
  }
}
