import { type CommandBus } from '@nestjs/cqrs';
import { createIntegrationEvent, orderCancelledV1 } from '@commerce/contracts';
import {
  ConcurrencyConflictError,
  DomainError,
  err,
  FixedClock,
  type IdGenerator,
  ok,
  type Result,
  unwrap,
} from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  ApprovalRequestClosed,
  type RequestApprovalCommand,
} from '../../approvals/application/approval-commands';
import { InventoryDocument, type StaffRef } from '../domain/inventory-document';
import { balanceKey, planPosting } from '../domain/posting';
import {
  type AllocationOutcome,
  type ConfirmOutcome,
  type InventoryDocumentRepository,
  type ReservationStore,
  type ReserveOutcome,
  type StockLedger,
  type WarehouseInfo,
  type WarehouseRepository,
} from '../domain/repositories';
import { type RequestedLine } from '../domain/reservations';
import { type NewWarehouse, type WarehouseSettings } from '../domain/warehouse';
import { stockUpdatedOutbox } from './integration-events';
import { INVENTORY_READ_MODEL } from './queries';
import {
  AddLocationCommand,
  AddLocationHandler,
  CreateInventoryDocumentCommand,
  CreateInventoryDocumentHandler,
  type CreateDocumentRequest,
  CreateWarehouseCommand,
  CreateWarehouseHandler,
  InventoryApprovalReactor,
  UpdateWarehouseCommand,
  UpdateWarehouseHandler,
} from './inventory-commands';
import {
  ExpireReservationsCommand,
  ExpireReservationsHandler,
  InventoryOrderEvents,
  ReserveStockCommand,
  ReserveStockHandler,
  AllocateOrderStockCommand,
  AllocateOrderStockHandler,
} from './reservation-commands';
import { orderPaid } from '../../../../test/support/ecommerce-orders';

const NOW = new Date('2026-12-18T15:00:00Z');
const WAREHOUSE = 'b0000000-0000-7000-8000-000000000001';
const GENERAL = 'b0000000-0000-7000-8000-000000000002';
const QUARANTINE = 'b0000000-0000-7000-8000-000000000003';
const SKU_A = 'c0000000-0000-7000-8000-00000000000a';
const SKU_B = 'c0000000-0000-7000-8000-00000000000b';
const ORDER = 'd0000000-0000-7000-8000-000000000001';
const LINE_1 = 'd0000000-0000-7000-8000-000000000011';

const staff: AuthenticatedStaff = {
  userId: 'a0000000-0000-7000-8000-000000000001',
  email: 'almacen@example.com',
  name: 'Ana Almacén',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:inventory.adjust', 'erp:inventory.move'],
};
const manager: StaffRef = { userId: 'a0000000-0000-7000-8000-000000000002', name: 'Mario Manager' };

class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `0193a1b2-c3d4-7e5f-8a6b-${String(this.n).padStart(12, '0')}`;
  }
}

class InMemoryWarehouses implements WarehouseRepository {
  readonly rows = new Map<string, WarehouseInfo>([
    [
      WAREHOUSE,
      {
        id: WAREHOUSE,
        code: 'ALM01',
        isActive: true,
        defaultLocationId: GENERAL,
        locationIds: [GENERAL, QUARANTINE],
      },
    ],
  ]);
  readonly updates: WarehouseSettings[] = [];
  readonly locations: string[] = [];
  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }
  async create(id: string, input: NewWarehouse, locationIds: { general: string; quarantine: string }) {
    if ([...this.rows.values()].some((row) => row.code === input.code)) {
      return err(DomainError.conflict('inventory.warehouse_code_taken', 'Código repetido'));
    }
    this.rows.set(id, {
      id,
      code: input.code,
      isActive: input.isActive,
      defaultLocationId: locationIds.general,
      locationIds: [locationIds.general, locationIds.quarantine],
    });
    return ok(undefined);
  }
  async update(_id: string, settings: WarehouseSettings) {
    this.updates.push(settings);
  }
  async addLocation(input: { id: string; code: string }) {
    if (this.locations.includes(input.code)) {
      return err(DomainError.conflict('inventory.location_code_taken', 'Repetida'));
    }
    this.locations.push(input.code);
    return ok(undefined);
  }
}

/** Documentos, saldos y valorización en memoria, con el mismo plan del dominio que usa Prisma. */
class InMemoryStock implements InventoryDocumentRepository, StockLedger {
  readonly documents = new Map<string, InventoryDocument>();
  readonly balances = new Map<string, number>();
  readonly valuations = new Map<string, { quantity: number; valueCents: number }>();
  readonly moved = new Set<string>();
  variants = new Set([SKU_A, SKU_B]);
  private seq = 0;

  async nextNumber() {
    this.seq += 1;
    return `INV-${String(this.seq).padStart(6, '0')}`;
  }
  async findById(id: string) {
    const doc = this.documents.get(id);
    return doc === undefined ? null : InventoryDocument.rehydrate(doc.snapshot());
  }
  async variantsWithMovements(warehouseId: string, variantIds: readonly string[]) {
    return variantIds.filter((id) => this.moved.has(`${warehouseId}|${id}`));
  }
  async existingVariants(variantIds: readonly string[]) {
    return variantIds.filter((id) => this.variants.has(id));
  }
  async averageCosts(variantIds: readonly string[]) {
    return new Map(
      variantIds.map((id) => {
        const v = this.valuations.get(id);
        return [id, v === undefined || v.quantity === 0 ? null : v.valueCents / v.quantity] as const;
      }),
    );
  }
  async save(document: InventoryDocument, expectedVersion: number | null) {
    const current = this.documents.get(document.id);
    if (expectedVersion === null ? current !== undefined : current?.version !== expectedVersion) {
      throw new ConcurrencyConflictError('InventoryDocument', document.id);
    }
    this.documents.set(document.id, InventoryDocument.rehydrate(document.snapshot()));
  }
  async post(document: InventoryDocument, expectedVersion: number | null, postedBy: StaffRef, now: Date) {
    const plan = planPosting(document.snapshot(), {
      valuation: (variantId) => this.valuations.get(variantId) ?? { quantity: 0, valueCents: 0 },
      balance: (key) => this.balances.get(balanceKey(key)) ?? 0,
    });
    if (!plan.ok) return plan;
    const posted = document.markPosted(postedBy, now);
    if (!posted.ok) return posted;
    await this.save(document, expectedVersion);
    for (const balance of plan.value.balances.values())
      this.balances.set(balanceKey(balance), balance.quantity);
    for (const [variantId, valuation] of plan.value.valuations) this.valuations.set(variantId, valuation);
    for (const line of document.snapshot().lines)
      this.moved.add(`${document.snapshot().warehouseId}|${line.variantId}`);
    return ok(undefined);
  }
  available(variantId: string, locationId = GENERAL) {
    return this.balances.get(balanceKey({ variantId, locationId, status: 'available' })) ?? 0;
  }
}

function approvalsBus(status: 'pending' | 'approved' | 'error') {
  const calls: RequestApprovalCommand[] = [];
  const bus = {
    execute: async (command: RequestApprovalCommand) => {
      calls.push(command);
      if (status === 'error')
        return err(DomainError.conflict('approvals.already_pending', 'Ya hay una pendiente'));
      return ok({ id: 'e0000000-0000-7000-8000-000000000001', status, version: 0 });
    },
  } as unknown as CommandBus;
  return { bus, calls };
}

function setup(approval: 'pending' | 'approved' | 'error' = 'pending') {
  const warehouses = new InMemoryWarehouses();
  const stock = new InMemoryStock();
  const clock = new FixedClock(NOW);
  const ids = new SequentialIds();
  const { bus, calls } = approvalsBus(approval);
  const create = new CreateInventoryDocumentHandler(warehouses, stock, stock, clock, ids, bus);
  const reactor = new InventoryApprovalReactor(stock, stock, clock);
  const run = async (
    request: Partial<CreateDocumentRequest> & Pick<CreateDocumentRequest, 'type' | 'lines'>,
  ) =>
    create.execute(
      new CreateInventoryDocumentCommand(
        { warehouseId: WAREHOUSE, reason: null, reference: null, occurredAt: null, ...request },
        staff,
      ),
    );
  return { warehouses, stock, create, reactor, run, calls, ids };
}

const line = (variantId: string, quantity: number, extra: Record<string, unknown> = {}) => ({
  variantId,
  locationId: null,
  quantity,
  direction: null,
  fromStatus: null,
  toStatus: null,
  unitCostCents: null,
  ...extra,
});

const closed = (
  documentId: string,
  outcome: 'approved' | 'rejected' | 'cancelled',
  automatic = false,
  comment: string | null = null,
) =>
  new ApprovalRequestClosed(
    'e0000000-0000-7000-8000-000000000001',
    'erp',
    'inventory_adjustment',
    documentId,
    1,
    outcome,
    automatic,
    outcome === 'cancelled' ? null : manager,
    comment,
  );

describe('Documentos de inventario', () => {
  it('el saldo inicial se contabiliza al instante en la ubicación GENERAL con su costo', async () => {
    const { run, stock } = setup();
    const ref = unwrap(
      await run({ type: 'initial_balance', lines: [line(SKU_A, 10, { unitCostCents: 2_500 })] }),
    );
    expect(ref).toMatchObject({ number: 'INV-000001', status: 'posted', approvalRequestId: null });
    expect(stock.available(SKU_A)).toBe(10);
    expect(stock.valuations.get(SKU_A)).toEqual({ quantity: 10, valueCents: 25_000 });
  });

  it('no repite el saldo inicial de un SKU que ya tiene movimientos en el almacén', async () => {
    const { run } = setup();
    unwrap(await run({ type: 'initial_balance', lines: [line(SKU_A, 10, { unitCostCents: 2_500 })] }));
    const again = await run({ type: 'initial_balance', lines: [line(SKU_A, 5, { unitCostCents: 2_500 })] });
    expect(!again.ok && again.error.code).toBe('inventory.initial_balance_exists');
  });

  it('valida almacén, ubicación y SKUs antes de crear', async () => {
    const { run, warehouses } = setup();
    const unknownWarehouse = await run({
      type: 'initial_balance',
      warehouseId: SKU_B,
      lines: [line(SKU_A, 1)],
    });
    expect(!unknownWarehouse.ok && unknownWarehouse.error.code).toBe('inventory.warehouse_not_found');
    const foreignLocation = await run({
      type: 'initial_balance',
      lines: [line(SKU_A, 1, { locationId: SKU_B })],
    });
    expect(!foreignLocation.ok && foreignLocation.error.code).toBe('inventory.location_not_in_warehouse');
    const unknownSku = await run({ type: 'initial_balance', lines: [line(ORDER, 1, { unitCostCents: 1 })] });
    expect(!unknownSku.ok && unknownSku.error.details).toEqual({ variantIds: [ORDER] });
    const invalid = await run({ type: 'initial_balance', lines: [line(SKU_A, 1)] });
    expect(!invalid.ok && invalid.error.code).toBe('inventory.cost_required');
    warehouses.rows.set(WAREHOUSE, { ...warehouses.rows.get(WAREHOUSE)!, isActive: false });
    const inactive = await run({ type: 'initial_balance', lines: [line(SKU_A, 1)] });
    expect(!inactive.ok && inactive.error.code).toBe('inventory.warehouse_inactive');
  });

  it('un ajuste pide aprobación con su valor estimado y queda pendiente', async () => {
    const { run, stock, calls } = setup();
    unwrap(
      await run({
        type: 'initial_balance',
        reference: 'Apertura',
        lines: [line(SKU_A, 10, { unitCostCents: 2_500 })],
      }),
    );
    const ref = unwrap(
      await run({
        type: 'shrinkage',
        reason: 'Producto vencido',
        reference: 'Acta 12',
        lines: [line(SKU_A, 2)],
      }),
    );
    expect(ref.status).toBe('pending_approval');
    expect(ref.approvalRequestId).toBe('e0000000-0000-7000-8000-000000000001');
    const request = calls[0]!.input;
    expect(request).toMatchObject({
      documentType: 'inventory_adjustment',
      documentVersion: 0,
      amountCents: 5_000,
      currency: 'PEN',
    });
    expect(request.title).toBe('Merma INV-000002 — ALM01');
    expect(request.summary).toContainEqual({ label: 'Valor estimado', value: 'S/ 50.00' });
    expect(request.summary).toContainEqual({ label: 'Referencia', value: 'Acta 12' });
    expect(stock.available(SKU_A)).toBe(10);
    expect(stock.documents.get(ref.id)?.version).toBe(1);
  });

  it('al aprobarse el ajuste se contabiliza; las aprobaciones automáticas o de otros documentos se ignoran', async () => {
    const { run, stock, reactor } = setup();
    unwrap(await run({ type: 'initial_balance', lines: [line(SKU_A, 10, { unitCostCents: 2_500 })] }));
    const ref = unwrap(await run({ type: 'damage', reason: 'Caja aplastada', lines: [line(SKU_A, 3)] }));
    await reactor.handle(closed(ref.id, 'approved', true));
    await reactor.handle(
      new ApprovalRequestClosed(
        'x',
        'ecommerce',
        'inventory_adjustment',
        ref.id,
        1,
        'approved',
        false,
        manager,
        null,
      ),
    );
    await reactor.handle(
      new ApprovalRequestClosed('x', 'erp', 'purchase_order', ref.id, 1, 'approved', false, manager, null),
    );
    expect(stock.available(SKU_A)).toBe(10);
    await reactor.handle(closed(ref.id, 'approved'));
    expect(stock.available(SKU_A)).toBe(7);
    expect(stock.documents.get(ref.id)?.snapshot()).toMatchObject({ status: 'posted', postedBy: manager });
    await reactor.handle(closed(ref.id, 'approved'));
    expect(stock.available(SKU_A)).toBe(7);
  });

  it('una aprobación de otra solicitud del mismo documento no lo toca', async () => {
    const { run, stock, reactor } = setup();
    unwrap(await run({ type: 'initial_balance', lines: [line(SKU_A, 10, { unitCostCents: 2_500 })] }));
    const ref = unwrap(await run({ type: 'theft', reason: 'Faltante en vitrina', lines: [line(SKU_A, 1)] }));
    await reactor.handle(
      new ApprovalRequestClosed(
        'otra',
        'erp',
        'inventory_adjustment',
        ref.id,
        1,
        'approved',
        false,
        manager,
        null,
      ),
    );
    await reactor.handle(closed(SKU_B, 'approved'));
    expect(stock.documents.get(ref.id)?.status).toBe('pending_approval');
  });

  it('si al aprobarse ya no hay stock, el ajuste se anula con el motivo', async () => {
    const { run, stock, reactor } = setup();
    unwrap(await run({ type: 'initial_balance', lines: [line(SKU_A, 2, { unitCostCents: 2_500 })] }));
    const ref = unwrap(
      await run({ type: 'internal_consumption', reason: 'Uso en oficina', lines: [line(SKU_A, 5)] }),
    );
    await reactor.handle(closed(ref.id, 'approved'));
    const snapshot = stock.documents.get(ref.id)!.snapshot();
    expect(snapshot.status).toBe('cancelled');
    expect(snapshot.cancelReason).toMatch(/^Aprobado, pero no se pudo contabilizar/);
  });

  it('rechazado o retirado, el ajuste se anula sin mover stock', async () => {
    const { run, stock, reactor } = setup();
    unwrap(await run({ type: 'initial_balance', lines: [line(SKU_A, 10, { unitCostCents: 2_500 })] }));
    const rejected = unwrap(
      await run({ type: 'shrinkage', reason: 'Merma de prueba', lines: [line(SKU_A, 1)] }),
    );
    await reactor.handle(closed(rejected.id, 'rejected', false, 'Falta el acta'));
    expect(stock.documents.get(rejected.id)?.snapshot().cancelReason).toBe('Rechazado: Falta el acta');
    const withdrawn = unwrap(
      await run({ type: 'shrinkage', reason: 'Merma de prueba', lines: [line(SKU_A, 1)] }),
    );
    await reactor.handle(closed(withdrawn.id, 'cancelled'));
    expect(stock.documents.get(withdrawn.id)?.snapshot().cancelReason).toBe('Solicitud retirada');
    expect(stock.available(SKU_A)).toBe(10);
  });

  it('el reactor registra el error sin romper el bus de eventos', async () => {
    const { reactor, stock } = setup();
    stock.findById = async () => {
      throw new Error('BD caída');
    };
    await expect(reactor.handle(closed(SKU_A, 'approved'))).resolves.toBeUndefined();
  });

  it('sin política aplicable el ajuste se aprueba solo y se contabiliza al momento', async () => {
    const { run, stock } = setup('approved');
    unwrap(await run({ type: 'initial_balance', lines: [line(SKU_A, 10, { unitCostCents: 2_500 })] }));
    const ref = unwrap(
      await run({
        type: 'count_adjustment',
        reason: 'Conteo cíclico',
        lines: [line(SKU_A, 2, { direction: 'in' })],
      }),
    );
    expect(ref.status).toBe('posted');
    expect(stock.available(SKU_A)).toBe(12);
    expect(stock.valuations.get(SKU_A)).toEqual({ quantity: 12, valueCents: 30_000 });
  });

  it('aprobado solo pero sin stock: se anula y devuelve el error', async () => {
    const { run, stock } = setup('approved');
    const result = await run({ type: 'shrinkage', reason: 'Merma sin stock', lines: [line(SKU_A, 1)] });
    expect(!result.ok && result.error.code).toBe('inventory.insufficient_stock');
    const [doc] = [...stock.documents.values()];
    expect(doc?.snapshot()).toMatchObject({ status: 'cancelled', version: 1 });
  });

  it('si no se puede pedir la aprobación, el documento queda anulado', async () => {
    const { run, stock } = setup('error');
    const result = await run({ type: 'shrinkage', reason: 'Merma de prueba', lines: [line(SKU_A, 1)] });
    expect(!result.ok && result.error.code).toBe('approvals.already_pending');
    expect([...stock.documents.values()][0]?.snapshot().cancelReason).toMatch(
      /^No se pudo pedir la aprobación/,
    );
  });

  it('el cambio de estado mueve stock a cuarentena sin aprobación', async () => {
    const { run, stock } = setup();
    unwrap(await run({ type: 'initial_balance', lines: [line(SKU_B, 4, { unitCostCents: 1_000 })] }));
    const ref = unwrap(
      await run({
        type: 'status_change',
        reason: 'Revisión de calidad',
        lines: [line(SKU_B, 1, { fromStatus: 'available', toStatus: 'quarantine' })],
      }),
    );
    expect(ref.status).toBe('posted');
    expect(stock.available(SKU_B)).toBe(3);
    expect(
      stock.balances.get(balanceKey({ variantId: SKU_B, locationId: GENERAL, status: 'quarantine' })),
    ).toBe(1);
  });
});

describe('Almacenes', () => {
  it('crea, valida y evita códigos repetidos', async () => {
    const warehouses = new InMemoryWarehouses();
    const handler = new CreateWarehouseHandler(warehouses, new SequentialIds());
    const input: NewWarehouse = {
      code: 'tda01',
      name: 'Tienda Miraflores',
      kind: 'store',
      ubigeoCode: '150122',
      address: 'Av. Larco 123',
      sellsOnline: true,
      onlineBufferUnits: 1,
      priority: 50,
      isActive: true,
    };
    const created = unwrap(await handler.execute(new CreateWarehouseCommand(input)));
    expect(warehouses.rows.get(created.id)?.code).toBe('TDA01');
    const again = await handler.execute(new CreateWarehouseCommand(input));
    expect(!again.ok && again.error.code).toBe('inventory.warehouse_code_taken');
    const invalid = await handler.execute(new CreateWarehouseCommand({ ...input, name: ' ' }));
    expect(!invalid.ok && invalid.error.code).toBe('inventory.invalid_name');
  });

  it('actualiza la configuración de un almacén existente', async () => {
    const warehouses = new InMemoryWarehouses();
    const handler = new UpdateWarehouseHandler(warehouses, new FixedClock(NOW));
    const settings: WarehouseSettings = {
      name: 'Principal',
      ubigeoCode: null,
      address: null,
      sellsOnline: false,
      onlineBufferUnits: 0,
      priority: 100,
      isActive: true,
    };
    unwrap(await handler.execute(new UpdateWarehouseCommand(WAREHOUSE, settings)));
    expect(warehouses.updates).toHaveLength(1);
    const missing = await handler.execute(new UpdateWarehouseCommand(SKU_A, settings));
    expect(!missing.ok && missing.error.code).toBe('inventory.warehouse_not_found');
    const invalid = await handler.execute(
      new UpdateWarehouseCommand(WAREHOUSE, { ...settings, onlineBufferUnits: -1 }),
    );
    expect(!invalid.ok && invalid.error.code).toBe('inventory.invalid_buffer');
  });

  it('agrega ubicaciones con código normalizado', async () => {
    const warehouses = new InMemoryWarehouses();
    const handler = new AddLocationHandler(warehouses, new SequentialIds());
    unwrap(await handler.execute(new AddLocationCommand(WAREHOUSE, 'a-01', '  ', 'storage')));
    expect(warehouses.locations).toEqual(['A-01']);
    const repeated = await handler.execute(new AddLocationCommand(WAREHOUSE, 'A-01', 'Rack', 'storage'));
    expect(!repeated.ok && repeated.error.code).toBe('inventory.location_code_taken');
    const badCode = await handler.execute(new AddLocationCommand(WAREHOUSE, 'a b', null, 'storage'));
    expect(!badCode.ok && badCode.error.code).toBe('inventory.invalid_code');
    const longName = await handler.execute(
      new AddLocationCommand(WAREHOUSE, 'B', 'x'.repeat(121), 'storage'),
    );
    expect(!longName.ok && longName.error.code).toBe('inventory.invalid_name');
    const missing = await handler.execute(new AddLocationCommand(SKU_A, 'B', null, 'storage'));
    expect(!missing.ok && missing.error.code).toBe('inventory.warehouse_not_found');
  });
});

class FakeReservations implements ReservationStore {
  reserveResult: Result<ReserveOutcome, DomainError> = ok({
    kind: 'reserved',
    expiresAt: new Date(NOW.getTime() + 15 * 60_000),
    lines: [
      {
        id: 'f0000000-0000-7000-8000-000000000001',
        orderLineId: LINE_1,
        variantId: SKU_A,
        quantity: 2,
        status: 'soft',
        expiresAt: null,
        warehouseId: null,
      },
    ],
  });
  allocateResult: AllocationOutcome = {
    allocated: [{ orderLineId: LINE_1, warehouseId: WAREHOUSE }],
    pending: [],
    changed: true,
  };
  confirmResult: ConfirmOutcome = { kind: 'confirmed', shortages: [] };
  released = true;
  readonly calls: string[] = [];
  async reserve(input: { orderId: string; lines: readonly RequestedLine[] }) {
    this.calls.push(`reserve:${input.orderId}`);
    return this.reserveResult;
  }
  async confirm(orderId: string) {
    this.calls.push(`confirm:${orderId}`);
    return this.confirmResult;
  }
  async release(orderId: string) {
    this.calls.push(`release:${orderId}`);
    return this.released;
  }
  async expireDue(_now: Date, limit: number) {
    this.calls.push(`expire:${limit}`);
    return 3;
  }
  async allocate(input: { orderId: string; destinationUbigeo: string | null }) {
    this.calls.push(`allocate:${input.orderId}:${input.destinationUbigeo}`);
    return this.allocateResult;
  }
}

describe('Reservas de stock', () => {
  it('asigna a almacén las líneas de un pedido pagado; sin líneas no hace nada', async () => {
    const store = new FakeReservations();
    const handler = new AllocateOrderStockHandler(store, new FixedClock(NOW));
    expect(await handler.execute(new AllocateOrderStockCommand(ORDER, [], '150122'))).toEqual({
      allocated: [],
      pending: [],
      changed: false,
    });
    expect(store.calls).toEqual([]);
    const outcome = await handler.execute(
      new AllocateOrderStockCommand(
        ORDER,
        [{ orderLineId: LINE_1, salesOrderLineId: LINE_1, variantId: SKU_A, quantity: 2 }],
        '150122',
      ),
    );
    expect(outcome).toEqual(store.allocateResult);
    expect(store.calls).toEqual([`allocate:${ORDER}:150122`]);
  });

  const request = {
    orderId: ORDER,
    channel: 'ecommerce' as const,
    lines: [{ orderLineId: LINE_1, variantId: SKU_A, quantity: 2 }],
  };

  it('responde reservado con el id por línea, o la falta de stock', async () => {
    const store = new FakeReservations();
    const handler = new ReserveStockHandler(store, new FixedClock(NOW));
    expect(unwrap(await handler.execute(new ReserveStockCommand(request)))).toEqual({
      status: 'reserved',
      expiresAt: '2026-12-18T15:15:00.000Z',
      reservations: [{ orderLineId: LINE_1, reservationId: 'f0000000-0000-7000-8000-000000000001' }],
    });
    store.reserveResult = ok({
      kind: 'insufficient_stock',
      lines: [{ variantId: SKU_A, requested: 2, available: 1 }],
    });
    expect(unwrap(await handler.execute(new ReserveStockCommand(request)))).toEqual({
      status: 'insufficient_stock',
      lines: [{ variantId: SKU_A, requested: 2, available: 1 }],
    });
    store.reserveResult = err(DomainError.conflict('inventory.reservation_mismatch', 'Otra cantidad'));
    const mismatch = await handler.execute(new ReserveStockCommand(request));
    expect(!mismatch.ok && mismatch.error.code).toBe('inventory.reservation_mismatch');
    store.reserveResult = ok({ kind: 'reserved', expiresAt: NOW, lines: [] });
    await expect(handler.execute(new ReserveStockCommand(request))).rejects.toThrow('Falta la reserva');
  });

  it('el Cron vence las reservas en lotes', async () => {
    const store = new FakeReservations();
    const handler = new ExpireReservationsHandler(store, new FixedClock(NOW));
    expect(await handler.execute(new ExpireReservationsCommand())).toEqual({ expired: 3 });
    expect(store.calls).toEqual(['expire:500']);
  });

  it('OrderPaid confirma y OrderCancelled libera; repetidos son duplicados', async () => {
    const store = new FakeReservations();
    const events = new InventoryOrderEvents(store, new FixedClock(NOW));
    const paid = orderPaid({
      eventId: 'e1000000-0000-7000-8000-000000000001',
      orderId: ORDER,
      orderNumber: 1001,
      paidAt: NOW,
      lines: [{ orderLineId: LINE_1, variantId: SKU_A, sku: 'POLO-M', quantity: 2 }],
    });
    expect(unwrap(await events.handle(paid))).toBe('applied');
    store.confirmResult = { kind: 'confirmed', shortages: [{ variantId: SKU_A, quantity: 2 }] };
    expect(unwrap(await events.handle(paid))).toBe('applied');
    store.confirmResult = { kind: 'nothing_to_do' };
    expect(unwrap(await events.handle(paid))).toBe('duplicate');

    const cancelled = createIntegrationEvent(
      orderCancelledV1,
      { eventId: 'e1000000-0000-7000-8000-000000000002', occurredAt: NOW },
      {
        orderId: ORDER,
        orderNumber: 1001,
        reason: 'Cliente desistió',
        cancelledBy: 'customer',
        cancelledAt: NOW.toISOString(),
        wasPaid: false,
      },
    );
    expect(unwrap(await events.handle(cancelled))).toBe('applied');
    store.released = false;
    expect(unwrap(await events.handle(cancelled))).toBe('duplicate');

    const other = { eventType: 'ProductCreated', payload: {} } as never;
    const unsupported = await events.handle(other);
    expect(!unsupported.ok && unsupported.error.code).toBe('integration.unsupported_event');
  });
});

describe('StockUpdated', () => {
  it('el modelo de lectura se inyecta por token', () => {
    expect(typeof INVENTORY_READ_MODEL).toBe('symbol');
  });

  it('agrupa los cambios en lotes de 200 con el estado online', () => {
    const ids = new SequentialIds();
    const changes = Array.from({ length: 201 }, (_, i) => ({
      variantId: `c0000000-0000-7000-8000-${String(i).padStart(12, '0')}`,
      sellable: i === 0 ? 0 : 10,
      version: i + 1,
    }));
    const records = stockUpdatedOutbox(changes, ids, NOW);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      eventType: 'StockUpdated',
      aggregateType: 'StockSummary',
      aggregateId: 'batch',
    });
    expect(records[1]?.aggregateId).toBe(changes[200]?.variantId);
    const items = (records[0]?.payload as { items: { status: string }[] }).items;
    expect(items[0]?.status).toBe('out_of_stock');
    expect(items[1]?.status).toBe('in_stock');
  });
});
