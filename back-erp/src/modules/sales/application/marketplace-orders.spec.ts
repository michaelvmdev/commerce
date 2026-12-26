import { type CommandBus } from '@nestjs/cqrs';
import { FixedClock, type IdGenerator } from '@commerce/kernel';

import { type AllocateOrderStockCommand } from '../../inventory/application/reservation-commands';
import { type SalesOrderRepository } from '../domain/repositories';
import { type MarketplaceOrderInput, SalesOrder, type SalesChannel } from '../domain/sales-order';
import {
  CancelMarketplaceSalesOrderCommand,
  CancelMarketplaceSalesOrderHandler,
  CreateMarketplaceSalesOrderCommand,
  CreateMarketplaceSalesOrderHandler,
} from './marketplace-orders';

const NOW = new Date('2026-12-26T15:00:00.000Z');
const POLO = '0193a1b2-c3d4-7e5f-8a6b-0000000000c1';

class SequentialIds implements IdGenerator {
  private n = 0;
  next(): string {
    this.n += 1;
    return `id-${this.n}`;
  }
}

class FakeOrders implements SalesOrderRepository {
  readonly stored = new Map<string, SalesOrder>();
  raceWith: SalesOrder | null = null;
  loseRace = false;
  saves = 0;

  async findById(id: string) {
    return this.stored.get(id) ?? null;
  }
  async findByExternal(_channel: SalesChannel, ref: string) {
    return [...this.stored.values()].find((order) => order.snapshot().externalReference === ref) ?? null;
  }
  async create(order: SalesOrder) {
    if (this.loseRace) return false;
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
  readonly commands: unknown[] = [];
  pendingAll = false;
  async execute(command: { constructor: { name: string } }) {
    this.commands.push(command);
    if (command.constructor.name === 'AllocateOrderStockCommand') {
      const allocate = command as unknown as AllocateOrderStockCommand;
      return this.pendingAll
        ? { allocated: [], pending: allocate.lines.map((l) => l.orderLineId), changed: false }
        : {
            allocated: allocate.lines.map((line) => ({ orderLineId: line.orderLineId, warehouseId: 'w1' })),
            pending: [],
            changed: true,
          };
    }
    return { released: 1 };
  }
}

function input(overrides: Partial<MarketplaceOrderInput> = {}): MarketplaceOrderInput {
  return {
    number: 'MKT-000001',
    accountCode: 'FAL',
    externalOrderId: 'FAL-1',
    currency: 'PEN',
    invoiceKind: 'boleta',
    buyer: {
      documentType: 'dni',
      documentNumber: '12345678',
      name: 'Ana Pérez',
      email: 'ana@example.com',
      phone: '999888777',
      fiscalAddress: null,
    },
    shipTo: {
      recipientName: 'Ana Pérez',
      phone: '999888777',
      ubigeoCode: '150101',
      department: 'Lima',
      province: 'Lima',
      district: 'Lima',
      addressLine1: 'Av. Lima 1',
      addressLine2: null,
      reference: null,
    },
    shipping: null,
    payment: {
      paymentId: 'FAL-1',
      provider: 'fal',
      method: 'marketplace',
      chargeId: 'FAL-1',
      amountCents: 11_800,
      cardBrand: null,
      cardLast4: null,
      installments: null,
      feeCents: 600,
    },
    totals: {
      itemsSubtotalCents: 11_800,
      discountCents: 0,
      shippingCents: 0,
      taxCents: 1_800,
      totalCents: 11_800,
    },
    placedAt: NOW,
    approvedAt: NOW,
    lines: [
      {
        externalLineId: 'L1',
        variantId: POLO,
        sku: 'POLO-M',
        description: 'Polo M',
        quantity: 2,
        unitPriceCents: 5_900,
        discountCents: 0,
        totalCents: 11_800,
        taxCategory: 'gravado',
        taxCents: 1_800,
      },
    ],
    ...overrides,
  };
}

function setup() {
  const orders = new FakeOrders();
  const bus = new FakeBus();
  const ids = new SequentialIds();
  const create = new CreateMarketplaceSalesOrderHandler(orders, bus as unknown as CommandBus, ids);
  const cancel = new CancelMarketplaceSalesOrderHandler(
    orders,
    bus as unknown as CommandBus,
    new FixedClock(NOW),
  );
  return { orders, bus, create, cancel };
}

function built(order: MarketplaceOrderInput, id = 'other'): SalesOrder {
  const result = SalesOrder.fromMarketplace({ id, lineIds: order.lines.map((_, i) => `${id}-l${i}`), order });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe('CreateMarketplaceSalesOrderHandler', () => {
  it('crea el pedido aprobado, lo asigna y al repetirlo lo retoma', async () => {
    const { orders, bus, create } = setup();
    const first = await create.execute(new CreateMarketplaceSalesOrderCommand(input()));
    expect(first).toMatchObject({
      ok: true,
      value: { number: 'MKT-000001', status: 'in_fulfillment', pendingLines: 0, created: true },
    });
    expect(bus.commands).toHaveLength(1);
    expect(orders.saves).toBe(1);

    const again = await create.execute(new CreateMarketplaceSalesOrderCommand(input()));
    expect(again).toMatchObject({ ok: true, value: { created: false, pendingLines: 0 } });
    expect(bus.commands).toHaveLength(1);
  });

  it('sin stock queda aprobado con líneas pendientes', async () => {
    const { bus, create } = setup();
    bus.pendingAll = true;
    const result = await create.execute(new CreateMarketplaceSalesOrderCommand(input()));
    expect(result).toMatchObject({ ok: true, value: { status: 'approved', pendingLines: 1 } });
  });

  it('sin líneas → 422', async () => {
    const { create } = setup();
    const result = await create.execute(new CreateMarketplaceSalesOrderCommand(input({ lines: [] })));
    expect(result).toMatchObject({ ok: false, error: { code: 'sales.empty_order' } });
  });

  it('si otro lo creó a la vez, toma el existente', async () => {
    const { orders, create } = setup();
    orders.raceWith = built(input());
    const result = await create.execute(new CreateMarketplaceSalesOrderCommand(input()));
    expect(result).toMatchObject({ ok: true, value: { salesOrderId: 'other', created: false } });
  });

  it('si la creación perdió la carrera y no aparece, falla', async () => {
    const { orders, create } = setup();
    orders.loseRace = true;
    await expect(create.execute(new CreateMarketplaceSalesOrderCommand(input()))).rejects.toThrow(
      'No se encontró el pedido de venta FAL:FAL-1',
    );
  });

  it('uno anulado no se vuelve a asignar', async () => {
    const { orders, bus, create } = setup();
    const order = built(input());
    order.cancel('Cancelado', NOW);
    orders.stored.set(order.id, order);
    const result = await create.execute(new CreateMarketplaceSalesOrderCommand(input()));
    expect(result).toMatchObject({ ok: true, value: { status: 'cancelled', created: false } });
    expect(bus.commands).toHaveLength(0);
  });
});

describe('CancelMarketplaceSalesOrderHandler', () => {
  it('anula, libera las reservas y al repetirlo vuelve a liberar sin guardar', async () => {
    const { orders, bus, cancel } = setup();
    const order = built(input(), 'so-1');
    orders.stored.set(order.id, order);
    expect(await cancel.execute(new CancelMarketplaceSalesOrderCommand('so-1', 'Cliente desistió'))).toEqual({
      ok: true,
      value: { cancelled: true },
    });
    expect(orders.saves).toBe(1);
    expect(orders.stored.get('so-1')?.snapshot()).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Cliente desistió',
    });
    expect(await cancel.execute(new CancelMarketplaceSalesOrderCommand('so-1', 'Otra vez'))).toEqual({
      ok: true,
      value: { cancelled: false },
    });
    expect(orders.saves).toBe(1);
    expect(bus.commands).toHaveLength(2);
  });

  it('inexistente o de otro canal → 404', async () => {
    const { orders, cancel } = setup();
    expect(await cancel.execute(new CancelMarketplaceSalesOrderCommand('nope', 'x'))).toMatchObject({
      ok: false,
      error: { code: 'sales.order_not_found' },
    });
    const order = built(input(), 'so-2');
    const web = SalesOrder.restore({ ...order.snapshot(), channel: 'ecommerce' });
    orders.stored.set(web.id, web);
    expect(await cancel.execute(new CancelMarketplaceSalesOrderCommand('so-2', 'x'))).toMatchObject({
      ok: false,
      error: { code: 'sales.order_not_found' },
    });
  });

  it('ya despachado → 409 sin liberar nada', async () => {
    const { orders, bus, cancel } = setup();
    const order = built(input(), 'so-3');
    const snapshot = order.snapshot();
    const shipped = SalesOrder.restore({
      ...snapshot,
      lines: snapshot.lines.map((line) => ({ ...line, quantityShipped: line.quantity })),
    });
    orders.stored.set(shipped.id, shipped);
    expect(await cancel.execute(new CancelMarketplaceSalesOrderCommand('so-3', 'x'))).toMatchObject({
      ok: false,
      error: { code: 'sales.order_already_shipped' },
    });
    expect(bus.commands).toHaveLength(0);
  });
});
