import { type CommandBus, type EventBus } from '@nestjs/cqrs';
import { DomainError, err, FixedClock, type IdGenerator, ok, unwrap } from '@commerce/kernel';
import { orderCancelled, orderPaid } from '../../../../test/support/ecommerce-orders';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import { type AllocateOrderStockCommand } from '../../inventory/application/reservation-commands';
import { type AllocationOutcome } from '../../inventory/domain/repositories';
import { type SalesOrderRepository } from '../domain/repositories';
import { type SalesChannel, type SalesOrder } from '../domain/sales-order';
import { type DispatchedShipment, type SalesFulfillment } from './ports';
import {
  AllocateSalesOrderCommand,
  B2bShipmentDispatched,
  AllocateSalesOrderHandler,
  DispatchSalesOrderCommand,
  DispatchSalesOrderHandler,
  SalesOrderEvents,
} from './sales-commands';

const NOW = new Date('2026-12-18T15:00:00.000Z');
const ORDER = '0193a1b2-c3d4-7e5f-8a6b-000000000a01';
const POLO = '0193a1b2-c3d4-7e5f-8a6b-0000000000c1';
const L1 = '0193a1b2-c3d4-7e5f-8a6b-000000000b01';
const L2 = '0193a1b2-c3d4-7e5f-8a6b-000000000b02';
const STAFF: AuthenticatedStaff = {
  userId: '0193a1b2-c3d4-7e5f-8a6b-0000000000f1',
  email: 'almacen@example.com',
  name: 'Ana Almacén',
  amr: ['pwd'],
  pending: [],
  permissions: ['erp:shipping.write'],
};

class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `id-${this.n}`;
  }
}

class FakeOrders implements SalesOrderRepository {
  readonly stored = new Map<string, SalesOrder>();
  /** Simula que otro proceso creó el pedido entre la búsqueda y la creación. */
  raceWith: SalesOrder | null = null;
  saves = 0;

  async findById(id: string) {
    return this.stored.get(id) ?? null;
  }
  async findByExternal(_channel: SalesChannel, ref: string) {
    return [...this.stored.values()].find((order) => order.snapshot().externalReference === ref) ?? null;
  }
  async create(order: SalesOrder) {
    if (this.raceWith !== null) {
      this.stored.set(this.raceWith.id, this.raceWith);
      return false;
    }
    this.stored.set(order.id, order);
    return true;
  }
  async save(order: SalesOrder) {
    this.saves += 1;
    this.stored.set(order.id, order);
  }
}

class FakeBus {
  readonly commands: AllocateOrderStockCommand[] = [];
  outcome: (command: AllocateOrderStockCommand) => AllocationOutcome = (command) => ({
    allocated: command.lines.map((line) => ({ orderLineId: line.orderLineId, warehouseId: 'w1' })),
    pending: [],
    changed: true,
  });
  async execute(command: AllocateOrderStockCommand) {
    this.commands.push(command);
    return this.outcome(command);
  }
}

const paidEvent = (
  lines = [
    { orderLineId: L1, variantId: POLO, sku: 'POLO-M', quantity: 2 },
    { orderLineId: L2, variantId: POLO, sku: 'POLO-M', quantity: 1 },
  ],
) => orderPaid({ eventId: ORDER, orderId: ORDER, orderNumber: 10004, lines, paidAt: NOW });

function setup() {
  const orders = new FakeOrders();
  const bus = new FakeBus();
  const events = new SalesOrderEvents(orders, bus as unknown as CommandBus, new SequentialIds());
  return { orders, bus, events };
}

describe('SalesOrderEvents', () => {
  it('OrderPaid crea el pedido y lo abastece; repetido no hace nada', async () => {
    const { orders, bus, events } = setup();
    expect(unwrap(await events.handle(paidEvent()))).toBe('applied');
    const [order] = orders.stored.values();
    expect(order?.snapshot()).toMatchObject({
      number: 'WEB-10004',
      status: 'in_fulfillment',
      warehouseId: 'w1',
    });
    expect(bus.commands[0]).toMatchObject({
      orderId: ORDER,
      destinationUbigeo: '150122',
      lines: [
        { orderLineId: L1, salesOrderLineId: 'id-2', variantId: POLO, quantity: 2 },
        { orderLineId: L2, salesOrderLineId: 'id-3', variantId: POLO, quantity: 1 },
      ],
    });
    expect(unwrap(await events.handle(paidEvent()))).toBe('duplicate');
    expect(bus.commands).toHaveLength(1);
  });

  it('sin stock deja líneas pendientes y las reintenta con el siguiente OrderPaid', async () => {
    const { orders, bus, events } = setup();
    bus.outcome = () => ({ allocated: [], pending: [L1, L2], changed: false });
    expect(unwrap(await events.handle(paidEvent()))).toBe('applied');
    const [order] = orders.stored.values();
    expect(order?.status).toBe('approved');
    // Inventario informa algo asignado en otra llamada (p. ej. tras una carrera).
    bus.outcome = () => ({ allocated: [], pending: [L1, L2], changed: true });
    expect(unwrap(await events.handle(paidEvent()))).toBe('applied');
    bus.outcome = () => ({
      allocated: [{ orderLineId: L1, warehouseId: 'w1' }],
      pending: [L2],
      changed: true,
    });
    expect(unwrap(await events.handle(paidEvent()))).toBe('applied');
    expect(order?.pendingAllocation()).toHaveLength(1);
    expect(orders.saves).toBe(1);
  });

  it('si otro proceso creó el pedido a la vez, usa ese', async () => {
    const { orders, events } = setup();
    const first = setup();
    await first.events.handle(paidEvent());
    const [existing] = first.orders.stored.values();
    orders.raceWith = existing ?? null;
    expect(unwrap(await events.handle(paidEvent()))).toBe('duplicate');
    orders.raceWith = null;
    const lost = new FakeOrders();
    lost.raceWith = { id: 'otro', snapshot: () => ({ externalReference: 'otro' }) } as unknown as SalesOrder;
    const broken = new SalesOrderEvents(lost, new FakeBus() as unknown as CommandBus, new SequentialIds());
    await expect(broken.handle(paidEvent())).rejects.toThrow(/No se encontró/);
  });

  it('rechaza un pago con líneas sin SKU del ERP', async () => {
    const { events } = setup();
    const result = await events.handle(
      paidEvent([{ orderLineId: L1, variantId: null, sku: 'X', quantity: 1 }] as never),
    );
    expect(!result.ok && result.error.code).toBe('sales.variant_missing');
  });

  it('OrderCancelled anula; sin pedido reintenta si estaba pagado; despachado se rechaza', async () => {
    const { orders, events } = setup();
    const cancel = (wasPaid = true) =>
      orderCancelled({ eventId: L1, orderId: ORDER, orderNumber: 10004, wasPaid, reason: 'Sin stock' });
    const early = await events.handle(cancel());
    expect(!early.ok && early.error.code).toBe('sales.order_not_received');
    expect(unwrap(await events.handle(cancel(false)))).toBe('stale');

    await events.handle(paidEvent());
    expect(unwrap(await events.handle(cancel()))).toBe('applied');
    const [order] = orders.stored.values();
    expect(order?.snapshot()).toMatchObject({ status: 'cancelled', cancelReason: 'Sin stock' });
    expect(unwrap(await events.handle(cancel()))).toBe('duplicate');

    const shipped = setup();
    await shipped.events.handle(paidEvent());
    const [paid] = shipped.orders.stored.values();
    paid?.markDispatched(new Map([['id-2', 100]]));
    const refused = await shipped.events.handle(cancel());
    expect(!refused.ok && refused.error.code).toBe('sales.order_already_shipped');

    const other = await events.handle({ eventType: 'ProductCreated', payload: {} } as never);
    expect(!other.ok && other.error.code).toBe('integration.unsupported_event');
  });
});

describe('Comandos de ventas', () => {
  it('reintenta la asignación a mano; anulado o inexistente, no', async () => {
    const { orders, bus, events } = setup();
    bus.outcome = () => ({ allocated: [], pending: [L1, L2], changed: false });
    await events.handle(paidEvent());
    const [order] = orders.stored.values();
    const handler = new AllocateSalesOrderHandler(orders, bus as unknown as CommandBus);
    expect(unwrap(await handler.execute(new AllocateSalesOrderCommand(order?.id ?? '')))).toEqual({
      pendingLines: 2,
      status: 'approved',
      version: 0,
    });
    bus.outcome = (command) => ({
      allocated: command.lines.map((line) => ({ orderLineId: line.orderLineId, warehouseId: 'w1' })),
      pending: [],
      changed: true,
    });
    expect(unwrap(await handler.execute(new AllocateSalesOrderCommand(order?.id ?? '')))).toEqual({
      pendingLines: 0,
      status: 'in_fulfillment',
      version: 1,
    });
    const missing = await handler.execute(new AllocateSalesOrderCommand('nada'));
    expect(!missing.ok && missing.error.code).toBe('sales.order_not_found');
    unwrap(order!.cancel('x', NOW));
    const cancelled = await handler.execute(new AllocateSalesOrderCommand(order?.id ?? ''));
    expect(!cancelled.ok && cancelled.error.code).toBe('sales.order_cancelled');
  });

  it('despacha con el personal, la hora y la guía limpia', async () => {
    const calls: Parameters<SalesFulfillment['dispatch']>[0][] = [];
    const shipment: DispatchedShipment = {
      shipmentId: 's',
      channel: 'ecommerce',
      number: 'WEB-10004-1',
      warehouseId: 'w1',
      inventoryDocumentId: 'd',
      inventoryDocumentNumber: 'INV-000001',
      lines: [],
      carrierCode: null,
      trackingNumber: 'GUIA-1',
      trackingUrl: null,
      shipmentVersion: 0,
      orderStatus: 'shipped',
      orderVersion: 2,
    };
    const fulfillment: SalesFulfillment = {
      dispatch: async (input) => {
        calls.push(input);
        return input.warehouseId === 'bad'
          ? err(DomainError.businessRule('sales.nothing_to_dispatch', 'Nada'))
          : ok(shipment);
      },
    };
    const published: unknown[] = [];
    const events = { publish: (event: unknown) => published.push(event) } as unknown as EventBus;
    const handler = new DispatchSalesOrderHandler(fulfillment, new FixedClock(NOW), events);
    expect(
      unwrap(await handler.execute(new DispatchSalesOrderCommand('o', 1, null, '  GUIA-1 ', STAFF))),
    ).toBe(shipment);
    expect(published).toEqual([]);
    const b2b = { ...shipment, channel: 'b2b' as const, shipmentId: 's2' };
    const b2bHandler = new DispatchSalesOrderHandler(
      { dispatch: async () => ok(b2b) },
      new FixedClock(NOW),
      events,
    );
    unwrap(await b2bHandler.execute(new DispatchSalesOrderCommand('o', 1, null, null, STAFF)));
    expect(published).toEqual([new B2bShipmentDispatched('s2')]);
    await handler.execute(new DispatchSalesOrderCommand('o', 1, 'bad', '   ', STAFF));
    await handler.execute(
      new DispatchSalesOrderCommand('o', 1, null, null, STAFF, 'c1', ' https://t.example/1 '),
    );
    expect(calls.map((call) => call.trackingNumber)).toEqual(['GUIA-1', null, null]);
    expect(calls.map((call) => [call.carrierId, call.trackingUrl])).toEqual([
      [null, null],
      [null, null],
      ['c1', 'https://t.example/1'],
    ]);
    expect(calls[0]).toMatchObject({
      orderId: 'o',
      expectedVersion: 1,
      staff: { userId: STAFF.userId, name: 'Ana Almacén' },
      now: NOW,
    });
  });
});
