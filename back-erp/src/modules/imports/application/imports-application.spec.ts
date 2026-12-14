import { type CommandBus } from '@nestjs/cqrs';
import { InMemoryFileRepository, InMemoryFileStorage, UploadFile } from '@commerce/files';
import { createProductsTestbed } from '../../../../test/support/products-fakes';
import { CreateProductCommand, SetVariantPriceCommand } from '../../products/application/product-commands';
import { PRODUCT_COLUMNS, type SheetRow } from '../domain/product-sheet';
import {
  type ImportJobRepository,
  type ImportJobState,
  type ImportJobView,
  type ImportReadModel,
  type ImportRowRecord,
  type ImportRowResult,
  type NewImportJob,
  type ProductImportLookup,
} from './ports';
import {
  ExecuteProductImportCommand,
  ExecuteProductImportHandler,
  SimulateProductImportCommand,
  SimulateProductImportHandler,
  STALE_EXECUTION_MS,
} from './product-import';
import {
  GetImportJobHandler,
  GetImportJobQuery,
  ListImportJobsHandler,
  ListImportJobsQuery,
  ListImportRowsHandler,
  ListImportRowsQuery,
} from './queries';

const STAFF = '0193a1b2-c3d4-7e5f-8a6b-0000000000aa';

interface StoredJob extends ImportJobState {
  fileId: string;
  mode: 'dry_run' | 'execute';
  rows: ImportRowRecord[];
  finishedAt: Date | null;
  createdAt: Date;
}

class InMemoryImports implements ImportJobRepository, ImportReadModel {
  readonly jobs = new Map<string, StoredJob>();

  async create(job: NewImportJob): Promise<void> {
    this.jobs.set(job.id, {
      id: job.id,
      entity: job.entity,
      fileId: job.fileId,
      mode: 'dry_run',
      status: 'validated',
      rows: [...job.rows],
      errorRows: job.rows.filter((r) => r.status === 'error').length,
      startedAt: null,
      finishedAt: job.validatedAt,
      createdAt: job.validatedAt,
    });
  }
  async find(id: string): Promise<ImportJobState | null> {
    return this.jobs.get(id) ?? null;
  }
  async claim(id: string, now: Date, staleBefore: Date): Promise<boolean> {
    const job = this.jobs.get(id)!;
    const stale = job.status === 'running' && job.startedAt! < staleBefore;
    if (job.status !== 'validated' && !stale) return false;
    this.jobs.set(id, { ...job, status: 'running', mode: 'execute', startedAt: now });
    return true;
  }
  async pendingRows(id: string): Promise<SheetRow[]> {
    return this.jobs
      .get(id)!
      .rows.filter((r) => r.status === 'ok' && r.createdEntityId === null)
      .map((r) => ({ rowNumber: r.rowNumber, record: r.data }));
  }
  async saveRowResults(id: string, results: readonly ImportRowResult[]): Promise<void> {
    const job = this.jobs.get(id)!;
    job.rows = job.rows.map((row) => {
      const result = results.find((r) => r.rowNumber === row.rowNumber);
      return result ? { ...row, ...result } : row;
    });
  }
  async complete(id: string, now: Date): Promise<void> {
    const job = this.jobs.get(id)!;
    this.jobs.set(id, {
      ...job,
      status: 'completed',
      finishedAt: now,
      errorRows: job.rows.filter((r) => r.status === 'error').length,
    });
  }
  async list() {
    const items = await Promise.all([...this.jobs.keys()].map((id) => this.job(id)));
    return { items: items as ImportJobView[], page: 1, pageSize: 20, total: items.length };
  }
  async job(id: string): Promise<ImportJobView | null> {
    const job = this.jobs.get(id);
    if (!job) return null;
    return {
      id: job.id,
      entity: job.entity,
      mode: job.mode,
      status: job.status,
      file: { id: job.fileId, name: 'productos.csv' },
      totalRows: job.rows.length,
      okRows: job.rows.filter((r) => r.status === 'ok').length,
      errorRows: job.rows.filter((r) => r.status === 'error').length,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      createdByUserId: STAFF,
      createdAt: job.createdAt,
    };
  }
  async rows(jobId: string, criteria: { status?: string }) {
    const items = this.jobs.get(jobId)!.rows.filter((r) => !criteria.status || r.status === criteria.status);
    return { items, page: 1, pageSize: 20, total: items.length };
  }
}

function setup() {
  const bed = createProductsTestbed();
  const imports = new InMemoryImports();
  const files = new InMemoryFileRepository();
  const upload = new UploadFile({
    storage: new InMemoryFileStorage(),
    repository: files,
    ids: bed.ids,
    clock: bed.clock,
  });
  const lookup: ProductImportLookup = {
    categoryIds: async (codes) =>
      new Map(
        [...bed.references.categories.values()]
          .filter((c) => codes.includes(c.code))
          .map((c) => [c.code, c.id]),
      ),
    brandIds: async (names) =>
      new Map(
        [...bed.references.brands.values()]
          .filter((b) => names.includes(b.name.toLowerCase()))
          .map((b) => [b.name.toLowerCase(), b.id]),
      ),
    existingSkus: (skus) => bed.products.findExistingSkus(skus),
  };
  const executed: string[] = [];
  const commands = {
    execute: async (command: object) => {
      executed.push(command.constructor.name);
      if (command instanceof CreateProductCommand) return bed.createProduct.execute(command);
      if (command instanceof SetVariantPriceCommand) return bed.setPrice.execute(command);
      throw new Error('comando inesperado');
    },
  } as unknown as CommandBus;
  return {
    bed,
    imports,
    files,
    executed,
    simulate: new SimulateProductImportHandler(imports, imports, lookup, upload, bed.clock, bed.ids),
    run: new ExecuteProductImportHandler(imports, imports, lookup, commands, bed.clock),
  };
}

const csv = (...lines: string[]) =>
  new TextEncoder().encode([PRODUCT_COLUMNS.map((c) => c.name).join(';'), ...lines].join('\r\n'));
const file = (content: Uint8Array) => ({ originalName: 'productos.csv', contentType: 'text/csv', content });
// grupo;nombre;descripcion;categoria;marca;sku;nombre_variante;opcion_1;valor_1;opcion_2;valor_2;opcion_3;valor_3;codigo_barras;afectacion_igv;vendible;peso_gramos;precio;precio_minimo
const POLO_S = 'POLO;Polo;;ROPA;Marca Perú;POLO-S;;Talla;S;;;;;;;;;49,90;';
const POLO_M = 'POLO;Polo;;;;POLO-M;;Talla;M;;;;;;;;;49,90;40';
const TAZA = ';Taza;;;;TAZA-1;;;;;;;;;;;;;';

describe('importación de productos', () => {
  it('simula sin crear nada, guarda el archivo privado y registra cada fila', async () => {
    const app = setup();
    await app.bed.createCategory.execute({ input: { code: 'ROPA', name: 'Ropa' } } as never);
    await app.bed.createBrand.execute({ name: 'Marca Perú' } as never);

    const result = await app.simulate.execute(
      new SimulateProductImportCommand(file(csv(POLO_S, POLO_M, TAZA)), STAFF),
    );
    expect(result).toMatchObject({
      ok: true,
      value: { mode: 'dry_run', status: 'validated', totalRows: 3, okRows: 3, errorRows: 0 },
    });
    expect(app.bed.products.rows.size).toBe(0);
    const [stored] = [...app.files.rows.values()];
    expect(stored).toMatchObject({ classification: 'private', owner: { type: 'import_job' } });
  });

  it('rechaza archivos ilegibles sin crear el trabajo', async () => {
    const app = setup();
    const bad = await app.simulate.execute(
      new SimulateProductImportCommand(file(new TextEncoder().encode('nombre;precio_venta\nx;1')), STAFF),
    );
    expect(bad).toMatchObject({ ok: false, error: { code: 'imports.invalid_header' } });
    const quote = await app.simulate.execute(new SimulateProductImportCommand(file(csv('"x')), STAFF));
    expect(quote).toMatchObject({ ok: false, error: { code: 'imports.csv_unclosed_quote' } });
    const type = await app.simulate.execute(
      new SimulateProductImportCommand(
        { ...file(csv(TAZA)), contentType: 'application/x-msdownload' },
        STAFF,
      ),
    );
    expect(type).toMatchObject({ ok: false, error: { code: 'file.type_not_allowed' } });
    expect(app.imports.jobs.size).toBe(0);
  });

  it('marca referencias inexistentes, SKUs del ERP y reglas del producto; no deja ejecutar', async () => {
    const app = setup();
    await app.bed.createProduct.execute(
      new CreateProductCommand({ name: 'Taza vieja', kind: 'simple', variants: [{ sku: 'TAZA-1' }] }),
    );
    const result = await app.simulate.execute(
      new SimulateProductImportCommand(
        file(
          csv(
            POLO_S,
            POLO_M,
            TAZA,
            ';Gorro;;;;GORRO-1;;;;;;;;123;;;;;',
            'VASO;Vaso;;;;VASO-1;;Color;Azul;;;;;;;;;;',
            'VASO;Vaso;;;;VASO-2;;Color;Azul;;;;;;;;;;',
          ),
        ),
        STAFF,
      ),
    );
    expect(result).toMatchObject({ ok: true, value: { okRows: 0, errorRows: 6 } });
    const job = app.imports.jobs.get(result.ok ? result.value.id : '')!;
    const codes = job.rows.map((r) => [r.rowNumber, r.errors.map((e) => e.code)]);
    expect(codes).toEqual([
      [2, ['imports.unknown_category', 'imports.unknown_brand']],
      [3, ['imports.group_has_errors']],
      [4, ['imports.sku_taken']],
      [5, ['products.invalid_barcode']],
      [6, ['products.duplicate_combination']],
      [7, ['imports.group_has_errors']],
    ]);

    const run = await app.run.execute(new ExecuteProductImportCommand(job.id, STAFF));
    expect(run).toMatchObject({
      ok: false,
      error: { code: 'imports.has_errors', details: { errorRows: 6 } },
    });
  });

  it('ejecuta: crea productos con sus precios, registra las variantes creadas y no se repite', async () => {
    const app = setup();
    await app.bed.createCategory.execute({ input: { code: 'ROPA', name: 'Ropa' } } as never);
    await app.bed.createBrand.execute({ name: 'Marca Perú' } as never);
    const simulated = await app.simulate.execute(
      new SimulateProductImportCommand(file(csv(POLO_S, POLO_M, TAZA)), STAFF),
    );
    const jobId = simulated.ok ? simulated.value.id : '';

    const result = await app.run.execute(new ExecuteProductImportCommand(jobId, STAFF));
    expect(result).toMatchObject({
      ok: true,
      value: { mode: 'execute', status: 'completed', okRows: 3, errorRows: 0 },
    });
    expect(app.executed).toEqual([
      'CreateProductCommand',
      'SetVariantPriceCommand',
      'SetVariantPriceCommand',
      'CreateProductCommand',
    ]);
    const products = [...app.bed.products.rows.values()];
    expect(products.map((p) => [p.name, p.kind, p.variants.map((v) => v.sku)])).toEqual([
      ['Polo', 'variant', ['POLO-S', 'POLO-M']],
      ['Taza', 'simple', ['TAZA-1']],
    ]);
    const rows = app.imports.jobs.get(jobId)!.rows;
    expect(rows.every((r) => r.createdEntityType === 'variant' && r.createdEntityId !== null)).toBe(true);
    const polo = products[0]!.variants;
    expect(app.bed.prices.current.get(polo[1]!.id)).toMatchObject({
      priceCents: 4990,
      minimumPriceCents: 4000,
    });
    expect(app.bed.prices.history[0]).toMatchObject({
      reason: `Importación ${jobId}`,
      changedByUserId: STAFF,
    });

    expect(await app.run.execute(new ExecuteProductImportCommand(jobId, STAFF))).toMatchObject({
      ok: false,
      error: { code: 'imports.already_executed' },
    });
    expect(await app.run.execute(new ExecuteProductImportCommand('nope', STAFF))).toMatchObject({
      ok: false,
      error: { code: 'imports.job_not_found' },
    });
  });

  it('vuelve a validar al ejecutar y solo reanuda una ejecución abandonada', async () => {
    const app = setup();
    const simulated = await app.simulate.execute(
      new SimulateProductImportCommand(file(csv(TAZA, ';Plato;;;;PL-1;;;;;;;;;;;;9;')), STAFF),
    );
    const jobId = simulated.ok ? simulated.value.id : '';
    // Alguien crea la taza entre la simulación y la ejecución.
    await app.bed.createProduct.execute(
      new CreateProductCommand({ name: 'Taza', kind: 'simple', variants: [{ sku: 'TAZA-1' }] }),
    );
    const job = app.imports.jobs.get(jobId)!;
    app.imports.jobs.set(jobId, { ...job, status: 'running', startedAt: app.bed.clock.now() });
    expect(await app.run.execute(new ExecuteProductImportCommand(jobId, STAFF))).toMatchObject({
      ok: false,
      error: { code: 'imports.in_progress' },
    });

    app.bed.clock.advanceMs(STALE_EXECUTION_MS + 1);
    const result = await app.run.execute(new ExecuteProductImportCommand(jobId, STAFF));
    expect(result).toMatchObject({ ok: true, value: { status: 'completed', okRows: 1, errorRows: 1 } });
    expect(app.imports.jobs.get(jobId)!.rows.map((r) => [r.status, r.errors.map((e) => e.code)])).toEqual([
      ['error', ['imports.sku_taken']],
      ['ok', []],
    ]);
  });

  it('si el alta o el precio fallan al ejecutar, la fila lo registra', async () => {
    const app = setup();
    const simulated = await app.simulate.execute(
      new SimulateProductImportCommand(file(csv(TAZA, ';Plato;;;;PL-1;;;;;;;;;;;;9;')), STAFF),
    );
    const jobId = simulated.ok ? simulated.value.id : '';
    const failing = new ExecuteProductImportHandler(
      app.imports,
      app.imports,
      { categoryIds: async () => new Map(), brandIds: async () => new Map(), existingSkus: async () => [] },
      {
        execute: async (command: object) =>
          command instanceof CreateProductCommand
            ? command.input.name === 'Taza'
              ? { ok: false, error: { code: 'products.sku_taken', message: 'Hay SKUs que ya existen' } }
              : { ok: true, value: { id: 'p', version: 0, variantIds: ['v-plato'] } }
            : { ok: false, error: { code: 'products.variant_archived', message: 'archivada' } },
      } as unknown as CommandBus,
      app.bed.clock,
    );
    const result = await failing.execute(new ExecuteProductImportCommand(jobId, STAFF));
    expect(result).toMatchObject({ ok: true, value: { okRows: 0, errorRows: 2 } });
    expect(app.imports.jobs.get(jobId)!.rows).toMatchObject([
      { status: 'error', createdEntityId: null, errors: [{ code: 'products.sku_taken' }] },
      {
        status: 'error',
        createdEntityId: 'v-plato',
        errors: [
          {
            field: 'precio',
            code: 'products.variant_archived',
            message: 'Variante creada sin precio: archivada',
          },
        ],
      },
    ]);
  });

  it('consultas: lista, detalle y filas filtradas; 404 si no existe', async () => {
    const app = setup();
    const simulated = await app.simulate.execute(
      new SimulateProductImportCommand(file(csv(TAZA, ';;;;;X;;;;;;;;;;;;;')), STAFF),
    );
    const jobId = simulated.ok ? simulated.value.id : '';
    expect(
      (
        await new ListImportJobsHandler(app.imports).execute(
          new ListImportJobsQuery({ page: 1, pageSize: 20 }),
        )
      ).total,
    ).toBe(1);
    expect(await new GetImportJobHandler(app.imports).execute(new GetImportJobQuery(jobId))).toMatchObject({
      ok: true,
    });
    expect(await new GetImportJobHandler(app.imports).execute(new GetImportJobQuery('x'))).toMatchObject({
      ok: false,
    });
    const errors = await new ListImportRowsHandler(app.imports).execute(
      new ListImportRowsQuery(jobId, { status: 'error', page: 1, pageSize: 20 }),
    );
    expect(errors).toMatchObject({ ok: true, value: { total: 1, items: [{ rowNumber: 3 }] } });
    expect(
      await new ListImportRowsHandler(app.imports).execute(
        new ListImportRowsQuery('x', { page: 1, pageSize: 20 }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'imports.job_not_found' } });
  });
});
