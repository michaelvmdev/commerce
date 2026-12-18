import {
  createIntegrationEvent,
  invoiceIssuedV1,
  parseIntegrationEvent,
  returnInspectedV1,
} from '@commerce/contracts';
import { ConcurrencyConflictError, DomainError, err, ok, type Result } from '@commerce/kernel';

import { type OutboxMessage } from '../../../shared/application/outbox';
import { type NotificationRequest, type Notifier } from '../../../shared/application/notifications';
import { type OrderShipmentStore } from '../../../modules/orders/application/order-shipments';
import { type GuestOrderAccess, type OrderRepository } from '../../orders/application/ports';
import { Order, type OrderProps } from '../../orders/domain/order';
import { type OrderShipment } from '../../orders/domain/order-shipments';
import { ReturnRefundSucceeded } from '../../payments/application/settlement';
import { type ReturnReason, ReturnRequest } from '../domain/return-request';
import {
  type ReturnListFilter,
  type ReturnQueries,
  type ReturnReasons,
  type ReturnRefunds,
  type ReturnRefundStatus,
  type ReturnRepository,
} from './ports';
import {
  CancelReturnCommand,
  CancelReturnHandler,
  DecideReturnCommand,
  DecideReturnHandler,
  GetReturnHandler,
  GetReturnOptionsHandler,
  GetReturnOptionsQuery,
  GetReturnQuery,
  ListOrderReturnsHandler,
  ListOrderReturnsQuery,
  ListReturnsHandler,
  ListReturnsQuery,
  RefundReturnCommand,
  RefundReturnHandler,
  RequestReturnCommand,
  RequestReturnHandler,
  ReturnInspectedEvents,
  ReturnRefundSucceededHandler,
  ReturnResolution,
} from './return-commands';
import { refundCompletedMessage, returnRequestedMessage } from './return-events';
import { ReturnNotifications } from './return-notifications';

const ORDER_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000f001';
const CUSTOMER_ID = '0193a1b2-c3d4-7e5f-8a6b-00000000f002';
const POLO = '0193a1b2-c3d4-7e5f-8a6b-00000000f021';
const TAZA = '0193a1b2-c3d4-7e5f-8a6b-00000000f022';
const NOW = new Date('2026-12-20T15:00:00Z');
const CUSTOMER = { kind: 'customer' as const, customerId: CUSTOMER_ID };

const SIZE: ReturnReason = {
  code: 'size_fit',
  name: 'Talla / no me quedó',
  storePaysShipping: false,
  restockable: true,
  isDefect: false,
};
const WRONG: ReturnReason = {
  ...SIZE,
  code: 'wrong_item',
  name: 'Producto equivocado',
  storePaysShipping: true,
};
const DEFECT: ReturnReason = {
  code: 'defective',
  name: 'Producto defectuoso',
  storePaysShipping: true,
  restockable: false,
  isDefect: true,
};

function orderProps(overrides: Partial<OrderProps> = {}): OrderProps {
  return {
    id: ORDER_ID,
    number: 10_458,
    customerId: CUSTOMER_ID,
    cartId: 'cart-1',
    email: 'ana@example.com',
    customerName: 'Ana Torres',
    status: 'confirmed',
    paymentStatus: 'paid',
    fulfillmentStatus: 'delivered',
    lines: [
      {
        id: POLO,
        sku: 'POLO-M',
        productTitle: 'Polo',
        variantTitle: 'M',
        quantity: 2,
        totalCents: 9980,
        taxCents: 1522,
        isGift: false,
      },
      {
        id: TAZA,
        sku: 'TAZA',
        productTitle: 'Taza',
        variantTitle: null,
        quantity: 1,
        totalCents: 0,
        taxCents: 0,
        isGift: true,
      },
    ],
    shippingLine: { priceCents: 1500, discountCents: 500 },
    totals: { taxCents: 1675 },
    events: [],
    version: 4,
    ...overrides,
  } as unknown as OrderProps;
}

class MemoryOrders {
  props: OrderProps | null = orderProps();
  async findById(id: string) {
    return this.props !== null && id === this.props.id ? Order.restore({ ...this.props }) : null;
  }
}

const guests: GuestOrderAccess = {
  cartIdForToken: async (token: string) => (token === 'token-1' ? 'cart-1' : null),
} as unknown as GuestOrderAccess;

class MemoryShipments {
  rows: OrderShipment[] = [
    {
      id: 'shipment-1',
      orderId: ORDER_ID,
      number: 'WEB-10458-1',
      status: 'delivered',
      carrier: null,
      trackingNumber: null,
      trackingUrl: null,
      dispatchedAt: new Date('2026-12-09T15:00:00Z'),
      deliveredAt: new Date('2026-12-10T15:00:00Z'),
      receivedBy: null,
      estimatedFrom: null,
      estimatedTo: null,
      items: [
        { orderLineId: POLO, sku: 'POLO-M', quantity: 2 },
        { orderLineId: TAZA, sku: 'TAZA', quantity: 1 },
      ],
      version: 1,
    },
    {
      id: 'shipment-2',
      orderId: ORDER_ID,
      number: 'WEB-10458-2',
      status: 'dispatched',
      carrier: null,
      trackingNumber: null,
      trackingUrl: null,
      dispatchedAt: new Date('2026-12-09T15:00:00Z'),
      deliveredAt: null,
      receivedBy: null,
      estimatedFrom: null,
      estimatedTo: null,
      items: [{ orderLineId: POLO, sku: 'POLO-M', quantity: 1 }],
      version: 0,
    },
  ];
  async forOrder(orderId: string) {
    return this.rows.filter((row) => row.orderId === orderId);
  }
}

class MemoryReturns implements ReturnRepository {
  readonly rows = new Map<string, ReturnRequest>();
  readonly outbox: OutboxMessage[] = [];
  /** Conflictos de versión a simular en los próximos `save`. */
  conflicts = 0;
  failure: Error | null = null;
  private sequence = 6;

  async findById(id: string) {
    const row = this.rows.get(id);
    return row === undefined ? null : ReturnRequest.restore({ ...row.snapshot() });
  }

  async forOrder(orderId: string) {
    return [...this.rows.values()]
      .filter((row) => row.orderId === orderId)
      .map((row) => ReturnRequest.restore({ ...row.snapshot() }));
  }

  async create(
    orderId: string,
    build: (number: number, previous: readonly ReturnRequest[]) => Result<ReturnRequest, DomainError>,
    events: (request: ReturnRequest) => readonly OutboxMessage[],
  ) {
    this.sequence += 1;
    const built = build(this.sequence, await this.forOrder(orderId));
    if (!built.ok) return built;
    this.rows.set(built.value.snapshot().id, built.value);
    this.outbox.push(...events(built.value));
    return ok(built.value);
  }

  async save(request: ReturnRequest, expectedVersion: number, events: readonly OutboxMessage[]) {
    if (this.failure !== null) throw this.failure;
    if (this.conflicts > 0) {
      this.conflicts -= 1;
      throw new ConcurrencyConflictError('ReturnRequest', request.snapshot().id);
    }
    const current = this.rows.get(request.snapshot().id);
    if (current === undefined || current.version !== expectedVersion) {
      throw new ConcurrencyConflictError('ReturnRequest', request.snapshot().id);
    }
    request.persistedAs(expectedVersion + 1);
    this.rows.set(request.snapshot().id, ReturnRequest.restore({ ...request.snapshot() }));
    this.outbox.push(...events);
  }

  /** Guarda una solicitud armada a mano (estado inicial de la prueba). */
  put(request: ReturnRequest) {
    this.rows.set(request.snapshot().id, request);
  }
}

const reasons: ReturnReasons = {
  list: async () => [SIZE, WRONG, DEFECT],
  find: async (code: string) => [SIZE, WRONG, DEFECT].find((reason) => reason.code === code) ?? null,
};

class FakeRefunds implements ReturnRefunds {
  current: { id: string; status: ReturnRefundStatus } | null = null;
  /** Lo que queda después de pedir el reembolso. */
  afterRefund: { id: string; status: ReturnRefundStatus } | null = {
    id: '0193a1b2-c3d4-7e5f-8a6b-0000000000a1',
    status: 'succeeded',
  };
  result: Result<void, DomainError> = ok(undefined);
  readonly calls: unknown[] = [];

  async latest() {
    return this.current;
  }

  async refund(input: unknown) {
    this.calls.push(input);
    if (this.result.ok) this.current = this.afterRefund;
    return this.result;
  }
}

class RecordingNotifier implements Notifier {
  readonly sent: NotificationRequest[] = [];
  async notify(request: NotificationRequest) {
    this.sent.push(request);
    return { status: 'sent' as const, logId: 'log' };
  }
}

function setup() {
  const orders = new MemoryOrders();
  const shipments = new MemoryShipments();
  const returns = new MemoryReturns();
  const refunds = new FakeRefunds();
  const notifier = new RecordingNotifier();
  const notifications = new ReturnNotifications(notifier, { storefrontUrl: 'https://tienda.pe' });
  let seq = 0;
  const ids = { next: () => `0193a1b2-c3d4-7e5f-8a6b-${String(++seq).padStart(12, '0')}` };
  const clock = { now: () => NOW };
  const orderRepo = orders as unknown as OrderRepository;
  const shipmentStore = shipments as unknown as OrderShipmentStore;
  const resolution = new ReturnResolution(returns, ids);
  const policies = { returnWindowDays: async () => 30, paymentWindowMinutes: async () => 30 };
  return {
    orders,
    shipments,
    returns,
    refunds,
    notifier,
    resolution,
    options: new GetReturnOptionsHandler(orderRepo, guests, shipmentStore, returns, reasons, policies, clock),
    request: new RequestReturnHandler(
      orderRepo,
      guests,
      shipmentStore,
      returns,
      reasons,
      notifications,
      policies,
      ids,
      clock,
    ),
    listForOrder: new ListOrderReturnsHandler(orderRepo, guests, returns),
    cancel: new CancelReturnHandler(orderRepo, guests, returns, clock),
    decide: new DecideReturnHandler(returns, notifications, ids, clock),
    refund: new RefundReturnHandler(returns, refunds, resolution, clock),
    get: new GetReturnHandler(returns, refunds),
    inspected: new ReturnInspectedEvents(returns, notifications),
  };
}

async function requested(
  ctx: ReturnType<typeof setup>,
  reasonCode = 'size_fit',
  comment: string | null = null,
): Promise<string> {
  const result = await ctx.request.execute(
    new RequestReturnCommand(ORDER_ID, CUSTOMER, {
      reasonCode,
      items: [{ orderLineId: POLO, quantity: 1 }],
      comment,
    }),
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.value.id;
}

const inspectedEvent = (returnId: string, accepted: boolean, orderId = ORDER_ID) =>
  createIntegrationEvent(
    returnInspectedV1,
    { eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000000e1', occurredAt: NOW },
    {
      returnId,
      orderId,
      receiptNumber: 'DEV-7',
      receivedAt: '2026-12-22T15:00:00.000Z',
      inspectedAt: '2026-12-22T16:00:00.000Z',
      items: [
        {
          orderLineId: POLO,
          quantity: 1,
          condition: accepted ? 'resellable' : 'damaged',
          accepted,
          notes: accepted ? null : 'Con manchas',
        },
      ],
    },
  );

async function inspectedReturn(ctx: ReturnType<typeof setup>, reasonCode = 'wrong_item'): Promise<string> {
  const id = await requested(ctx, reasonCode);
  const result = await ctx.inspected.handle(inspectedEvent(id, true));
  if (!result.ok) throw new Error(result.error.message);
  return id;
}

describe('Opciones de devolución', () => {
  it('muestra lo entregado que se puede devolver y los motivos', async () => {
    const ctx = setup();
    const result = await ctx.options.execute(new GetReturnOptionsQuery(ORDER_ID, CUSTOMER));
    expect(result.ok && result.value).toMatchObject({
      orderNumber: 10_458,
      windowDays: 30,
      reasons: [{ code: 'size_fit' }, { code: 'wrong_item' }, { code: 'defective' }],
    });
    expect(result.ok && result.value.lines.map((line) => [line.sku, line.returnableQuantity])).toEqual([
      ['POLO-M', 2],
      ['TAZA', 0],
    ]);
  });

  it('un pedido sin pagar no tiene nada que devolver; uno ajeno «no existe»', async () => {
    const ctx = setup();
    ctx.orders.props = orderProps({ status: 'cancelled', paymentStatus: 'refunded' });
    const unpaid = await ctx.options.execute(new GetReturnOptionsQuery(ORDER_ID, CUSTOMER));
    expect(unpaid.ok && unpaid.value.lines).toEqual([]);
    const foreign = await ctx.options.execute(
      new GetReturnOptionsQuery(ORDER_ID, { kind: 'customer', customerId: 'otro' }),
    );
    expect(foreign).toMatchObject({ ok: false, error: { code: 'orders.not_found' } });
  });
});

describe('Solicitud de devolución desde la tienda', () => {
  it('la guarda aprobada, escribe ReturnRequested y envía la constancia', async () => {
    const ctx = setup();
    const id = await requested(ctx);
    expect(ctx.returns.rows.get(id)?.snapshot()).toMatchObject({ number: 7, status: 'approved' });
    expect(ctx.returns.outbox).toHaveLength(1);
    const message = ctx.returns.outbox[0]!;
    expect(message).toMatchObject({
      eventType: 'ReturnRequested',
      aggregateType: 'ReturnRequest',
      aggregateId: id,
    });
    expect(
      parseIntegrationEvent({
        eventId: message.eventId,
        eventType: message.eventType,
        eventVersion: message.eventVersion,
        producer: 'ecommerce',
        occurredAt: message.occurredAt.toISOString(),
        payload: message.payload,
      }),
    ).toMatchObject({ ok: true });
    expect(ctx.notifier.sent).toEqual([
      expect.objectContaining({
        template: 'return_requested',
        to: 'ana@example.com',
        idempotencyKey: `return_requested:${id}`,
        source: { type: 'return.requested', id },
        variables: expect.objectContaining({
          approved: true,
          returnNumber: '#7',
          orderNumber: '#10458',
          estimatedRefund: 'S/ 49.90',
          items: [{ title: 'Polo (M)', quantity: 1 }],
          returnsUrl: `https://tienda.pe/cuenta/pedidos/${ORDER_ID}`,
        }),
      }),
    ]);
  });

  it('el invitado la pide con el token de su carrito; sin aprobación no sale al ERP', async () => {
    const ctx = setup();
    ctx.orders.props = orderProps({ customerId: null });
    const guest = { kind: 'guest' as const, cartToken: 'token-1' };
    const result = await ctx.request.execute(
      new RequestReturnCommand(ORDER_ID, guest, {
        reasonCode: 'defective',
        items: [{ orderLineId: POLO, quantity: 2 }],
        comment: 'No enciende',
      }),
    );
    expect(result.ok && result.value).toMatchObject({
      status: 'requested',
      estimatedRefundCents: 9980 + 1000,
    });
    expect(ctx.returns.outbox).toEqual([]);
    expect(ctx.notifier.sent[0]?.variables).toMatchObject({ approved: false, returnsUrl: null });
  });

  it('rechaza un motivo inexistente o una solicitud inválida sin guardar nada', async () => {
    const ctx = setup();
    const unknown = await ctx.request.execute(
      new RequestReturnCommand(ORDER_ID, CUSTOMER, { reasonCode: 'x', items: [], comment: null }),
    );
    expect(unknown).toMatchObject({ ok: false, error: { code: 'returns.reason_not_found' } });
    const invalid = await ctx.request.execute(
      new RequestReturnCommand(ORDER_ID, CUSTOMER, {
        reasonCode: 'size_fit',
        items: [{ orderLineId: POLO, quantity: 3 }],
        comment: null,
      }),
    );
    expect(invalid).toMatchObject({ ok: false, error: { code: 'returns.invalid_quantity' } });
    const foreign = await ctx.request.execute(
      new RequestReturnCommand(
        ORDER_ID,
        { kind: 'guest', cartToken: null },
        {
          reasonCode: 'size_fit',
          items: [],
          comment: null,
        },
      ),
    );
    expect(foreign).toMatchObject({ ok: false, error: { code: 'orders.not_found' } });
    expect(ctx.returns.rows.size).toBe(0);
    expect(ctx.notifier.sent).toEqual([]);
  });

  it('lista las devoluciones del pedido', async () => {
    const ctx = setup();
    await requested(ctx);
    const list = await ctx.listForOrder.execute(new ListOrderReturnsQuery(ORDER_ID, CUSTOMER));
    expect(list.ok && list.value.map((r) => r.number)).toEqual([7]);
    const foreign = await ctx.listForOrder.execute(
      new ListOrderReturnsQuery(ORDER_ID, { kind: 'customer', customerId: 'otro' }),
    );
    expect(foreign.ok).toBe(false);
  });
});

describe('El cliente desiste', () => {
  it('cancela una pendiente de revisión', async () => {
    const ctx = setup();
    const id = await requested(ctx, 'defective', 'Roto');
    const result = await ctx.cancel.execute(new CancelReturnCommand(ORDER_ID, id, CUSTOMER));
    expect(result.ok && result.value).toMatchObject({ status: 'cancelled', version: 1 });
  });

  it('no cancela una aprobada, una ajena ni una que cambió mientras tanto', async () => {
    const ctx = setup();
    const approved = await requested(ctx);
    expect(await ctx.cancel.execute(new CancelReturnCommand(ORDER_ID, approved, CUSTOMER))).toMatchObject({
      ok: false,
      error: { code: 'returns.not_cancellable' },
    });
    expect(await ctx.cancel.execute(new CancelReturnCommand(ORDER_ID, 'otra', CUSTOMER))).toMatchObject({
      ok: false,
      error: { code: 'returns.not_found' },
    });
    expect(
      await ctx.cancel.execute(
        new CancelReturnCommand(ORDER_ID, approved, { kind: 'customer', customerId: 'x' }),
      ),
    ).toMatchObject({ ok: false, error: { code: 'orders.not_found' } });
    const pending = await requested(ctx, 'defective', 'Roto');
    ctx.returns.conflicts = 1;
    expect(await ctx.cancel.execute(new CancelReturnCommand(ORDER_ID, pending, CUSTOMER))).toMatchObject({
      ok: false,
      error: { code: 'returns.version_mismatch' },
    });
    ctx.returns.failure = new Error('BD caída');
    await expect(ctx.cancel.execute(new CancelReturnCommand(ORDER_ID, pending, CUSTOMER))).rejects.toThrow(
      'BD caída',
    );
  });
});

describe('Revisión del personal', () => {
  it('aprueba: escribe ReturnRequested y avisa al cliente', async () => {
    const ctx = setup();
    const id = await requested(ctx, 'defective', 'Roto');
    ctx.notifier.sent.length = 0;
    const result = await ctx.decide.execute(new DecideReturnCommand(id, 'staff-1', 0, { approve: true }));
    expect(result.ok && result.value).toMatchObject({ status: 'approved', approvedByStaffId: 'staff-1' });
    expect(ctx.returns.outbox.map((m) => m.eventType)).toEqual(['ReturnRequested']);
    expect(ctx.notifier.sent.map((n) => n.template)).toEqual(['return_approved']);
  });

  it('rechaza con motivo: sin evento y con correo', async () => {
    const ctx = setup();
    const id = await requested(ctx, 'defective', 'Roto');
    ctx.notifier.sent.length = 0;
    const result = await ctx.decide.execute(
      new DecideReturnCommand(id, 'staff-1', 0, { approve: false, reason: 'Las fotos muestran uso' }),
    );
    expect(result.ok && result.value.status).toBe('rejected');
    expect(ctx.returns.outbox).toEqual([]);
    expect(ctx.notifier.sent[0]).toMatchObject({
      template: 'return_rejected',
      variables: { afterInspection: false, reason: 'Las fotos muestran uso' },
    });
  });

  it('respeta la versión, el estado y los conflictos', async () => {
    const ctx = setup();
    expect(await ctx.decide.execute(new DecideReturnCommand('x', 's', 0, { approve: true }))).toMatchObject({
      ok: false,
      error: { code: 'returns.not_found' },
    });
    const id = await requested(ctx, 'defective', 'Roto');
    expect(await ctx.decide.execute(new DecideReturnCommand(id, 's', 3, { approve: true }))).toMatchObject({
      ok: false,
      error: { code: 'returns.version_mismatch', details: { currentVersion: 0 } },
    });
    ctx.returns.conflicts = 1;
    expect(await ctx.decide.execute(new DecideReturnCommand(id, 's', 0, { approve: true }))).toMatchObject({
      ok: false,
      error: { code: 'returns.version_mismatch' },
    });
    ctx.returns.failure = new Error('BD caída');
    await expect(
      ctx.decide.execute(new DecideReturnCommand(id, 's', 0, { approve: true })),
    ).rejects.toThrow();
    ctx.returns.failure = null;
    const approved = await requested(ctx);
    expect(
      await ctx.decide.execute(new DecideReturnCommand(approved, 's', 0, { approve: true })),
    ).toMatchObject({
      ok: false,
      error: { code: 'returns.not_pending' },
    });
  });
});

describe('Inspección del ERP (ReturnInspected)', () => {
  it('registra lo aceptado y el monto a reembolsar; repetido es duplicate', async () => {
    const ctx = setup();
    const id = await requested(ctx, 'wrong_item');
    expect(await ctx.inspected.handle(inspectedEvent(id, true))).toEqual({ ok: true, value: 'applied' });
    expect(ctx.returns.rows.get(id)?.snapshot()).toMatchObject({
      status: 'inspected',
      approvedRefundCents: 4990 + 1000,
      receiptNumber: 'DEV-7',
      version: 1,
    });
    expect(await ctx.inspected.handle(inspectedEvent(id, true))).toEqual({ ok: true, value: 'duplicate' });
  });

  it('avisa al cliente cuánto se reembolsará y, si no se aceptó todo, qué quedó fuera', async () => {
    const ctx = setup();
    const id = await requested(ctx, 'wrong_item');
    ctx.notifier.sent.length = 0;
    expect(await ctx.inspected.handle(inspectedEvent(id, true))).toEqual({ ok: true, value: 'applied' });
    expect(ctx.notifier.sent).toEqual([
      expect.objectContaining({
        template: 'return_inspected',
        idempotencyKey: `return_inspected:${id}`,
        source: { type: 'return.inspected', id },
        variables: expect.objectContaining({ approvedRefund: 'S/ 59.90', partial: false, rejectedItems: [] }),
      }),
    ]);

    // Parcial: lo rechazado va con su nota.
    const request = ctx.returns.rows.get(id)!;
    const s = request.snapshot();
    const partial = {
      snapshot: () => ({
        ...s,
        approvedRefundCents: null,
        items: [
          ...s.items,
          {
            ...s.items[0]!,
            id: 'item-2',
            productTitle: 'Taza',
            variantTitle: 'Roja',
            accepted: false,
            inspectionNotes: 'Rota',
          },
        ],
      }),
    } as unknown as typeof request;
    ctx.notifier.sent.length = 0;
    await new ReturnNotifications(ctx.notifier, { storefrontUrl: 'https://tienda.pe' }).inspected(partial);
    expect(ctx.notifier.sent[0]?.variables).toMatchObject({
      approvedRefund: 'S/ 0.00',
      partial: true,
      rejectedItems: [{ title: 'Taza (Roja)', quantity: 1, notes: 'Rota' }],
    });
  });

  it('sin nada aceptado avisa al cliente con las notas de la inspección', async () => {
    const ctx = setup();
    const id = await requested(ctx);
    ctx.notifier.sent.length = 0;
    expect(await ctx.inspected.handle(inspectedEvent(id, false))).toEqual({ ok: true, value: 'applied' });
    expect(ctx.notifier.sent[0]).toMatchObject({
      template: 'return_rejected',
      variables: { afterInspection: true, reason: 'Con manchas' },
    });
  });

  it('desconocida o de otro pedido es stale; incoherente es un error; un conflicto pide reintentar', async () => {
    const ctx = setup();
    expect(await ctx.inspected.handle(inspectedEvent('0193a1b2-c3d4-7e5f-8a6b-0000000000f9', true))).toEqual({
      ok: true,
      value: 'stale',
    });
    const id = await requested(ctx);
    expect(await ctx.inspected.handle(inspectedEvent(id, true, CUSTOMER_ID))).toEqual({
      ok: true,
      value: 'stale',
    });
    const pending = await requested(ctx, 'defective', 'Roto');
    expect(await ctx.inspected.handle(inspectedEvent(pending, true))).toMatchObject({
      ok: false,
      error: { code: 'returns.not_approved' },
    });
    ctx.returns.conflicts = 1;
    expect(await ctx.inspected.handle(inspectedEvent(id, true))).toMatchObject({
      ok: false,
      error: { code: 'returns.concurrent_update' },
    });
    ctx.returns.failure = new Error('BD caída');
    await expect(ctx.inspected.handle(inspectedEvent(id, true))).rejects.toThrow('BD caída');
  });

  it('no consume otros eventos', async () => {
    const ctx = setup();
    const event = createIntegrationEvent(
      invoiceIssuedV1,
      { eventId: '0193a1b2-c3d4-7e5f-8a6b-0000000000e2', occurredAt: NOW },
      {
        invoiceId: POLO,
        orderId: ORDER_ID,
        docType: 'boleta',
        series: 'B001',
        number: 1,
        issueDate: '2026-12-20',
        issuedAt: NOW.toISOString(),
        currency: 'PEN',
        totalCents: 100,
        taxCents: 15,
        sunatStatus: 'accepted',
        pdfUrl: null,
        xmlUrl: null,
        reference: null,
        reason: null,
      },
    );
    expect(await ctx.inspected.handle(event)).toMatchObject({
      ok: false,
      error: { code: 'integration.unsupported_event' },
    });
  });
});

describe('Reembolso de la devolución', () => {
  it('reembolsa lo aprobado, la resuelve y escribe RefundCompleted con ítems y envío', async () => {
    const ctx = setup();
    const id = await inspectedReturn(ctx);
    const result = await ctx.refund.execute(new RefundReturnCommand(id, 'staff-1', 1));
    expect(result.ok && result.value).toMatchObject({ status: 'resolved', resolvedAt: NOW, version: 2 });
    expect(ctx.refunds.calls).toEqual([
      { orderId: ORDER_ID, returnId: id, amountCents: 5990, reason: 'Devolución #7', staffId: 'staff-1' },
    ]);
    const completed = ctx.returns.outbox.find((m) => m.eventType === 'RefundCompleted');
    expect(completed?.payload).toMatchObject({
      refundId: '0193a1b2-c3d4-7e5f-8a6b-0000000000a1',
      returnId: id,
      amountCents: 5990,
      items: [{ orderLineId: POLO, quantity: 1, totalCents: 4990, taxCents: 761 }],
      shipping: { totalCents: 1000, taxCents: 153 },
    });
  });

  it('con un reembolso ya confirmado solo la resuelve; resuelta, no hace nada', async () => {
    const ctx = setup();
    const id = await inspectedReturn(ctx, 'size_fit');
    ctx.refunds.current = { id: '0193a1b2-c3d4-7e5f-8a6b-0000000000a9', status: 'succeeded' };
    const result = await ctx.refund.execute(new RefundReturnCommand(id, 'staff-1', 1));
    expect(result.ok && result.value.status).toBe('resolved');
    expect(ctx.refunds.calls).toEqual([]);
    expect(ctx.returns.outbox.at(-1)?.payload).toMatchObject({
      refundId: '0193a1b2-c3d4-7e5f-8a6b-0000000000a9',
      shipping: null,
    });
    const again = await ctx.refund.execute(new RefundReturnCommand(id, 'staff-1', 2));
    expect(again.ok && again.value.status).toBe('resolved');
  });

  it('no reembolsa sin inspección, con uno pendiente, con otra versión o si Culqi lo rechaza', async () => {
    const ctx = setup();
    expect(await ctx.refund.execute(new RefundReturnCommand('x', 's', 0))).toMatchObject({
      ok: false,
      error: { code: 'returns.not_found' },
    });
    const approved = await requested(ctx);
    expect(await ctx.refund.execute(new RefundReturnCommand(approved, 's', 0))).toMatchObject({
      ok: false,
      error: { code: 'returns.not_inspected' },
    });
    const id = await inspectedReturn(ctx);
    expect(await ctx.refund.execute(new RefundReturnCommand(id, 's', 0))).toMatchObject({
      ok: false,
      error: { code: 'returns.version_mismatch' },
    });
    ctx.refunds.current = { id: '0193a1b2-c3d4-7e5f-8a6b-0000000000a2', status: 'pending' };
    expect(await ctx.refund.execute(new RefundReturnCommand(id, 's', 1))).toMatchObject({
      ok: false,
      error: { code: 'payments.refund_pending' },
    });
    ctx.refunds.current = { id: '0193a1b2-c3d4-7e5f-8a6b-0000000000a2', status: 'failed' };
    ctx.refunds.result = err(DomainError.businessRule('payments.refund_failed', 'Culqi rechazó'));
    expect(await ctx.refund.execute(new RefundReturnCommand(id, 's', 1))).toMatchObject({
      ok: false,
      error: { code: 'payments.refund_failed' },
    });
    ctx.refunds.result = ok(undefined);
    ctx.refunds.afterRefund = { id: '0193a1b2-c3d4-7e5f-8a6b-0000000000a3', status: 'pending' };
    await expect(ctx.refund.execute(new RefundReturnCommand(id, 's', 1))).rejects.toThrow('sin confirmar');
  });

  it('el detalle trae el último reembolso', async () => {
    const ctx = setup();
    const id = await inspectedReturn(ctx);
    ctx.refunds.current = { id: '0193a1b2-c3d4-7e5f-8a6b-0000000000a1', status: 'pending' };
    const detail = await ctx.get.execute(new GetReturnQuery(id));
    expect(detail.ok && detail.value).toMatchObject({
      request: { id },
      refund: { id: '0193a1b2-c3d4-7e5f-8a6b-0000000000a1', status: 'pending' },
    });
    expect((await ctx.get.execute(new GetReturnQuery('x'))).ok).toBe(false);
  });
});

describe('Resolución al confirmarse el reembolso', () => {
  it('reintenta ante un conflicto y se rinde tras tres', async () => {
    const ctx = setup();
    const id = await inspectedReturn(ctx);
    ctx.returns.conflicts = 1;
    expect((await ctx.resolution.resolve(id, '0193a1b2-c3d4-7e5f-8a6b-0000000000a1', NOW))?.status).toBe(
      'resolved',
    );

    const other = await inspectedReturn(ctx);
    ctx.returns.conflicts = 3;
    await expect(ctx.resolution.resolve(other, '0193a1b2-c3d4-7e5f-8a6b-0000000000a1', NOW)).rejects.toThrow(
      ConcurrencyConflictError,
    );
    ctx.returns.conflicts = 0;
    ctx.returns.failure = new Error('BD caída');
    await expect(ctx.resolution.resolve(other, '0193a1b2-c3d4-7e5f-8a6b-0000000000a1', NOW)).rejects.toThrow(
      'BD caída',
    );
    expect(await ctx.resolution.resolve('x', '0193a1b2-c3d4-7e5f-8a6b-0000000000a1', NOW)).toBeNull();
  });

  it('el evento de payments la resuelve y no rompe si falla', async () => {
    const ctx = setup();
    const id = await inspectedReturn(ctx);
    const handler = new ReturnRefundSucceededHandler(ctx.resolution);
    await handler.handle(
      new ReturnRefundSucceeded('0193a1b2-c3d4-7e5f-8a6b-0000000000a1', ORDER_ID, id, NOW),
    );
    expect(ctx.returns.rows.get(id)?.status).toBe('resolved');
    // Un fallo al guardar queda en el log: el botón «Reembolsar» la resuelve igual después.
    const pending = await requested(ctx);
    ctx.returns.failure = new Error('BD caída');
    await expect(
      handler.handle(
        new ReturnRefundSucceeded('0193a1b2-c3d4-7e5f-8a6b-0000000000a1', ORDER_ID, pending, NOW),
      ),
    ).resolves.toBeUndefined();
  });
});

describe('Bandeja del backoffice', () => {
  it('delega el listado en las consultas', async () => {
    const seen: ReturnListFilter[] = [];
    const queries: ReturnQueries = {
      list: async (filter) => {
        seen.push(filter);
        return { items: [], total: 0 };
      },
    };
    const filter = { status: 'requested' as const, q: '#7', page: 1, pageSize: 20 };
    expect(await new ListReturnsHandler(queries).execute(new ListReturnsQuery(filter))).toEqual({
      items: [],
      total: 0,
    });
    expect(seen).toEqual([filter]);
  });
});

describe('Mensajes del outbox', () => {
  it('no hay ReturnRequested sin aprobar ni RefundCompleted sin resolver', async () => {
    const ctx = setup();
    const pending = await requested(ctx, 'defective', 'Roto');
    const request = ctx.returns.rows.get(pending)!;
    expect(returnRequestedMessage(request, 'e1')).toBeNull();
    expect(refundCompletedMessage(request, '0193a1b2-c3d4-7e5f-8a6b-0000000000a1', 'e2')).toBeNull();
  });
});

describe('Correos', () => {
  it('arma el enlace aunque la URL de la tienda termine en barra', async () => {
    const notifier = new RecordingNotifier();
    const notifications = new ReturnNotifications(notifier, { storefrontUrl: 'https://tienda.pe/' });
    const ctx = setup();
    const id = await requested(ctx);
    await notifications.approved(ctx.returns.rows.get(id)!);
    expect(notifier.sent[0]?.variables).toMatchObject({
      returnsUrl: `https://tienda.pe/cuenta/pedidos/${ORDER_ID}`,
      estimatedRefund: 'S/ 49.90',
    });
  });

  it('un rechazo tras la inspección sin notas no inventa un motivo', async () => {
    const ctx = setup();
    const id = await requested(ctx);
    const request = ctx.returns.rows.get(id)!;
    request.inspect({
      receiptNumber: 'DEV-7',
      receivedAt: NOW,
      inspectedAt: NOW,
      items: [{ orderLineId: POLO, quantity: 1, condition: 'damaged', accepted: false, notes: null }],
    });
    ctx.notifier.sent.length = 0;
    await new ReturnNotifications(ctx.notifier, { storefrontUrl: 'https://tienda.pe' }).rejected(request);
    expect(ctx.notifier.sent[0]?.variables).toMatchObject({ afterInspection: true, reason: null });
  });
});
