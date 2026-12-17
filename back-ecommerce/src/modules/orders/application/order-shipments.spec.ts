import {
  createIntegrationEvent,
  invoiceIssuedV1,
  shipmentDeliveredV1,
  shipmentDispatchedV1,
} from '@commerce/contracts';
import { ConcurrencyConflictError } from '@commerce/kernel';
import { type NotificationRequest, type Notifier } from '../../../shared/application/notifications';
import { Order, type OrderProps } from '../domain/order';
import { type OrderShipment } from '../domain/order-shipments';
import { OrderNotifications } from './order-notifications';
import {
  GetOrderShipmentsHandler,
  GetOrderShipmentsQuery,
  OrderShipmentEvents,
  type OrderShipmentStore,
} from './order-shipments';
import { type GuestOrderAccess, type OrderRepository } from './ports';

const ORDER_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000e001';
const CUSTOMER_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000e002';
const SHIPMENT_1 = '0193a1b2-c3d4-7e5f-8a6b-00000000e011';
const SHIPMENT_2 = '0193a1b2-c3d4-7e5f-8a6b-00000000e012';
const LINE_1 = '0193a1b2-c3d4-7e5f-8a6b-00000000e021';
const LINE_2 = '0193a1b2-c3d4-7e5f-8a6b-00000000e022';
const DISPATCHED_AT = '2026-12-18T15:00:00.000Z';
const DELIVERED_AT = '2026-12-19T20:00:00.000Z';

/** Pedido pagado con dos líneas (solo lo que usan los despachos). */
function paidOrder(customerId: string | null = CUSTOMER_ID): Order {
  return Order.restore({
    id: ORDER_ID,
    number: 10_458,
    customerId,
    email: 'ana@example.com',
    customerName: 'Ana Torres',
    status: 'confirmed',
    paymentStatus: 'paid',
    fulfillmentStatus: 'unfulfilled',
    lines: [
      { id: LINE_1, sku: 'POLO-M', productTitle: 'Polo', quantity: 2, isGift: false },
      { id: LINE_2, sku: 'TAZA', productTitle: 'Taza', quantity: 1, isGift: true },
    ],
    events: [],
    version: 4,
  } as unknown as OrderProps);
}

class MemoryOrders {
  order: Order | null = paidOrder();
  async findById(id: string) {
    return this.order !== null && id === this.order.id ? Order.restore({ ...this.order.snapshot() }) : null;
  }
}

class MemoryShipments implements OrderShipmentStore {
  readonly rows = new Map<string, OrderShipment>();
  saved: { order: Order; expectedVersion: number }[] = [];
  /** Simula que otro proceso guardó antes (foto igual o más nueva). */
  raced = false;
  conflict: Error | null = null;

  async forOrder(orderId: string) {
    return [...this.rows.values()].filter((row) => row.orderId === orderId);
  }

  async save(shipment: OrderShipment, order: { order: Order; expectedVersion: number } | null) {
    if (this.conflict !== null) throw this.conflict;
    if (this.raced) return false;
    this.rows.set(shipment.id, shipment);
    if (order !== null) this.saved.push(order);
    return true;
  }
}

class RecordingNotifier implements Notifier {
  readonly sent: NotificationRequest[] = [];
  async notify(request: NotificationRequest) {
    this.sent.push(request);
    return { status: 'sent' as const, logId: 'log' };
  }
}

type Snapshot = {
  shipmentId: string;
  orderId: string;
  shipmentNumber: string;
  carrier: { code: string; name: string } | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  dispatchedAt: string;
  receivedBy: string | null;
  estimatedFrom: string | null;
  estimatedTo: string | null;
  items: { orderLineId: string; sku: string; quantity: number }[];
};

const base: Snapshot = {
  shipmentId: SHIPMENT_1,
  orderId: ORDER_ID,
  shipmentNumber: 'WEB-10458-1',
  carrier: { code: 'OLVA', name: 'Olva Courier' },
  trackingNumber: 'OLV123',
  trackingUrl: 'https://tracking.example/OLV123',
  dispatchedAt: DISPATCHED_AT,
  receivedBy: null,
  estimatedFrom: '2026-12-20',
  estimatedTo: '2026-12-22',
  items: [
    { orderLineId: LINE_1, sku: 'POLO-M', quantity: 2 },
    { orderLineId: LINE_2, sku: 'TAZA', quantity: 1 },
  ],
};

let eventSeq = 0;
const meta = () => ({
  eventId: `0193a1b2-c3d4-7e5f-8a6b-${String(++eventSeq).padStart(12, '0')}`,
  occurredAt: new Date(DISPATCHED_AT),
});

const dispatched = (overrides: Partial<Snapshot> = {}) =>
  createIntegrationEvent(shipmentDispatchedV1, meta(), {
    ...base,
    ...overrides,
    status: 'dispatched',
    deliveredAt: null,
    version: 0,
  });

const delivered = (overrides: Partial<Snapshot> = {}, version = 1) =>
  createIntegrationEvent(shipmentDeliveredV1, meta(), {
    ...base,
    receivedBy: 'Ana Torres',
    ...overrides,
    status: 'delivered',
    deliveredAt: DELIVERED_AT,
    version,
  });

function setup() {
  const orders = new MemoryOrders();
  const store = new MemoryShipments();
  const notifier = new RecordingNotifier();
  const notifications = new OrderNotifications(notifier, { storefrontUrl: 'https://tienda.pe' });
  const handler = new OrderShipmentEvents(orders as unknown as OrderRepository, store, notifications);
  return { orders, store, notifier, handler };
}

describe('OrderShipmentEvents (despachos del ERP)', () => {
  it('guarda el despacho, marca el pedido enviado y avisa al cliente una vez', async () => {
    const t = setup();
    expect(await t.handler.handle(dispatched())).toEqual({ ok: true, value: 'applied' });
    expect(t.store.rows.get(SHIPMENT_1)).toMatchObject({
      number: 'WEB-10458-1',
      status: 'dispatched',
      dispatchedAt: new Date(DISPATCHED_AT),
      deliveredAt: null,
      version: 0,
    });
    expect(t.store.saved).toHaveLength(1);
    expect(t.store.saved[0]).toMatchObject({ expectedVersion: 4 });
    expect(t.store.saved[0]?.order.fulfillmentStatus).toBe('shipped');
    expect(t.store.saved[0]?.order.pendingEvents()).toEqual([
      expect.objectContaining({ type: 'fulfillment.shipped', occurredAt: new Date(DISPATCHED_AT) }),
    ]);
    expect(t.notifier.sent).toEqual([
      expect.objectContaining({
        template: 'shipment_dispatched',
        to: 'ana@example.com',
        customerId: CUSTOMER_ID,
        idempotencyKey: `shipment_dispatched:${SHIPMENT_1}`,
        variables: expect.objectContaining({
          orderNumber: '#10458',
          partial: false,
          items: [
            { title: 'Polo', quantity: 2 },
            { title: 'Taza (regalo)', quantity: 1 },
          ],
          carrierName: 'Olva Courier',
          trackingNumber: 'OLV123',
          trackingUrl: 'https://tracking.example/OLV123',
          estimatedDelivery: 'entre el 20/12/2026 y el 22/12/2026',
          orderUrl: `https://tienda.pe/cuenta/pedidos/${ORDER_ID}`,
        }),
      }),
    ]);

    // La misma foto otra vez: nada cambia ni sale otro correo.
    expect(await t.handler.handle(dispatched())).toEqual({ ok: true, value: 'duplicate' });
    expect(t.notifier.sent).toHaveLength(1);
  });

  it('la entrega pasa el pedido a entregado; una foto atrasada se descarta', async () => {
    const t = setup();
    await t.handler.handle(dispatched());
    t.orders.order = t.store.saved[0]?.order ?? null;
    expect(await t.handler.handle(delivered())).toEqual({ ok: true, value: 'applied' });
    expect(t.store.saved.at(-1)?.order.fulfillmentStatus).toBe('delivered');
    expect(t.notifier.sent.at(-1)).toMatchObject({
      template: 'order_delivered',
      idempotencyKey: `order_delivered:${SHIPMENT_1}`,
      variables: { partial: false, deliveredAt: '19/12/2026 15:00 (hora de Lima)', receivedBy: 'Ana Torres' },
    });
    expect(await t.handler.handle(dispatched())).toEqual({ ok: true, value: 'stale' });
    expect(t.notifier.sent).toHaveLength(2);
  });

  it('en partes: parcial al salir el primero y entregado solo cuando llegan todos', async () => {
    const t = setup();
    const first = { items: [{ orderLineId: LINE_1, sku: 'POLO-M', quantity: 2 }] };
    await t.handler.handle(dispatched(first));
    expect(t.notifier.sent[0]?.variables).toMatchObject({ partial: true });
    t.orders.order = t.store.saved[0]?.order ?? null;
    expect(t.orders.order?.fulfillmentStatus).toBe('partially_shipped');

    // Llega la entrega del primero sin haber visto un cambio de estado: se guarda sin tocar el pedido.
    await t.handler.handle(delivered(first));
    expect(t.store.saved).toHaveLength(1);
    expect(t.notifier.sent.at(-1)).toMatchObject({
      template: 'order_delivered',
      variables: { partial: true },
    });

    // Un "entregado" que llega antes que su "despachado": solo avisa la entrega.
    const second = {
      shipmentId: SHIPMENT_2,
      shipmentNumber: 'WEB-10458-2',
      carrier: null,
      trackingNumber: null,
      trackingUrl: null,
      receivedBy: null,
      estimatedFrom: null,
      estimatedTo: null,
      items: [{ orderLineId: LINE_2, sku: 'TAZA', quantity: 1 }],
    };
    expect(await t.handler.handle(delivered(second))).toEqual({ ok: true, value: 'applied' });
    expect(t.store.saved.at(-1)?.order.fulfillmentStatus).toBe('delivered');
    expect(t.notifier.sent.map((n) => n.template)).toEqual([
      'shipment_dispatched',
      'order_delivered',
      'order_delivered',
    ]);
    expect(await t.handler.handle(dispatched(second))).toEqual({ ok: true, value: 'stale' });
  });

  it('un invitado no recibe enlace a su cuenta y los datos opcionales faltan', async () => {
    const t = setup();
    t.orders.order = paidOrder(null);
    await t.handler.handle(
      dispatched({
        carrier: null,
        trackingNumber: null,
        trackingUrl: null,
        estimatedFrom: null,
        estimatedTo: null,
        items: [{ orderLineId: '0193a1b2-c3d4-7e5f-8a6b-00000000e0ff', sku: 'OTRO', quantity: 1 }],
      }),
    );
    expect(t.notifier.sent[0]?.variables).toMatchObject({
      orderUrl: null,
      carrierName: null,
      estimatedDelivery: null,
      items: [{ title: 'OTRO', quantity: 1 }],
    });
  });

  it('pedido desconocido o carrera perdida: stale; conflicto de versión: reintentar', async () => {
    const unknown = setup();
    unknown.orders.order = null;
    expect(await unknown.handler.handle(dispatched())).toEqual({ ok: true, value: 'stale' });

    const raced = setup();
    raced.store.raced = true;
    expect(await raced.handler.handle(dispatched())).toEqual({ ok: true, value: 'stale' });
    expect(raced.notifier.sent).toEqual([]);

    const conflict = setup();
    conflict.store.conflict = new ConcurrencyConflictError('Order', ORDER_ID);
    const retry = await conflict.handler.handle(dispatched());
    expect(!retry.ok && retry.error.code).toBe('orders.concurrent_update');

    const broken = setup();
    broken.store.conflict = new Error('BD caída');
    await expect(broken.handler.handle(dispatched())).rejects.toThrow('BD caída');
  });

  it('rechaza otros tipos de evento', async () => {
    const other = createIntegrationEvent(invoiceIssuedV1, meta(), {
      invoiceId: SHIPMENT_1,
      orderId: ORDER_ID,
      docType: 'boleta',
      series: 'B001',
      number: 1,
      issueDate: '2026-12-16',
      issuedAt: DISPATCHED_AT,
      currency: 'PEN',
      totalCents: 100,
      taxCents: 15,
      sunatStatus: 'accepted',
      pdfUrl: null,
      xmlUrl: null,
      reference: null,
      reason: null,
    });
    const result = await setup().handler.handle(other);
    expect(!result.ok && result.error.code).toBe('integration.unsupported_event');
  });
});

describe('GetOrderShipmentsHandler', () => {
  it('devuelve los despachos solo a quien puede ver el pedido', async () => {
    const t = setup();
    await t.handler.handle(dispatched());
    const guests: GuestOrderAccess = { cartIdForToken: async () => null };
    const handler = new GetOrderShipmentsHandler(t.orders as unknown as OrderRepository, guests, t.store);
    const mine = await handler.execute(
      new GetOrderShipmentsQuery(ORDER_ID, { kind: 'customer', customerId: CUSTOMER_ID }),
    );
    expect(mine.ok && mine.value.map((s) => s.id)).toEqual([SHIPMENT_1]);
    const other = await handler.execute(
      new GetOrderShipmentsQuery(ORDER_ID, {
        kind: 'customer',
        customerId: '0193a1b2-c3d4-7e5f-8a6b-00000000e0aa',
      }),
    );
    expect(other.ok).toBe(false);
  });
});
