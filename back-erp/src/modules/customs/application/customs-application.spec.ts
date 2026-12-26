import { type DomainError, FixedClock, ok, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type DeclarationInput, type DeclarationProps } from '../domain/customs-declaration';
import { type FileOrderRef, ImportFile } from '../domain/import-file';
import { type CostInvoiceRef, type ImportCostProps } from '../domain/landed-cost';
import {
  AddImportCostCommand,
  AddImportCostHandler,
  CancelImportFileCommand,
  CancelImportFileHandler,
  DeleteCustomsDeclarationCommand,
  DeleteCustomsDeclarationHandler,
  GetImportFileHandler,
  GetImportFileQuery,
  GetImportLiquidationHandler,
  GetImportLiquidationQuery,
  LiquidateImportFileCommand,
  LiquidateImportFileHandler,
  ListImportFilesHandler,
  ListImportFilesQuery,
  OpenImportFileCommand,
  OpenImportFileHandler,
  PayCustomsDeclarationCommand,
  PayCustomsDeclarationHandler,
  RegisterCustomsDeclarationCommand,
  RegisterCustomsDeclarationHandler,
  RemoveImportCostCommand,
  RemoveImportCostHandler,
  UpdateImportFileCommand,
  UpdateImportFileHandler,
} from './customs-commands';
import {
  type CompanyAccountRef,
  type CustomsDirectory,
  type CustomsReadModel,
  type CustomsRepository,
  type DeleteDeclarationOutcome,
  type FileView,
  type LandedCostLiquidator,
  type LiquidationRef,
  type LiquidationView,
  type RemoveCostOutcome,
  type SupplierRef,
} from './ports';

const NOW = new Date('2026-12-26T15:00:00Z');
const clock = new FixedClock(NOW);
let counter = 0;
const ids = { next: () => `id-${++counter}` };

const staff: AuthenticatedStaff = {
  userId: 'u-1',
  email: 'compras@example.test',
  name: 'Compras',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:customs.manage'],
};

const codeOf = (result: Result<unknown, DomainError>) => (result.ok ? 'ok' : result.error.code);

class FakeDirectory implements CustomsDirectory {
  suppliers: SupplierRef[] = [
    { id: 'sup-ext', legalName: 'Shenzhen Toys', country: 'CN', status: 'active' },
    { id: 'agent', legalName: 'Agencia Callao', country: 'PE', status: 'active' },
  ];
  orders: FileOrderRef[] = [
    {
      id: 'po-1',
      number: 'OC-000001',
      supplierId: 'sup-ext',
      warehouseId: 'w-1',
      status: 'sent',
      incoterm: 'FOB',
      importFileId: null,
    },
  ];
  accounts: CompanyAccountRef[] = [{ id: 'cba-1', isActive: true, type: 'current', currency: 'PEN' }];
  async supplier(id: string) {
    return this.suppliers.find((s) => s.id === id) ?? null;
  }
  async ordersForFile(requested: readonly string[]) {
    return this.orders.filter((o) => requested.includes(o.id));
  }
  async companyBankAccount(id: string) {
    return this.accounts.find((a) => a.id === id) ?? null;
  }
}

class FakeRepository implements CustomsRepository {
  files = new Map<string, ImportFile>();
  declarations = new Map<string, DeclarationProps>();
  costs: ImportCostProps[] = [];
  nextOutcome: 'created' | 'order_taken' = 'created';
  saveOutcome: boolean | 'order_taken' | null = null;
  invoice: (CostInvoiceRef & { supplierId: string }) | null = {
    id: 'si-1',
    supplierId: 'carrier',
    number: 'EXT-42',
    status: 'validated',
    approval: null,
    currency: 'PEN',
    exchangeRate: null,
    costBaseCents: 50_000,
    usedCents: 0,
  };
  deleteOutcome: DeleteDeclarationOutcome = 'deleted';
  removeOutcome: RemoveCostOutcome = 'removed';
  paid = false;
  private sequence = 0;

  async nextFileNumber() {
    return `IMP-${String(++this.sequence).padStart(6, '0')}`;
  }
  async findFile(id: string) {
    const file = this.files.get(id);
    return file === undefined ? null : ImportFile.rehydrate(file.toProps());
  }
  async createFile(file: ImportFile) {
    if (this.nextOutcome === 'created') this.files.set(file.id, file);
    return this.nextOutcome;
  }
  async saveFile(file: ImportFile, expectedVersion: number) {
    if (this.saveOutcome !== null) return this.saveOutcome;
    if (this.files.get(file.id)?.version !== expectedVersion) return false;
    this.files.set(file.id, file);
    return true;
  }
  async hasPaidDeclaration() {
    return this.paid;
  }
  async findDeclaration(id: string) {
    return this.declarations.get(id) ?? null;
  }
  async createDeclaration(declaration: DeclarationProps, dutyCost: ImportCostProps | null) {
    if ([...this.declarations.values()].some((d) => d.number === declaration.number))
      return 'duplicate' as const;
    this.declarations.set(declaration.id, declaration);
    if (dutyCost !== null) this.costs.push(dutyCost);
    return 'created' as const;
  }
  async deleteDeclaration() {
    return this.deleteOutcome;
  }
  async saveDeclaration(declaration: DeclarationProps, expectedVersion: number) {
    if (this.declarations.get(declaration.id)?.version !== expectedVersion) return false;
    this.declarations.set(declaration.id, declaration);
    return true;
  }
  async addInvoiceCost(
    _invoiceId: string,
    build: (invoice: CostInvoiceRef & { supplierId: string }) => Result<ImportCostProps, DomainError>,
  ) {
    if (this.invoice === null) return null;
    const cost = build(this.invoice);
    if (cost.ok) this.costs.push(cost.value);
    return cost;
  }
  async removeCost() {
    return this.removeOutcome;
  }
}

const damInput: DeclarationInput = {
  number: '118-2026-10-012345',
  declaredOn: '2026-12-20',
  customsAgentSupplierId: 'agent',
  exchangeRate: '3.745',
  fobUsdCents: 1_000_000,
  freightUsdCents: 0,
  insuranceUsdCents: 0,
  adValoremCents: 0,
  iscCents: 0,
  igvCents: 600_000,
  ipmCents: 75_000,
  perceptionCents: 0,
  feesCents: 0,
  otherCents: 0,
};

function setup() {
  const repository = new FakeRepository();
  const directory = new FakeDirectory();
  return {
    repository,
    directory,
    open: new OpenImportFileHandler(repository, directory, clock, ids),
    update: new UpdateImportFileHandler(repository, directory),
    cancel: new CancelImportFileHandler(repository, clock),
    declare: new RegisterCustomsDeclarationHandler(repository, directory, clock, ids),
    remove: new DeleteCustomsDeclarationHandler(repository),
    pay: new PayCustomsDeclarationHandler(repository, directory, clock),
    addCost: new AddImportCostHandler(repository, clock, ids),
    removeCost: new RemoveImportCostHandler(repository),
  };
}

const details = {
  incoterm: null,
  transportMode: 'sea',
  transportDocument: null,
  originCountry: null,
  expectedArrival: null,
  notes: null,
};

async function opened(c: ReturnType<typeof setup>) {
  const file = await c.open.execute(new OpenImportFileCommand('sup-ext', ['po-1'], details, staff));
  if (!file.ok) throw new Error(file.error.code);
  return file.value;
}

describe('expediente', () => {
  it('abre, edita y anula el expediente', async () => {
    const c = setup();
    const file = await opened(c);
    expect(file).toMatchObject({ number: 'IMP-000001', status: 'open', version: 0 });
    const updated = await c.update.execute(
      new UpdateImportFileCommand(file.id, 0, { ...details, transportDocument: 'MAEU1' }, null),
    );
    expect(updated.ok && updated.value.version).toBe(1);
    expect(codeOf(await c.update.execute(new UpdateImportFileCommand(file.id, 0, details, null)))).toBe(
      'customs.version_mismatch',
    );
    expect(codeOf(await c.cancel.execute(new CancelImportFileCommand(file.id, 0, 'motivo')))).toBe(
      'customs.version_mismatch',
    );
    const cancelled = await c.cancel.execute(new CancelImportFileCommand(file.id, 1, 'No se embarcó'));
    expect(cancelled.ok && cancelled.value.status).toBe('cancelled');
  });

  it('informa proveedor inexistente, OC tomada a la vez y expediente inexistente', async () => {
    const c = setup();
    expect(codeOf(await c.open.execute(new OpenImportFileCommand('nadie', ['po-1'], details, staff)))).toBe(
      'customs.supplier_not_found',
    );
    expect(codeOf(await c.open.execute(new OpenImportFileCommand('agent', ['po-1'], details, staff)))).toBe(
      'customs.supplier_not_foreign',
    );
    c.repository.nextOutcome = 'order_taken';
    expect(codeOf(await c.open.execute(new OpenImportFileCommand('sup-ext', ['po-1'], details, staff)))).toBe(
      'customs.order_in_other_file',
    );
    expect(codeOf(await c.update.execute(new UpdateImportFileCommand('f-x', 0, details, null)))).toBe(
      'customs.file_not_found',
    );
    expect(codeOf(await c.cancel.execute(new CancelImportFileCommand('f-x', 0, 'motivo')))).toBe(
      'customs.file_not_found',
    );
  });

  it('al editar, informa la carrera por una OC o por la versión', async () => {
    const c = setup();
    const file = await opened(c);
    c.repository.saveOutcome = 'order_taken';
    expect(codeOf(await c.update.execute(new UpdateImportFileCommand(file.id, 0, details, ['po-1'])))).toBe(
      'customs.order_in_other_file',
    );
    c.repository.saveOutcome = false;
    expect(codeOf(await c.update.execute(new UpdateImportFileCommand(file.id, 0, details, null)))).toBe(
      'customs.version_mismatch',
    );
    expect(codeOf(await c.cancel.execute(new CancelImportFileCommand(file.id, 0, 'No se embarcó')))).toBe(
      'customs.version_mismatch',
    );
    c.repository.saveOutcome = null;
    c.repository.paid = true;
    expect(codeOf(await c.cancel.execute(new CancelImportFileCommand(file.id, 0, 'No se embarcó')))).toBe(
      'customs.declaration_paid',
    );
    expect(
      codeOf(
        await c.update.execute(
          new UpdateImportFileCommand(file.id, 0, { ...details, transportMode: 'x' }, null),
        ),
      ),
    ).toBe('customs.invalid_transport');
  });
});

describe('DAM', () => {
  it('registra la DAM con el gasto de sus derechos y la paga', async () => {
    const c = setup();
    const file = await opened(c);
    const withDuties = { ...damInput, adValoremCents: 60_000, feesCents: 5_000 };
    const dam = await c.declare.execute(new RegisterCustomsDeclarationCommand(file.id, withDuties, staff));
    expect(dam.ok && dam.value).toMatchObject({ status: 'registered', totalCents: 740_000 });
    expect(c.repository.costs).toEqual([
      expect.objectContaining({ concept: 'customs_duties', amountPenCents: 65_000, basis: 'value' }),
    ]);
    if (!dam.ok) return;
    expect(
      codeOf(await c.declare.execute(new RegisterCustomsDeclarationCommand(file.id, withDuties, staff))),
    ).toBe('customs.declaration_exists');
    expect(
      codeOf(
        await c.pay.execute(
          new PayCustomsDeclarationCommand(dam.value.id, 5, '2026-12-22', 'cba-1', 'OP1', staff),
        ),
      ),
    ).toBe('customs.version_mismatch');
    expect(
      codeOf(
        await c.pay.execute(
          new PayCustomsDeclarationCommand(dam.value.id, 0, '2026-12-22', 'cba-x', 'OP1', staff),
        ),
      ),
    ).toBe('customs.invalid_bank_account');
    expect(
      codeOf(
        await c.pay.execute(
          new PayCustomsDeclarationCommand(dam.value.id, 0, '2026-12-19', 'cba-1', 'OP1', staff),
        ),
      ),
    ).toBe('customs.invalid_payment_date');
    const paid = await c.pay.execute(
      new PayCustomsDeclarationCommand(dam.value.id, 0, '2026-12-22', 'cba-1', 'OP1', staff),
    );
    expect(paid.ok && paid.value).toMatchObject({ status: 'paid', version: 1 });
    expect(
      codeOf(
        await c.pay.execute(new PayCustomsDeclarationCommand('d-x', 0, '2026-12-22', 'cba-1', 'OP1', staff)),
      ),
    ).toBe('customs.declaration_not_found');
  });

  it('sin derechos no agrega gasto; valida expediente y agente', async () => {
    const c = setup();
    const file = await opened(c);
    const dam = await c.declare.execute(new RegisterCustomsDeclarationCommand(file.id, damInput, staff));
    expect(dam.ok && dam.value.dutyCostId).toBeNull();
    expect(c.repository.costs).toEqual([]);
    expect(
      codeOf(await c.declare.execute(new RegisterCustomsDeclarationCommand('f-x', damInput, staff))),
    ).toBe('customs.file_not_found');
    const unknownAgent = { ...damInput, number: '118-2026-10-000002', customsAgentSupplierId: 'nadie' };
    expect(
      codeOf(await c.declare.execute(new RegisterCustomsDeclarationCommand(file.id, unknownAgent, staff))),
    ).toBe('customs.agent_not_found');
    expect(
      codeOf(
        await c.declare.execute(
          new RegisterCustomsDeclarationCommand(file.id, { ...damInput, number: 'mal' }, staff),
        ),
      ),
    ).toBe('customs.invalid_declaration');
    await c.cancel.execute(new CancelImportFileCommand(file.id, 0, 'No se embarcó'));
    expect(
      codeOf(
        await c.declare.execute(
          new RegisterCustomsDeclarationCommand(
            file.id,
            { ...damInput, number: '118-2026-10-000003' },
            staff,
          ),
        ),
      ),
    ).toBe('customs.invalid_file_status');
  });

  it('borra la DAM solo si no está pagada ni liquidada', async () => {
    const c = setup();
    const results: string[] = [];
    for (const outcome of ['deleted', 'not_found', 'paid', 'liquidated'] as const) {
      c.repository.deleteOutcome = outcome;
      results.push(codeOf(await c.remove.execute(new DeleteCustomsDeclarationCommand('d-1'))));
    }
    expect(results).toEqual([
      'ok',
      'customs.declaration_not_found',
      'customs.declaration_paid',
      'customs.cost_liquidated',
    ]);
  });
});

describe('gastos', () => {
  it('agrega un gasto de una factura y lo quita', async () => {
    const c = setup();
    const file = await opened(c);
    const cost = await c.addCost.execute(
      new AddImportCostCommand(
        file.id,
        'si-1',
        'local_transport',
        'Transporte Callao-almacén',
        'quantity',
        20_000,
        staff,
      ),
    );
    expect(cost.ok && cost.value).toMatchObject({ amountPenCents: 20_000, importFileId: file.id });
    expect(
      codeOf(
        await c.addCost.execute(
          new AddImportCostCommand(file.id, 'si-1', 'freight', 'Flete', 'value', 60_000, staff),
        ),
      ),
    ).toBe('customs.amount_exceeds_invoice');
    c.repository.invoice = null;
    expect(
      codeOf(
        await c.addCost.execute(
          new AddImportCostCommand(file.id, 'si-x', 'freight', 'Flete', 'value', null, staff),
        ),
      ),
    ).toBe('customs.invoice_not_found');
    expect(
      codeOf(
        await c.addCost.execute(
          new AddImportCostCommand('f-x', 'si-1', 'freight', 'Flete', 'value', null, staff),
        ),
      ),
    ).toBe('customs.file_not_found');
    const results: string[] = [];
    for (const outcome of ['removed', 'not_found', 'liquidated', 'from_declaration'] as const) {
      c.repository.removeOutcome = outcome;
      results.push(codeOf(await c.removeCost.execute(new RemoveImportCostCommand(file.id, 'c-1'))));
    }
    expect(results).toEqual([
      'ok',
      'customs.cost_not_found',
      'customs.cost_liquidated',
      'customs.cost_from_declaration',
    ]);
  });

  it('no agrega gastos a un expediente anulado', async () => {
    const c = setup();
    const file = await opened(c);
    await c.cancel.execute(new CancelImportFileCommand(file.id, 0, 'No se embarcó'));
    expect(
      codeOf(
        await c.addCost.execute(
          new AddImportCostCommand(file.id, 'si-1', 'freight', 'Flete', 'value', null, staff),
        ),
      ),
    ).toBe('customs.invalid_file_status');
  });
});

describe('liquidación y consultas', () => {
  it('delega la liquidación con el usuario y la hora', async () => {
    const calls: unknown[] = [];
    const ref: LiquidationRef = {
      id: 'l-1',
      number: 'LIQ-000001',
      sequence: 1,
      inventoryDocumentId: 'doc-1',
      totalCents: 100,
      inventoryCents: 60,
      costOfSalesCents: 40,
    };
    const liquidator: LandedCostLiquidator = {
      liquidate: async (input) => {
        calls.push(input);
        return ok(ref);
      },
    };
    const result = await new LiquidateImportFileHandler(liquidator, clock).execute(
      new LiquidateImportFileCommand('f-1', 3, staff),
    );
    expect(result.ok && result.value).toEqual(ref);
    expect(calls).toEqual([
      { fileId: 'f-1', expectedVersion: 3, staff: { userId: 'u-1', name: 'Compras' }, now: NOW },
    ]);
  });

  it('lee expedientes y liquidaciones (404 si no existen)', async () => {
    const view = { id: 'f-1' } as FileView;
    const liquidation = { id: 'l-1' } as LiquidationView;
    const reads: CustomsReadModel = {
      files: async () => ({ items: [], total: 0 }),
      file: async (id) => (id === 'f-1' ? view : null),
      liquidation: async (id) => (id === 'l-1' ? liquidation : null),
    };
    const filter = { q: null, status: null, supplierId: null, page: 1, pageSize: 20 };
    expect(await new ListImportFilesHandler(reads).execute(new ListImportFilesQuery(filter))).toEqual({
      items: [],
      total: 0,
    });
    const files = new GetImportFileHandler(reads);
    expect((await files.execute(new GetImportFileQuery('f-1'))).ok).toBe(true);
    expect(codeOf(await files.execute(new GetImportFileQuery('f-x')))).toBe('customs.file_not_found');
    const liquidations = new GetImportLiquidationHandler(reads);
    expect((await liquidations.execute(new GetImportLiquidationQuery('l-1'))).ok).toBe(true);
    expect(codeOf(await liquidations.execute(new GetImportLiquidationQuery('l-x')))).toBe(
      'customs.liquidation_not_found',
    );
  });
});
