import { type CommandBus } from '@nestjs/cqrs';
import { InMemoryFileRepository, InMemoryFileStorage, UploadFile } from '@commerce/files';
import { DomainError, err, FixedClock, ok, UuidV7Generator } from '@commerce/kernel';
import { InMemoryImports } from '../../../../test/support/imports-fakes';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { CreateInventoryDocumentCommand } from '../../inventory/application/inventory-commands';
import { INITIAL_STOCK_COLUMNS, loadedKey, type WarehouseRef } from '../domain/initial-stock-sheet';
import { STALE_EXECUTION_MS } from './import-jobs';
import {
  ExecuteInitialStockImportCommand,
  ExecuteInitialStockImportHandler,
  INITIAL_STOCK_REASON,
  SimulateInitialStockImportCommand,
  SimulateInitialStockImportHandler,
} from './initial-stock-import';
import { type InitialStockLookup } from './ports';

const STAFF: AuthenticatedStaff = {
  userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000aa',
  email: 'almacen@example.com',
  name: 'Jefa de almacén',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:imports.run', 'erp:inventory.adjust'],
};

const PRINCIPAL: WarehouseRef = {
  id: 'w1',
  isActive: true,
  defaultLocationId: 'w1-general',
  locations: new Map([
    ['GENERAL', 'w1-general'],
    ['CUARENTENA', 'w1-q'],
  ]),
};
const TIENDA: WarehouseRef = {
  id: 'w2',
  isActive: true,
  defaultLocationId: 'w2-general',
  locations: new Map([['GENERAL', 'w2-general']]),
};

function setup() {
  const clock = new FixedClock(new Date('2026-12-17T15:00:00Z'));
  const ids = new UuidV7Generator(clock);
  const imports = new InMemoryImports();
  const files = new InMemoryFileRepository();
  const upload = new UploadFile({ storage: new InMemoryFileStorage(), repository: files, ids, clock });
  const state = {
    warehouses: new Map([
      ['PRINCIPAL', PRINCIPAL],
      ['TIENDA', TIENDA],
    ]),
    variants: new Map([
      ['POLO-S', 'v1'],
      ['POLO-M', 'v2'],
    ]),
    loaded: new Set<string>(),
  };
  const lookup: InitialStockLookup = {
    warehouses: async (codes) => new Map([...state.warehouses].filter(([code]) => codes.includes(code))),
    variantIds: async (skus) => new Map([...state.variants].filter(([sku]) => skus.includes(sku))),
    loaded: async (warehouseIds, variantIds) =>
      new Set(
        [...state.loaded].filter((key) => {
          const [w, v] = key.split('|');
          return warehouseIds.includes(w!) && variantIds.includes(v!);
        }),
      ),
  };
  const posted: CreateInventoryDocumentCommand[] = [];
  let failNext: DomainError | null = null;
  const commands = {
    execute: async (command: object) => {
      if (!(command instanceof CreateInventoryDocumentCommand)) throw new Error('comando inesperado');
      if (failNext !== null) {
        const error = failNext;
        failNext = null;
        return err(error);
      }
      posted.push(command);
      for (const line of command.request.lines)
        state.loaded.add(loadedKey(command.request.warehouseId, line.variantId));
      return ok({
        id: `doc-${posted.length}`,
        number: `INV-${posted.length}`,
        status: 'posted',
        approvalRequestId: null,
      });
    },
  } as unknown as CommandBus;
  return {
    clock,
    imports,
    files,
    state,
    posted,
    failOnce: (error: DomainError) => (failNext = error),
    simulate: new SimulateInitialStockImportHandler(imports, imports, lookup, upload, clock, ids),
    run: new ExecuteInitialStockImportHandler(imports, imports, lookup, commands, clock),
  };
}

const csv = (...lines: string[]) =>
  new TextEncoder().encode([INITIAL_STOCK_COLUMNS.map((c) => c.name).join(';'), ...lines].join('\r\n'));
const file = (content: Uint8Array) => ({ originalName: 'stock.csv', contentType: 'text/csv', content });
// almacen;ubicacion;sku;producto;cantidad;costo_unitario;estado
const POLO_S = 'principal;;polo-s;Polo S;24;18,50;';
const POLO_S_Q = 'PRINCIPAL;cuarentena;POLO-S;Polo S;2;18.50;cuarentena';
const POLO_M = 'PRINCIPAL;;POLO-M;Polo M;30;18.50;';
const TIENDA_M = 'TIENDA;;POLO-M;Polo M;5;18.50;';

async function simulated(app: ReturnType<typeof setup>, ...lines: string[]) {
  const result = await app.simulate.execute(
    new SimulateInitialStockImportCommand(file(csv(...lines)), STAFF.userId),
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('importación del stock inicial', () => {
  it('simula sin mover stock, guarda el archivo privado y registra cada fila', async () => {
    const app = setup();
    const job = await simulated(app, POLO_S, POLO_S_Q, POLO_M, TIENDA_M, 'PRINCIPAL;;NADA;;1;1;');
    expect(job).toMatchObject({
      entity: 'initial_stock',
      mode: 'dry_run',
      status: 'validated',
      totalRows: 5,
      okRows: 4,
      errorRows: 1,
    });
    expect(app.posted).toEqual([]);
    const [stored] = [...app.files.rows.values()];
    expect(stored).toMatchObject({ classification: 'private', owner: { type: 'import_job', id: job.id } });
    const errors = app.imports.jobs.get(job.id)!.rows.filter((r) => r.status === 'error');
    expect(errors.map((r) => [r.rowNumber, r.errors.map((e) => e.code)])).toEqual([
      [6, ['imports.unknown_sku']],
    ]);
  });

  it('rechaza archivos ilegibles sin crear el trabajo', async () => {
    const app = setup();
    const bad = await app.simulate.execute(
      new SimulateInitialStockImportCommand(file(new TextEncoder().encode('sku;stock\nA;1')), STAFF.userId),
    );
    expect(bad).toMatchObject({ ok: false, error: { code: 'imports.invalid_header' } });
    const quote = await app.simulate.execute(
      new SimulateInitialStockImportCommand(file(csv('"x')), STAFF.userId),
    );
    expect(quote).toMatchObject({ ok: false, error: { code: 'imports.csv_unclosed_quote' } });
    const type = await app.simulate.execute(
      new SimulateInitialStockImportCommand(
        { ...file(csv(POLO_S)), contentType: 'application/x-msdownload' },
        STAFF.userId,
      ),
    );
    expect(type.ok).toBe(false);
    expect(app.imports.jobs.size).toBe(0);
  });

  it('ejecuta un documento de saldo inicial por almacén con el costo sin IGV', async () => {
    const app = setup();
    const job = await simulated(app, POLO_S, POLO_S_Q, POLO_M, TIENDA_M);
    const result = await app.run.execute(new ExecuteInitialStockImportCommand(job.id, STAFF));
    expect(result).toMatchObject({ ok: true, value: { status: 'completed', okRows: 4, errorRows: 0 } });

    expect(app.posted.map((c) => c.request)).toEqual([
      {
        type: 'initial_balance',
        warehouseId: 'w1',
        reason: INITIAL_STOCK_REASON,
        reference: `Importación ${job.id}`,
        occurredAt: null,
        lines: [
          {
            variantId: 'v1',
            locationId: 'w1-general',
            quantity: 24,
            toStatus: 'available',
            unitCostCents: 1850,
          },
          { variantId: 'v1', locationId: 'w1-q', quantity: 2, toStatus: 'quarantine', unitCostCents: 1850 },
          {
            variantId: 'v2',
            locationId: 'w1-general',
            quantity: 30,
            toStatus: 'available',
            unitCostCents: 1850,
          },
        ],
      },
      expect.objectContaining({ warehouseId: 'w2', lines: [expect.objectContaining({ quantity: 5 })] }),
    ]);
    expect(app.posted[0]!.staff).toBe(STAFF);
    const rows = app.imports.jobs.get(job.id)!.rows;
    expect(rows.map((r) => [r.rowNumber, r.createdEntityType, r.createdEntityId])).toEqual([
      [2, 'inventory_document', 'doc-1'],
      [3, 'inventory_document', 'doc-1'],
      [4, 'inventory_document', 'doc-1'],
      [5, 'inventory_document', 'doc-2'],
    ]);

    const again = await app.run.execute(new ExecuteInitialStockImportCommand(job.id, STAFF));
    expect(again).toMatchObject({ ok: false, error: { code: 'imports.already_executed' } });
  });

  it('no ejecuta una simulación con errores ni un trabajo de otra entidad o desconocido', async () => {
    const app = setup();
    const job = await simulated(app, POLO_S, 'PRINCIPAL;;POLO-M;;0;1;');
    const blocked = await app.run.execute(new ExecuteInitialStockImportCommand(job.id, STAFF));
    expect(blocked).toMatchObject({
      ok: false,
      error: { code: 'imports.has_errors', details: { errorRows: 1 } },
    });

    app.imports.jobs.set('other', { ...app.imports.jobs.get(job.id)!, id: 'other', entity: 'products' });
    for (const id of ['other', 'nope']) {
      const missing = await app.run.execute(new ExecuteInitialStockImportCommand(id, STAFF));
      expect(missing).toMatchObject({ ok: false, error: { code: 'imports.job_not_found' } });
    }
    expect(app.posted).toEqual([]);
  });

  it('vuelve a validar al ejecutar: lo cargado por otro desde la simulación queda en error', async () => {
    const app = setup();
    const job = await simulated(app, POLO_S, POLO_S_Q, POLO_M);
    app.state.loaded.add(loadedKey('w1', 'v1'));
    const result = await app.run.execute(new ExecuteInitialStockImportCommand(job.id, STAFF));
    expect(result).toMatchObject({ ok: true, value: { status: 'completed', okRows: 1, errorRows: 2 } });
    expect(app.posted).toHaveLength(1);
    expect(app.posted[0]!.request.lines.map((l) => l.variantId)).toEqual(['v2']);
    const rows = app.imports.jobs.get(job.id)!.rows;
    expect(rows.map((r) => r.errors.map((e) => e.code))).toEqual([
      ['imports.stock_already_loaded'],
      ['imports.stock_already_loaded'],
      [],
    ]);
  });

  it('si el inventario rechaza un documento, sus filas quedan en error y el resto se carga', async () => {
    const app = setup();
    const job = await simulated(app, POLO_S, TIENDA_M);
    app.failOnce(DomainError.businessRule('inventory.warehouse_inactive', 'El almacén está inactivo'));
    const result = await app.run.execute(new ExecuteInitialStockImportCommand(job.id, STAFF));
    expect(result).toMatchObject({ ok: true, value: { okRows: 1, errorRows: 1 } });
    const rows = app.imports.jobs.get(job.id)!.rows;
    expect(rows[0]).toMatchObject({
      status: 'error',
      createdEntityId: null,
      errors: [{ field: null, code: 'inventory.warehouse_inactive', message: 'El almacén está inactivo' }],
    });
    expect(rows[1]).toMatchObject({ status: 'ok', createdEntityId: 'doc-1' });
  });

  it('una ejecución en curso no se repite, pero una que murió se retoma sin repetir lo cargado', async () => {
    const app = setup();
    const job = await simulated(app, POLO_S, TIENDA_M);
    const stored = app.imports.jobs.get(job.id)!;
    // Murió tras contabilizar el primer almacén.
    stored.rows[0] = {
      ...stored.rows[0]!,
      createdEntityType: 'inventory_document',
      createdEntityId: 'doc-0',
    };
    app.imports.jobs.set(job.id, { ...stored, status: 'running', startedAt: app.clock.now() });

    const busy = await app.run.execute(new ExecuteInitialStockImportCommand(job.id, STAFF));
    expect(busy).toMatchObject({ ok: false, error: { code: 'imports.in_progress' } });

    app.clock.advanceMs(STALE_EXECUTION_MS + 1);
    const resumed = await app.run.execute(new ExecuteInitialStockImportCommand(job.id, STAFF));
    expect(resumed).toMatchObject({ ok: true, value: { status: 'completed', okRows: 2 } });
    expect(app.posted.map((c) => c.request.warehouseId)).toEqual(['w2']);
  });
});
