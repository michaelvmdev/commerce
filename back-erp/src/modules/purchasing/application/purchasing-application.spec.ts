import { type CommandBus } from '@nestjs/cqrs';
import { DomainError, err, FixedClock, type IdGenerator, ok, type Result } from '@commerce/kernel';

import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  ApprovalRequestClosed,
  type ApprovalRef,
  CancelApprovalCommand,
  RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import { type GoodsReceiptProps } from '../domain/goods-receipt';
import { PurchaseOrder } from '../domain/purchase-order';
import { Supplier, type SupplierData } from '../domain/supplier';
import {
  ChangePurchaseOrderStatusCommand,
  ChangePurchaseOrderStatusHandler,
  CreatePurchaseOrderCommand,
  CreatePurchaseOrderHandler,
  GetGoodsReceiptHandler,
  GetGoodsReceiptQuery,
  GetPurchaseOrderHandler,
  GetPurchaseOrderQuery,
  ListGoodsReceiptsHandler,
  ListGoodsReceiptsQuery,
  ListPurchaseOrdersHandler,
  ListPurchaseOrdersQuery,
  type OrderRequest,
  PurchasingApprovalReactor,
  ReceiveGoodsCommand,
  ReceiveGoodsHandler,
  SubmitPurchaseOrderCommand,
  SubmitPurchaseOrderHandler,
  UpdatePurchaseOrderCommand,
  UpdatePurchaseOrderHandler,
} from './order-commands';
import {
  type GoodsReceiving,
  type PurchaseOrderRepository,
  type PurchasingDirectory,
  type PurchasingQueries,
  type SupplierRepository,
  type VariantRef,
  type WarehouseRef,
} from './ports';
import {
  AddSupplierBankAccountCommand,
  AddSupplierBankAccountHandler,
  BANK_ACCOUNT_APPROVAL,
  ChangeSupplierStatusCommand,
  ChangeSupplierStatusHandler,
  CreateSupplierCommand,
  CreateSupplierHandler,
  DeactivateSupplierBankAccountCommand,
  DeactivateSupplierBankAccountHandler,
  GetSupplierHandler,
  GetSupplierQuery,
  ListSuppliersHandler,
  ListSuppliersQuery,
  UpdateSupplierCommand,
  UpdateSupplierHandler,
} from './supplier-commands';

const NOW = new Date('2026-12-28T15:00:00Z');
const WAREHOUSE = 'wh-1';
const staff: AuthenticatedStaff = {
  userId: 'user-1',
  email: 'compras@example.com',
  name: 'Ana Compras',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:purchasing.write', 'erp:suppliers.write'],
};
const manager = { userId: 'user-2', name: 'Luis Gerente' };

const data: SupplierData = {
  legalName: 'Distribuidora Andina S.A.C.',
  tradeName: 'Andina',
  kind: 'goods',
  country: 'PE',
  fiscalAddress: 'Av. Argentina 123, Lima',
  ubigeoCode: '150101',
  paymentTermsDays: 30,
  currency: 'PEN',
  isPerceptionAgent: false,
  isWithholdingAgent: false,
  isGoodTaxpayer: false,
  email: 'ventas@andina.pe',
  phone: '014445555',
  website: null,
  notes: null,
};

const account = {
  kind: 'regular' as const,
  bankName: 'BCP',
  currency: 'PEN' as const,
  accountNumber: '193-1234567-0-12',
  cci: '00219300123456701234',
  holderName: 'Distribuidora Andina S.A.C.',
};

class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `id-${this.n}`;
  }
}

/** Guarda fotos (como la BD): lo que no se guarda no cambia. */
class InMemorySuppliers implements SupplierRepository {
  readonly rows = new Map<string, ReturnType<Supplier['snapshot']>>();
  failSaves = 0;
  async findById(id: string) {
    const row = this.rows.get(id);
    return row === undefined ? null : Supplier.rehydrate(structuredClone(row));
  }
  async findByBankAccount(accountId: string) {
    const row = [...this.rows.values()].find((s) => s.bankAccounts.some((a) => a.id === accountId));
    return row === undefined ? null : Supplier.rehydrate(structuredClone(row));
  }
  async create(supplier: Supplier) {
    const s = supplier.snapshot();
    if ([...this.rows.values()].some((row) => row.documentNumber === s.documentNumber)) return false;
    this.rows.set(s.id, structuredClone(s));
    return true;
  }
  async save(supplier: Supplier, expectedVersion: number) {
    if (this.failSaves > 0) {
      this.failSaves -= 1;
      return false;
    }
    const current = this.rows.get(supplier.id);
    if (current === undefined || current.version !== expectedVersion) return false;
    this.rows.set(supplier.id, structuredClone(supplier.snapshot()));
    return true;
  }
}

class InMemoryOrders implements PurchaseOrderRepository {
  readonly rows = new Map<string, ReturnType<PurchaseOrder['snapshot']>>();
  private n = 0;
  failSaves = 0;
  async findById(id: string) {
    const row = this.rows.get(id);
    return row === undefined ? null : PurchaseOrder.rehydrate(structuredClone(row));
  }
  async nextNumber() {
    this.n += 1;
    return `OC-${String(this.n).padStart(6, '0')}`;
  }
  async create(order: PurchaseOrder) {
    this.rows.set(order.id, structuredClone(order.snapshot()));
  }
  async save(order: PurchaseOrder, expectedVersion: number) {
    if (this.failSaves > 0) {
      this.failSaves -= 1;
      return false;
    }
    const current = this.rows.get(order.id);
    if (current === undefined || current.version !== expectedVersion) return false;
    this.rows.set(order.id, structuredClone(order.snapshot()));
    return true;
  }
}

class FakeDirectory implements PurchasingDirectory {
  warehouses = new Map<string, WarehouseRef>([
    [WAREHOUSE, { id: WAREHOUSE, code: 'ALM01', name: 'Central', isActive: true }],
    ['wh-off', { id: 'wh-off', code: 'ALM02', name: 'Cerrado', isActive: false }],
  ]);
  variantList: VariantRef[] = [
    { id: 'v-polo', sku: 'POLO-M', productName: 'Polo algodón', purchasable: true },
    { id: 'v-kit', sku: 'KIT-1', productName: 'Kit virtual', purchasable: false },
  ];
  igv: number | null = 1800;
  usd: string | null = '3.750000';
  async warehouse(id: string) {
    return this.warehouses.get(id) ?? null;
  }
  async variants(ids: readonly string[]) {
    return this.variantList.filter((variant) => ids.includes(variant.id));
  }
  async igvRateBasisPoints() {
    return this.igv;
  }
  async exchangeRate() {
    return this.usd;
  }
}

class FakeBus {
  readonly commands: unknown[] = [];
  approval: Result<ApprovalRef, DomainError> = ok({ id: 'apr-1', status: 'pending', version: 0 });
  async execute(command: unknown): Promise<unknown> {
    this.commands.push(command);
    if (command instanceof RequestApprovalCommand) return this.approval;
    return ok(undefined);
  }
  get bus(): CommandBus {
    return this as unknown as CommandBus;
  }
}

function setup() {
  const suppliers = new InMemorySuppliers();
  const orders = new InMemoryOrders();
  const directory = new FakeDirectory();
  const ids = new SequentialIds();
  const clock = new FixedClock(NOW);
  const bus = new FakeBus();
  return { suppliers, orders, directory, ids, clock, bus };
}

type Ctx = ReturnType<typeof setup>;

async function createSupplier(ctx: Ctx, active = true): Promise<string> {
  const created = await new CreateSupplierHandler(ctx.suppliers, ctx.ids, ctx.clock).execute(
    new CreateSupplierCommand('ruc', '20100070970', data, [{ name: 'Carla', isPrimary: true }]),
  );
  if (!created.ok) throw new Error(created.error.message);
  if (active) {
    const activated = await new ChangeSupplierStatusHandler(ctx.suppliers).execute(
      new ChangeSupplierStatusCommand(created.value.id, 0, 'active'),
    );
    if (!activated.ok) throw new Error(activated.error.message);
  }
  return created.value.id;
}

function request(supplierId: string, overrides: Partial<OrderRequest> = {}): OrderRequest {
  return {
    supplierId,
    warehouseId: WAREHOUSE,
    currency: null,
    exchangeRate: null,
    paymentTermsDays: null,
    expectedAt: '2027-01-05',
    deliveryAddress: null,
    notes: null,
    lines: [
      {
        variantId: 'v-polo',
        description: null,
        purchaseUomCode: 'CJA',
        uomFactor: 12,
        quantity: 10,
        unitPrice: '120.50',
        discountPercent: null,
        taxCategory: 'gravado',
        expectedAt: null,
      },
    ],
    ...overrides,
  };
}

async function createOrder(ctx: Ctx, overrides: Partial<OrderRequest> = {}) {
  const supplierId = await createSupplier(ctx);
  const created = await new CreatePurchaseOrderHandler(
    ctx.orders,
    ctx.suppliers,
    ctx.directory,
    ctx.ids,
    ctx.clock,
  ).execute(new CreatePurchaseOrderCommand(request(supplierId, overrides), staff));
  if (!created.ok) throw new Error(created.error.message);
  return { supplierId, order: created.value };
}

const submitHandler = (ctx: Ctx) =>
  new SubmitPurchaseOrderHandler(ctx.orders, ctx.suppliers, ctx.directory, ctx.clock, ctx.bus.bus);

const reactor = (ctx: Ctx) => new PurchasingApprovalReactor(ctx.orders, ctx.suppliers, ctx.clock);

const closed = (
  documentType: string,
  documentId: string,
  outcome: 'approved' | 'rejected' | 'cancelled',
  overrides: { requestId?: string; automatic?: boolean; system?: 'erp' | 'ecommerce'; comment?: string } = {},
) =>
  new ApprovalRequestClosed(
    overrides.requestId ?? 'apr-1',
    overrides.system ?? 'erp',
    documentType,
    documentId,
    null,
    outcome,
    overrides.automatic ?? false,
    outcome === 'cancelled' ? null : manager,
    overrides.comment ?? null,
  );

const codeOf = (result: Result<unknown, DomainError>) => (result.ok ? null : result.error.code);

describe('proveedores', () => {
  it('crea como prospecto, rechaza el documento repetido y edita con versión', async () => {
    const ctx = setup();
    const id = await createSupplier(ctx, false);
    expect(ctx.suppliers.rows.get(id)?.status).toBe('prospect');

    const repeated = await new CreateSupplierHandler(ctx.suppliers, ctx.ids, ctx.clock).execute(
      new CreateSupplierCommand('ruc', '20100070970', data, []),
    );
    expect(codeOf(repeated)).toBe('purchasing.supplier_exists');
    const invalid = await new CreateSupplierHandler(ctx.suppliers, ctx.ids, ctx.clock).execute(
      new CreateSupplierCommand('ruc', '20100070971', data, []),
    );
    expect(invalid.ok).toBe(false);

    const update = new UpdateSupplierHandler(ctx.suppliers, ctx.ids);
    const updated = await update.execute(
      new UpdateSupplierCommand(id, 0, { ...data, paymentTermsDays: 60 }, [{ name: 'Pedro' }]),
    );
    expect(updated).toEqual(ok({ id, version: 1 }));
    expect(ctx.suppliers.rows.get(id)?.paymentTermsDays).toBe(60);
    expect(codeOf(await update.execute(new UpdateSupplierCommand(id, 0, data, [])))).toBe(
      'purchasing.version_mismatch',
    );
    expect(codeOf(await update.execute(new UpdateSupplierCommand('nope', 0, data, [])))).toBe(
      'purchasing.supplier_not_found',
    );
    expect(
      codeOf(await update.execute(new UpdateSupplierCommand(id, 1, { ...data, legalName: '' }, []))),
    ).not.toBeNull();
    ctx.suppliers.failSaves = 1;
    expect(codeOf(await update.execute(new UpdateSupplierCommand(id, 1, data, [])))).toBe(
      'purchasing.version_mismatch',
    );
  });

  it('cambia de estado y no guarda si no cambia nada', async () => {
    const ctx = setup();
    const id = await createSupplier(ctx);
    const handler = new ChangeSupplierStatusHandler(ctx.suppliers);
    expect(await handler.execute(new ChangeSupplierStatusCommand(id, 1, 'blocked'))).toEqual(
      ok({ id, version: 2 }),
    );
    expect(codeOf(await handler.execute(new ChangeSupplierStatusCommand(id, 2, 'prospect')))).not.toBeNull();
    expect(await handler.execute(new ChangeSupplierStatusCommand(id, 2, 'blocked'))).toEqual(
      ok({ id, version: 2 }),
    );
  });

  it('consulta la ficha y la lista', async () => {
    const ctx = setup();
    const id = await createSupplier(ctx);
    const get = new GetSupplierHandler(ctx.suppliers);
    const found = await get.execute(new GetSupplierQuery(id));
    expect(found.ok && found.value.legalName).toBe('Distribuidora Andina S.A.C.');
    expect(codeOf(await get.execute(new GetSupplierQuery('nope')))).toBe('purchasing.supplier_not_found');

    const queries = { listSuppliers: jest.fn().mockResolvedValue({ items: [], total: 0 }) };
    const filter = { q: 'andina', status: null, kind: null, page: 1, pageSize: 20 };
    await new ListSuppliersHandler(queries as unknown as PurchasingQueries).execute(
      new ListSuppliersQuery(filter),
    );
    expect(queries.listSuppliers).toHaveBeenCalledWith(filter);
  });
});

describe('cuentas bancarias de proveedores', () => {
  it('queda pendiente, pide la aprobación y la verifica quien decide', async () => {
    const ctx = setup();
    const id = await createSupplier(ctx);
    const added = await new AddSupplierBankAccountHandler(
      ctx.suppliers,
      ctx.ids,
      ctx.clock,
      ctx.bus.bus,
    ).execute(new AddSupplierBankAccountCommand(id, 1, account, staff));
    expect(added.ok && added.value.verificationStatus).toBe('pending');
    expect(added.ok && added.value.approvalRequestId).toBe('apr-1');
    const requested = ctx.bus.commands[0] as RequestApprovalCommand;
    expect(requested).toBeInstanceOf(RequestApprovalCommand);
    expect(JSON.stringify(requested)).toContain(BANK_ACCOUNT_APPROVAL);
    expect(JSON.stringify(requested)).toContain('teléfono registrado');

    const accountId = added.ok ? added.value.accountId : '';
    // Mientras espera la verificación no se puede desactivar.
    const deactivate = new DeactivateSupplierBankAccountHandler(ctx.suppliers);
    const version = ctx.suppliers.rows.get(id)?.version ?? -1;
    expect(
      codeOf(await deactivate.execute(new DeactivateSupplierBankAccountCommand(id, accountId, version))),
    ).toBe('purchasing.approval_pending');

    await reactor(ctx).handle(closed(BANK_ACCOUNT_APPROVAL, accountId, 'approved'));
    const verified = ctx.suppliers.rows.get(id)?.bankAccounts[0];
    expect(verified?.verificationStatus).toBe('verified');
    expect(verified?.verifiedByUserId).toBe(manager.userId);

    const after = ctx.suppliers.rows.get(id)?.version ?? -1;
    expect(await deactivate.execute(new DeactivateSupplierBankAccountCommand(id, accountId, after))).toEqual(
      ok({ id, version: after + 1 }),
    );
    // Ya inactiva: no cambia nada.
    expect(
      await deactivate.execute(new DeactivateSupplierBankAccountCommand(id, accountId, after + 1)),
    ).toEqual(ok({ id, version: after + 1 }));
    expect(codeOf(await deactivate.execute(new DeactivateSupplierBankAccountCommand(id, accountId, 0)))).toBe(
      'purchasing.version_mismatch',
    );
  });

  it('sin política queda verificada; si falla la solicitud queda rechazada e inactiva', async () => {
    const ctx = setup();
    const id = await createSupplier(ctx);
    const handler = new AddSupplierBankAccountHandler(ctx.suppliers, ctx.ids, ctx.clock, ctx.bus.bus);
    ctx.bus.approval = ok({ id: 'apr-auto', status: 'approved', version: 0 });
    const automatic = await handler.execute(new AddSupplierBankAccountCommand(id, 1, account, staff));
    expect(automatic.ok && automatic.value.verificationStatus).toBe('verified');

    ctx.bus.approval = err(DomainError.conflict('approvals.already_pending', 'Ya hay una'));
    const version = ctx.suppliers.rows.get(id)?.version ?? -1;
    const failed = await handler.execute(
      new AddSupplierBankAccountCommand(
        id,
        version,
        { ...account, accountNumber: '191-7654321-0-99', cci: null },
        staff,
      ),
    );
    expect(codeOf(failed)).toBe('approvals.already_pending');
    const rejected = ctx.suppliers.rows.get(id)?.bankAccounts[1];
    expect(rejected?.verificationStatus).toBe('rejected');
    expect(rejected?.isActive).toBe(false);
  });

  it('valida la cuenta, la versión y el guardado', async () => {
    const ctx = setup();
    const id = await createSupplier(ctx);
    const handler = new AddSupplierBankAccountHandler(ctx.suppliers, ctx.ids, ctx.clock, ctx.bus.bus);
    expect(codeOf(await handler.execute(new AddSupplierBankAccountCommand(id, 0, account, staff)))).toBe(
      'purchasing.version_mismatch',
    );
    expect(
      codeOf(
        await handler.execute(new AddSupplierBankAccountCommand(id, 1, { ...account, cci: '12' }, staff)),
      ),
    ).toBe('purchasing.invalid_cci');
    ctx.suppliers.failSaves = 1;
    expect(codeOf(await handler.execute(new AddSupplierBankAccountCommand(id, 1, account, staff)))).toBe(
      'purchasing.version_mismatch',
    );
    expect(ctx.bus.commands).toHaveLength(0);
  });

  it('la reacción rechaza la cuenta e ignora lo ajeno', async () => {
    const ctx = setup();
    const id = await createSupplier(ctx);
    const added = await new AddSupplierBankAccountHandler(
      ctx.suppliers,
      ctx.ids,
      ctx.clock,
      ctx.bus.bus,
    ).execute(new AddSupplierBankAccountCommand(id, 1, account, staff));
    const accountId = added.ok ? added.value.accountId : '';
    const before = ctx.suppliers.rows.get(id)?.version;
    await reactor(ctx).handle(closed(BANK_ACCOUNT_APPROVAL, accountId, 'approved', { automatic: true }));
    await reactor(ctx).handle(closed(BANK_ACCOUNT_APPROVAL, accountId, 'approved', { system: 'ecommerce' }));
    await reactor(ctx).handle(closed(BANK_ACCOUNT_APPROVAL, 'unknown', 'approved'));
    expect(ctx.suppliers.rows.get(id)?.version).toBe(before);

    await reactor(ctx).handle(
      closed(BANK_ACCOUNT_APPROVAL, accountId, 'rejected', { comment: 'No contesta' }),
    );
    expect(ctx.suppliers.rows.get(id)?.bankAccounts[0]?.verificationStatus).toBe('rejected');
    // Ya resuelta: no cambia.
    await reactor(ctx).handle(closed(BANK_ACCOUNT_APPROVAL, accountId, 'approved'));
    expect(ctx.suppliers.rows.get(id)?.bankAccounts[0]?.verificationStatus).toBe('rejected');
  });
});

describe('órdenes de compra', () => {
  it('crea el borrador con los valores por defecto del proveedor y el IGV vigente', async () => {
    const ctx = setup();
    const { order } = await createOrder(ctx);
    expect(order).toEqual({ id: expect.any(String), number: 'OC-000001', status: 'draft', version: 0 });
    const saved = ctx.orders.rows.get(order.id);
    expect(saved?.paymentTermsDays).toBe(30);
    expect(saved?.lines[0]?.description).toBe('Polo algodón (POLO-M)');
    expect(saved?.subtotalCents).toBe(120_500);
    expect(saved?.taxCents).toBe(21_690);
    expect(saved?.createdByUserId).toBe(staff.userId);
  });

  it('en dólares usa el tipo de cambio registrado o el indicado', async () => {
    const ctx = setup();
    const { order } = await createOrder(ctx, { currency: 'USD' });
    expect(ctx.orders.rows.get(order.id)?.exchangeRate).toBe('3.750000');

    const other = setup();
    other.directory.usd = null;
    const supplierId = await createSupplier(other);
    const handler = new CreatePurchaseOrderHandler(
      other.orders,
      other.suppliers,
      other.directory,
      other.ids,
      other.clock,
    );
    expect(
      codeOf(
        await handler.execute(
          new CreatePurchaseOrderCommand(request(supplierId, { currency: 'USD' }), staff),
        ),
      ),
    ).toBe('purchasing.exchange_rate_required');
    const given = await handler.execute(
      new CreatePurchaseOrderCommand(request(supplierId, { currency: 'USD', exchangeRate: '3.8' }), staff),
    );
    expect(given.ok && other.orders.rows.get(given.value.id)?.exchangeRate).toBe('3.800000');
  });

  it('valida proveedor, almacén, SKUs e IGV', async () => {
    const ctx = setup();
    const supplierId = await createSupplier(ctx);
    const prospect = await new CreateSupplierHandler(ctx.suppliers, ctx.ids, ctx.clock).execute(
      new CreateSupplierCommand('ruc', '20601234565', data, []),
    );
    const handler = new CreatePurchaseOrderHandler(
      ctx.orders,
      ctx.suppliers,
      ctx.directory,
      ctx.ids,
      ctx.clock,
    );
    const attempt = (r: OrderRequest) =>
      handler.execute(new CreatePurchaseOrderCommand(r, staff)).then(codeOf);

    expect(await attempt(request('nope'))).toBe('purchasing.supplier_not_found');
    expect(await attempt(request(prospect.ok ? prospect.value.id : ''))).toBe(
      'purchasing.supplier_not_active',
    );
    expect(await attempt(request(supplierId, { warehouseId: 'nope' }))).toBe(
      'purchasing.warehouse_not_found',
    );
    expect(await attempt(request(supplierId, { warehouseId: 'wh-off' }))).toBe(
      'purchasing.warehouse_inactive',
    );
    const kit = request(supplierId);
    expect(
      await attempt({
        ...kit,
        lines: [...kit.lines, { ...kit.lines[0]!, variantId: 'v-kit', description: 'Kit' }],
      }),
    ).toBe('purchasing.variant_not_found');
    expect(await attempt({ ...kit, lines: [] })).toBe('purchasing.invalid_lines');
    ctx.directory.igv = null;
    expect(await attempt(request(supplierId))).toBe('purchasing.igv_rate_missing');
    expect(ctx.orders.rows.size).toBe(0);
  });

  it('edita solo el borrador y con la versión vigente', async () => {
    const ctx = setup();
    const { supplierId, order } = await createOrder(ctx);
    const handler = new UpdatePurchaseOrderHandler(
      ctx.orders,
      ctx.suppliers,
      ctx.directory,
      ctx.ids,
      ctx.clock,
    );
    const updated = await handler.execute(
      new UpdatePurchaseOrderCommand(order.id, 0, request(supplierId, { paymentTermsDays: 0 })),
    );
    expect(updated.ok && updated.value.version).toBe(1);
    expect(ctx.orders.rows.get(order.id)?.paymentTermsDays).toBe(0);
    expect(
      codeOf(await handler.execute(new UpdatePurchaseOrderCommand(order.id, 0, request(supplierId)))),
    ).toBe('purchasing.version_mismatch');
    expect(
      codeOf(await handler.execute(new UpdatePurchaseOrderCommand('nope', 0, request(supplierId)))),
    ).toBe('purchasing.order_not_found');
    expect(
      codeOf(
        await handler.execute(
          new UpdatePurchaseOrderCommand(order.id, 1, request(supplierId, { warehouseId: 'nope' })),
        ),
      ),
    ).toBe('purchasing.warehouse_not_found');
    ctx.orders.failSaves = 1;
    expect(
      codeOf(await handler.execute(new UpdatePurchaseOrderCommand(order.id, 1, request(supplierId)))),
    ).toBe('purchasing.version_mismatch');
    await submitHandler(ctx).execute(new SubmitPurchaseOrderCommand(order.id, 1, staff));
    expect(
      codeOf(await handler.execute(new UpdatePurchaseOrderCommand(order.id, 2, request(supplierId)))),
    ).toBe('purchasing.invalid_order_status');
  });

  it('pide la aprobación por el total con IGV en soles y la aplica al cerrarse', async () => {
    const ctx = setup();
    const { order } = await createOrder(ctx);
    const submitted = await submitHandler(ctx).execute(new SubmitPurchaseOrderCommand(order.id, 0, staff));
    expect(submitted.ok && submitted.value.status).toBe('pending_approval');
    const requested = ctx.bus.commands[0] as RequestApprovalCommand;
    expect(requested.input).toMatchObject({
      documentType: 'purchase_order',
      documentId: order.id,
      amountCents: 142_190,
      currency: 'PEN',
      requestedBy: { userId: staff.userId, name: staff.name },
    });
    expect(JSON.stringify(requested.input.summary)).toContain('ALM01 · Central');

    // Otra solicitud (vieja) no la toca.
    await reactor(ctx).handle(closed('purchase_order', order.id, 'approved', { requestId: 'apr-old' }));
    expect(ctx.orders.rows.get(order.id)?.status).toBe('pending_approval');

    await reactor(ctx).handle(closed('purchase_order', order.id, 'approved'));
    expect(ctx.orders.rows.get(order.id)?.status).toBe('approved');
    expect(ctx.orders.rows.get(order.id)?.approvedAt).toEqual(NOW);
    // Ya no espera: se ignora.
    await reactor(ctx).handle(closed('purchase_order', order.id, 'rejected'));
    expect(ctx.orders.rows.get(order.id)?.status).toBe('approved');
    await reactor(ctx).handle(closed('purchase_order', 'nope', 'approved'));
  });

  it('rechazada o retirada vuelve a borrador con el motivo', async () => {
    const ctx = setup();
    const { order } = await createOrder(ctx);
    await submitHandler(ctx).execute(new SubmitPurchaseOrderCommand(order.id, 0, staff));
    await reactor(ctx).handle(closed('purchase_order', order.id, 'rejected', { comment: 'Muy caro' }));
    expect(ctx.orders.rows.get(order.id)).toMatchObject({
      status: 'draft',
      statusReason: 'Rechazada: Muy caro',
    });

    const version = ctx.orders.rows.get(order.id)?.version ?? -1;
    await submitHandler(ctx).execute(new SubmitPurchaseOrderCommand(order.id, version, staff));
    await reactor(ctx).handle(closed('purchase_order', order.id, 'cancelled'));
    expect(ctx.orders.rows.get(order.id)).toMatchObject({
      status: 'draft',
      statusReason: 'Solicitud retirada',
    });
  });

  it('sin política queda aprobada al instante; en dólares muestra la conversión', async () => {
    const ctx = setup();
    const { order } = await createOrder(ctx, { currency: 'USD' });
    ctx.bus.approval = ok({ id: 'apr-auto', status: 'approved', version: 0 });
    const submitted = await submitHandler(ctx).execute(new SubmitPurchaseOrderCommand(order.id, 0, staff));
    expect(submitted.ok && submitted.value.status).toBe('approved');
    const requested = ctx.bus.commands[0] as RequestApprovalCommand;
    expect(JSON.stringify(requested.input.summary)).toContain('US$ 1421.90');
    expect(requested.input.amountCents).toBe(533_213);
  });

  it('al pedir la aprobación valida estado, versión, proveedor y guardado', async () => {
    const ctx = setup();
    const { supplierId, order } = await createOrder(ctx);
    const submit = submitHandler(ctx);
    expect(codeOf(await submit.execute(new SubmitPurchaseOrderCommand('nope', 0, staff)))).toBe(
      'purchasing.order_not_found',
    );
    expect(codeOf(await submit.execute(new SubmitPurchaseOrderCommand(order.id, 9, staff)))).toBe(
      'purchasing.version_mismatch',
    );

    ctx.bus.approval = err(DomainError.conflict('approvals.already_pending', 'Ya hay una'));
    expect(codeOf(await submit.execute(new SubmitPurchaseOrderCommand(order.id, 0, staff)))).toBe(
      'approvals.already_pending',
    );

    // El guardado falla: la solicitud pendiente se retira.
    ctx.bus.approval = ok({ id: 'apr-2', status: 'pending', version: 0 });
    ctx.orders.failSaves = 1;
    expect(codeOf(await submit.execute(new SubmitPurchaseOrderCommand(order.id, 0, staff)))).toBe(
      'purchasing.version_mismatch',
    );
    expect(ctx.bus.commands.at(-1)).toBeInstanceOf(CancelApprovalCommand);

    const blocked = await new ChangeSupplierStatusHandler(ctx.suppliers).execute(
      new ChangeSupplierStatusCommand(supplierId, 1, 'blocked'),
    );
    expect(blocked.ok).toBe(true);
    expect(codeOf(await submit.execute(new SubmitPurchaseOrderCommand(order.id, 0, staff)))).toBe(
      'purchasing.supplier_not_active',
    );
    ctx.suppliers.rows.delete(supplierId);
    expect(codeOf(await submit.execute(new SubmitPurchaseOrderCommand(order.id, 0, staff)))).toBe(
      'purchasing.supplier_not_found',
    );
  });

  it('se envía, se anula con motivo y se cierra con faltante', async () => {
    const ctx = setup();
    const { order } = await createOrder(ctx);
    const change = new ChangePurchaseOrderStatusHandler(ctx.orders, ctx.clock);
    expect(
      codeOf(await change.execute(new ChangePurchaseOrderStatusCommand(order.id, 0, 'send', null))),
    ).toBe('purchasing.invalid_order_status');
    expect(
      codeOf(await change.execute(new ChangePurchaseOrderStatusCommand(order.id, 0, 'cancel', null))),
    ).toBe('purchasing.reason_required');
    expect(codeOf(await change.execute(new ChangePurchaseOrderStatusCommand('nope', 0, 'send', null)))).toBe(
      'purchasing.order_not_found',
    );
    expect(
      codeOf(await change.execute(new ChangePurchaseOrderStatusCommand(order.id, 7, 'send', null))),
    ).toBe('purchasing.version_mismatch');

    ctx.bus.approval = ok({ id: 'apr-auto', status: 'approved', version: 0 });
    await submitHandler(ctx).execute(new SubmitPurchaseOrderCommand(order.id, 0, staff));
    const sent = await change.execute(new ChangePurchaseOrderStatusCommand(order.id, 2, 'send', null));
    expect(sent.ok && sent.value.status).toBe('sent');
    ctx.orders.failSaves = 1;
    expect(
      codeOf(
        await change.execute(
          new ChangePurchaseOrderStatusCommand(order.id, 3, 'cancel', 'Ya no se necesita'),
        ),
      ),
    ).toBe('purchasing.version_mismatch');
    const cancelled = await change.execute(
      new ChangePurchaseOrderStatusCommand(order.id, 3, 'cancel', 'Ya no se necesita'),
    );
    expect(cancelled.ok && cancelled.value.status).toBe('cancelled');
    expect(
      codeOf(
        await change.execute(new ChangePurchaseOrderStatusCommand(order.id, 4, 'close_short', 'Faltante')),
      ),
    ).toBe('purchasing.invalid_order_status');
  });
});

describe('recepciones y consultas', () => {
  it('delega la recepción con el actor y la hora', async () => {
    const ctx = setup();
    const receipt = { receipt: { id: 'rec-1' } as GoodsReceiptProps, orderVersion: 3 };
    const receiving: GoodsReceiving = { receive: jest.fn().mockResolvedValue(ok(receipt)) };
    const input = {
      supplierGuideSeries: 'T001',
      supplierGuideNumber: '123',
      receivedAt: null,
      notes: null,
      lines: [
        {
          orderLineId: 'l-1',
          quantityReceived: 2,
          quantityRejected: 0,
          rejectionReason: null,
          toStatus: 'available' as const,
        },
      ],
    };
    const result = await new ReceiveGoodsHandler(receiving, ctx.clock).execute(
      new ReceiveGoodsCommand('po-1', 2, input, staff),
    );
    expect(result).toEqual(ok(receipt));
    expect(receiving.receive).toHaveBeenCalledWith({
      orderId: 'po-1',
      expectedVersion: 2,
      receipt: input,
      staff: { userId: staff.userId, name: staff.name },
      now: NOW,
    });
  });

  it('lista y busca órdenes y recepciones', async () => {
    const view = { id: 'po-1' };
    const receipt = { id: 'rec-1' };
    const queries = {
      listOrders: jest.fn().mockResolvedValue({ items: [], total: 0 }),
      listReceipts: jest.fn().mockResolvedValue({ items: [], total: 0 }),
      order: jest.fn().mockImplementation(async (id: string) => (id === 'po-1' ? view : null)),
      receipt: jest.fn().mockImplementation(async (id: string) => (id === 'rec-1' ? receipt : null)),
    } as unknown as PurchasingQueries;
    const orderFilter = { q: null, status: null, supplierId: null, warehouseId: null, page: 1, pageSize: 20 };
    await new ListPurchaseOrdersHandler(queries).execute(new ListPurchaseOrdersQuery(orderFilter));
    expect(queries.listOrders).toHaveBeenCalledWith(orderFilter);
    const receiptFilter = {
      q: null,
      purchaseOrderId: null,
      warehouseId: null,
      from: null,
      to: null,
      page: 1,
      pageSize: 20,
    };
    await new ListGoodsReceiptsHandler(queries).execute(new ListGoodsReceiptsQuery(receiptFilter));
    expect(queries.listReceipts).toHaveBeenCalledWith(receiptFilter);

    const getOrder = new GetPurchaseOrderHandler(queries);
    expect(await getOrder.execute(new GetPurchaseOrderQuery('po-1'))).toEqual(ok(view));
    expect(codeOf(await getOrder.execute(new GetPurchaseOrderQuery('nope')))).toBe(
      'purchasing.order_not_found',
    );
    const getReceipt = new GetGoodsReceiptHandler(queries);
    expect(await getReceipt.execute(new GetGoodsReceiptQuery('rec-1'))).toEqual(ok(receipt));
    expect(codeOf(await getReceipt.execute(new GetGoodsReceiptQuery('nope')))).toBe(
      'purchasing.receipt_not_found',
    );
  });

  it('el reactor registra el error y sigue', async () => {
    const ctx = setup();
    ctx.orders.findById = () => Promise.reject(new Error('BD caída'));
    await expect(reactor(ctx).handle(closed('purchase_order', 'po-1', 'approved'))).resolves.toBeUndefined();
  });
});
