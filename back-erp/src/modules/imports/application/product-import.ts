import { Inject } from '@nestjs/common';
import { CommandBus, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { UploadFile } from '@commerce/files';
import { type Clock, DomainError, err, type IdGenerator, ok, type Result } from '@commerce/kernel';
import { CLOCK, ID_GENERATOR } from '../../../shared/application/tokens';
import {
  CreateProductCommand,
  type PriceRef,
  type ProductRef,
  SetVariantPriceCommand,
} from '../../products/application/product-commands';
import { Product } from '../../products/domain/product';
import { decodeText, parseCsv } from '../domain/csv';
import {
  type ProductDraft,
  type RowError,
  type SheetRow,
  readProductSheet,
  validateProductRows,
} from '../domain/product-sheet';
import {
  IMPORT_JOB_REPOSITORY,
  IMPORT_READ_MODEL,
  type ImportJobRepository,
  type ImportJobView,
  type ImportReadModel,
  type ImportRowRecord,
  type ImportRowResult,
  PRODUCT_IMPORT_LOOKUP,
  type ProductImportLookup,
} from './ports';

/** Una ejecución que lleva más que esto ya murió (una función de Vercel dura como máximo ~13 min). */
export const STALE_EXECUTION_MS = 15 * 60_000;

interface CheckedProduct {
  readonly draft: ProductDraft;
  readonly categoryId: string | null;
  readonly brandId: string | null;
}

interface ProductCheck {
  readonly products: readonly CheckedProduct[];
  readonly errors: ReadonlyMap<number, readonly RowError[]>;
}

/**
 * Valida filas contra la plantilla, las reglas del agregado `Product` (las mismas del alta
 * manual) y la BD (categorías, marcas, SKUs existentes). Usado al simular y al ejecutar.
 */
async function checkProductRows(
  rows: readonly SheetRow[],
  lookup: ProductImportLookup,
  now: Date,
): Promise<ProductCheck> {
  const sheet = validateProductRows(rows);
  const errors = new Map<number, RowError[]>([...sheet.errors].map(([row, list]) => [row, [...list]]));
  const drafts = sheet.products;

  const [categories, brands, taken] = await Promise.all([
    lookup.categoryIds([...new Set(drafts.flatMap((d) => (d.categoryCode ? [d.categoryCode] : [])))]),
    lookup.brandIds([...new Set(drafts.flatMap((d) => (d.brandName ? [d.brandName.toLowerCase()] : [])))]),
    lookup.existingSkus(drafts.flatMap((d) => d.variants.map((v) => v.sku))),
  ]);
  const takenSkus = new Set(taken);

  const products: CheckedProduct[] = [];
  for (const draft of drafts) {
    const rowErrors = new Map<number, RowError[]>();
    const add = (rowNumber: number, error: RowError) =>
      rowErrors.set(rowNumber, [...(rowErrors.get(rowNumber) ?? []), error]);
    const firstRow = draft.variants[0]!.rowNumber;

    const categoryId = draft.categoryCode ? (categories.get(draft.categoryCode) ?? null) : null;
    if (draft.categoryCode && categoryId === null) {
      add(firstRow, {
        field: 'categoria',
        code: 'imports.unknown_category',
        message: `No existe una categoría activa con el código ${draft.categoryCode}`,
      });
    }
    const brandId = draft.brandName ? (brands.get(draft.brandName.toLowerCase()) ?? null) : null;
    if (draft.brandName && brandId === null) {
      add(firstRow, {
        field: 'marca',
        code: 'imports.unknown_brand',
        message: `No existe una marca activa llamada «${draft.brandName}»`,
      });
    }
    for (const variant of draft.variants) {
      if (takenSkus.has(variant.sku)) {
        add(variant.rowNumber, {
          field: 'sku',
          code: 'imports.sku_taken',
          message: 'El SKU ya existe en el ERP',
        });
      }
    }
    if (rowErrors.size === 0) {
      const domain = Product.create({
        ...productInput(draft, categoryId, brandId),
        id: 'validation',
        variants: draft.variants.map((variant, i) => ({ ...variantInput(variant), id: `validation-${i}` })),
        now,
      });
      if (!domain.ok) add(firstRow, { field: null, code: domain.error.code, message: domain.error.message });
    }

    if (rowErrors.size === 0) {
      products.push({ draft, categoryId, brandId });
      continue;
    }
    const failed = [...rowErrors.keys()].sort((a, b) => a - b);
    for (const variant of draft.variants) {
      errors.set(
        variant.rowNumber,
        rowErrors.get(variant.rowNumber) ?? [
          {
            field: null,
            code: 'imports.group_has_errors',
            message: `Otra fila del mismo producto tiene errores: ${failed.join(', ')}`,
          },
        ],
      );
    }
  }
  return { products, errors };
}

function productInput(draft: ProductDraft, categoryId: string | null, brandId: string | null) {
  return { name: draft.name, kind: draft.kind, description: draft.description, categoryId, brandId };
}

function variantInput(variant: ProductDraft['variants'][number]) {
  return {
    sku: variant.sku,
    name: variant.name,
    optionValues: variant.optionValues,
    barcode: variant.barcode,
    taxCategory: variant.taxCategory,
    isSellable: variant.isSellable,
    weightGrams: variant.weightGrams,
  };
}

// ─── Simular ─────────────────────────────────────────────────────────────────

export class SimulateProductImportCommand {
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
 * Lee el CSV, valida cada fila sin crear nada y guarda el trabajo con su resultado por fila
 * (`dry_run` → `validated`). El archivo queda guardado (privado) para auditar la carga.
 */
@CommandHandler(SimulateProductImportCommand)
export class SimulateProductImportHandler implements ICommandHandler<
  SimulateProductImportCommand,
  Result<ImportJobView, DomainError>
> {
  constructor(
    @Inject(IMPORT_JOB_REPOSITORY) private readonly jobs: ImportJobRepository,
    @Inject(IMPORT_READ_MODEL) private readonly reads: ImportReadModel,
    @Inject(PRODUCT_IMPORT_LOOKUP) private readonly lookup: ProductImportLookup,
    private readonly upload: UploadFile,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async execute({
    file,
    staffId,
  }: SimulateProductImportCommand): Promise<Result<ImportJobView, DomainError>> {
    const cells = parseCsv(decodeText(file.content));
    if (!cells.ok) return cells;
    const rows = readProductSheet(cells.value);
    if (!rows.ok) return rows;

    const jobId = this.ids.next();
    const stored = await this.upload.execute({
      ...file,
      classification: 'private',
      owner: { type: 'import_job', id: jobId },
      uploadedBy: { type: 'user', id: staffId },
    });
    if (!stored.ok) return stored;

    const now = this.clock.now();
    const check = await checkProductRows(rows.value, this.lookup, now);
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
      entity: 'products',
      fileId: stored.value.id,
      createdByUserId: staffId,
      validatedAt: now,
      rows: records,
    });
    return ok((await this.reads.job(jobId))!);
  }
}

// ─── Ejecutar ────────────────────────────────────────────────────────────────

export class ExecuteProductImportCommand {
  constructor(
    readonly jobId: string,
    readonly staffId: string,
  ) {}
}

/**
 * Crea los productos de una simulación sin errores, uno por uno con los mismos casos de uso
 * del alta manual (eventos al outbox incluidos) y fija sus precios. Vuelve a validar contra la
 * BD por si algo cambió desde la simulación. Cada producto se registra al terminar: si la
 * ejecución se corta, se puede reanudar y no repite lo ya creado.
 */
@CommandHandler(ExecuteProductImportCommand)
export class ExecuteProductImportHandler implements ICommandHandler<
  ExecuteProductImportCommand,
  Result<ImportJobView, DomainError>
> {
  constructor(
    @Inject(IMPORT_JOB_REPOSITORY) private readonly jobs: ImportJobRepository,
    @Inject(IMPORT_READ_MODEL) private readonly reads: ImportReadModel,
    @Inject(PRODUCT_IMPORT_LOOKUP) private readonly lookup: ProductImportLookup,
    private readonly commands: CommandBus,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({
    jobId,
    staffId,
  }: ExecuteProductImportCommand): Promise<Result<ImportJobView, DomainError>> {
    const job = await this.jobs.find(jobId);
    if (job === null || job.entity !== 'products') {
      return err(DomainError.notFound('imports.job_not_found', 'La importación no existe', { jobId }));
    }
    if (job.status === 'completed') {
      return err(DomainError.conflict('imports.already_executed', 'La importación ya se ejecutó', { jobId }));
    }
    if (job.status === 'validated' && job.errorRows > 0) {
      return err(
        DomainError.businessRule(
          'imports.has_errors',
          'La simulación tiene filas con errores: corrige el archivo y vuelve a subirlo',
          { errorRows: job.errorRows },
        ),
      );
    }
    const now = this.clock.now();
    if (!(await this.jobs.claim(jobId, now, new Date(now.getTime() - STALE_EXECUTION_MS)))) {
      return err(
        DomainError.conflict('imports.in_progress', 'La importación ya se está ejecutando', { jobId }),
      );
    }

    const pending = await this.jobs.pendingRows(jobId);
    const check = await checkProductRows(pending, this.lookup, now);
    const failed: ImportRowResult[] = [...check.errors].map(([rowNumber, errors]) => ({
      rowNumber,
      status: 'error',
      errors,
      createdEntityType: null,
      createdEntityId: null,
    }));
    if (failed.length > 0) await this.jobs.saveRowResults(jobId, failed);

    for (const product of check.products) {
      await this.jobs.saveRowResults(jobId, await this.createProduct(product, jobId, staffId));
    }
    await this.jobs.complete(jobId, this.clock.now());
    return ok((await this.reads.job(jobId))!);
  }

  private async createProduct(
    { draft, categoryId, brandId }: CheckedProduct,
    jobId: string,
    staffId: string,
  ): Promise<ImportRowResult[]> {
    const created = await this.commands.execute<CreateProductCommand, Result<ProductRef, DomainError>>(
      new CreateProductCommand({
        ...productInput(draft, categoryId, brandId),
        variants: draft.variants.map(variantInput),
      }),
    );
    if (!created.ok) {
      const error: RowError = { field: null, code: created.error.code, message: created.error.message };
      return draft.variants.map((variant) => ({
        rowNumber: variant.rowNumber,
        status: 'error',
        errors: [error],
        createdEntityType: null,
        createdEntityId: null,
      }));
    }

    const results: ImportRowResult[] = [];
    for (const [i, variant] of draft.variants.entries()) {
      const variantId = created.value.variantIds[i]!;
      const entity = { createdEntityType: 'variant', createdEntityId: variantId } as const;
      if (variant.priceCents === null) {
        results.push({ rowNumber: variant.rowNumber, status: 'ok', errors: [], ...entity });
        continue;
      }
      const priced = await this.commands.execute<SetVariantPriceCommand, Result<PriceRef, DomainError>>(
        new SetVariantPriceCommand(staffId, variantId, {
          priceCents: variant.priceCents,
          compareAtPriceCents: null,
          minimumPriceCents: variant.minimumPriceCents,
          reason: `Importación ${jobId}`,
        }),
      );
      results.push(
        priced.ok
          ? { rowNumber: variant.rowNumber, status: 'ok', errors: [], ...entity }
          : {
              rowNumber: variant.rowNumber,
              status: 'error',
              errors: [
                {
                  field: 'precio',
                  code: priced.error.code,
                  message: `Variante creada sin precio: ${priced.error.message}`,
                },
              ],
              ...entity,
            },
      );
    }
    return results;
  }
}
